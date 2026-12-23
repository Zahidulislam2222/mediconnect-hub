// The visit note is a doctor's document: only a doctor sees it, "saved" is said only when the service confirms it, and a
// refusal does not end the session.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ConsultationRoom from '@/pages/ConsultationRoom';
import copy from '@/content/consultation.json';
import { HttpResponseError } from '@/lib/api';

const mocks = vi.hoisted(() => ({ role: 'doctor', post: vi.fn(), toast: vi.fn(), navigate: vi.fn(), clear: vi.fn(), transcript: (_event: unknown) => {} }));
vi.mock('amazon-chime-sdk-js', () => ({ ConsoleLogger: class {}, DefaultDeviceController: class {}, MeetingSessionConfiguration: class {}, LogLevel: { WARN: 1 },
  DefaultMeetingSession: class { audioVideo = { listAudioInputDevices: async () => [], listVideoInputDevices: async () => [], listAudioOutputDevices: async () => [], addObserver() {},
    realtimeSubscribeToAttendeeIdPresence() {}, start() {}, startLocalVideoTile() {}, stop() {}, stopLocalVideoTile() {},
    transcriptionController: { subscribeToTranscriptEvent: (listener: (event: unknown) => void) => { mocks.transcript = listener; } } }; } }));
vi.mock('aws-amplify/auth', () => ({ getCurrentUser: async () => ({ userId: 'user-1' }) }));
vi.mock('@/lib/socket-ticket', () => ({ authorizedSocketUrl: async () => { throw new Error('TEST_NO_SOCKET'); } }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/api')>(), api: { post: mocks.post, delete: vi.fn() } }));
vi.mock('@/lib/secure-storage', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/secure-storage')>(), clearAllSensitive: mocks.clear }));
vi.mock('@/context/VerifiedSession', () => ({ useVerifiedSession: () => ({ id: 'user-1', role: mocks.role }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('react-router-dom', async importOriginal => ({ ...await importOriginal<typeof import('react-router-dom')>(), useNavigate: () => mocks.navigate }));
let note: () => Promise<unknown>;
beforeEach(() => { mocks.role = 'doctor'; vi.spyOn(console, 'error').mockImplementation(() => undefined);
  mocks.post.mockImplementation((path: string) => path === '/ai/summarize' ? note() : Promise.resolve({ Meeting: {}, Attendee: {} })); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); });

async function join() {
  render(<MemoryRouter initialEntries={[{ pathname: '/consultation', search: '?appointmentId=apt-1', state: { patientId: 'pat-1' } }]}><ConsultationRoom /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: 'Join Consultation' }));
  await screen.findByRole('tab', { name: 'Secure Chat' });
  await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
  act(() => mocks.transcript({ results: [{ isPartial: false, resultId: 'r', alternatives: [{ transcript: 'I have a headache' }] }] }));
}
const save = async () => { await join(); fireEvent.click(await screen.findByRole('button', { name: copy.saveNote })); };

it('shows the note tools to a doctor only', async () => {
  mocks.role = 'patient'; await join();
  expect(screen.queryByRole('tab', { name: 'AI Scribe' })).toBeNull();
  expect(screen.queryByRole('button', { name: copy.saveNote })).toBeNull();
  expect(screen.getByRole('tab', { name: 'Secure Chat' })).toHaveAttribute('data-state', 'active');
});
it('says saved only when the service confirms it, and names the patient of the visit', async () => {
  note = async () => ({ success: true, summary: 'S: headache', savedToRecord: true });
  await save();
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ title: copy.noteSavedTitle, description: copy.noteSavedDescription }));
  expect(mocks.post).toHaveBeenCalledWith('/ai/summarize', { appointmentId: 'apt-1', patientId: 'pat-1', transcript: expect.stringContaining('I have a headache') });
  expect(screen.queryByText(copy.noteNotSaved)).toBeNull();
});
it.each([false, undefined])('gives the doctor the text when savedToRecord is %s', async savedToRecord => {
  note = async () => ({ success: true, summary: 'S: headache', savedToRecord });
  await save();
  expect(await screen.findByText(copy.noteNotSaved)).toBeInTheDocument();
  expect(screen.getByLabelText(copy.noteText)).toHaveValue('S: headache');
  expect(mocks.toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: copy.noteSavedTitle }));
});
it('keeps an unsaved note while the doctor reads the chat', async () => {
  note = async () => ({ success: true, summary: 'S: headache', savedToRecord: false });
  await save(); await screen.findByLabelText(copy.noteText);
  const tab = (name: string) => fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 });
  tab('Secure Chat');
  await waitFor(() => expect(screen.getByRole('tab', { name: 'Secure Chat' })).toHaveAttribute('data-state', 'active'));
  expect(screen.queryByRole('textbox', { name: copy.noteText })).toBeNull();
  tab('AI Scribe');
  expect(await screen.findByRole('textbox', { name: copy.noteText })).toHaveValue('S: headache');
});
it.each([
  ['a refusal', new HttpResponseError('Doctors only.', 403, 'Doctors only.'), 'Doctors only.'],
  ['a used-up allowance', new HttpResponseError('RATE_LIMIT_EXCEEDED', 429, 'RATE_LIMIT_EXCEEDED', 'RATE_LIMIT_EXCEEDED', 'Service text: try tomorrow.'), 'Service text: try tomorrow.'],
  ['an unclear failure', new Error('TEST_DOWN'), copy.noteFailedDescription],
])('shows the reason of %s and keeps the session', async (_name, error, description) => {
  note = async () => { throw error; };
  await save();
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ variant: 'destructive', title: copy.noteFailedTitle, description }));
  expect(mocks.clear).not.toHaveBeenCalled();
  expect(mocks.navigate).not.toHaveBeenCalled();
});
it('ends the session only for a real sign-in failure', async () => {
  note = async () => { throw new HttpResponseError('401 Unauthorized', 401); };
  await save();
  await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/auth'));
  expect(mocks.clear).toHaveBeenCalled();
});
