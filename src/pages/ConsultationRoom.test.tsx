// The visit note is a doctor's document: only a doctor sees it, "saved" is said only when the service confirms it, and a
// refusal does not end the session.
import type * as ApiModule from '@/lib/api';
import type * as SecureStorageModule from '@/lib/secure-storage';
import type * as ReactRouterDomModule from 'react-router-dom';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ConsultationRoom from '@/pages/ConsultationRoom';
import copy from '@/content/consultation.json';
import chatCopy from '@/content/call-chat.json';
import { controlLabels } from '@/lib/control-labels';
import { HttpResponseError } from '@/lib/api';
import { setUser } from '@/lib/secure-storage';

const mocks = vi.hoisted(() => ({ role: 'doctor', post: vi.fn(), toast: vi.fn(), navigate: vi.fn(), clear: vi.fn(), transcript: (_event: unknown) => {},
  remove: vi.fn(), ended: [] as string[], microphone: async () => {}, camera: async () => {},
  observer: {} as { videoTileDidUpdate: (state: object) => void; videoTileWasRemoved: (id: number) => void } }));
vi.mock('amazon-chime-sdk-js', () => ({ ConsoleLogger: class {}, DefaultDeviceController: class {}, MeetingSessionConfiguration: class {}, LogLevel: { WARN: 1 },
  DefaultMeetingSession: class { audioVideo = { listAudioInputDevices: async () => [{ deviceId: 'mic', label: 'mic' }], listVideoInputDevices: async () => [{ deviceId: 'cam', label: 'cam' }],
    startAudioInput: () => mocks.microphone(), startVideoInput: async () => { mocks.ended.push('camera started'); await mocks.camera(); }, stopAudioInput: async () => { mocks.ended.push('microphone'); }, stopVideoInput: async () => { mocks.ended.push('camera'); }, listAudioOutputDevices: async () => [], addObserver: (observer: typeof mocks.observer) => { mocks.observer = observer; }, bindVideoElement() {},
    realtimeSubscribeToAttendeeIdPresence() {}, start() {}, startLocalVideoTile() { mocks.ended.push('picture on'); }, stop() { mocks.ended.push('meeting'); }, stopLocalVideoTile() {},
    transcriptionController: { subscribeToTranscriptEvent: (listener: (event: unknown) => void) => { mocks.transcript = listener; } } }; } }));
vi.mock('aws-amplify/auth', () => ({ getCurrentUser: async () => ({ userId: 'user-1' }) }));
vi.mock('@/components/consultation/CallChat', () => ({ CallChat: ({ onArrival, ...visit }: { onArrival: (count: number) => void }) => <><p>{JSON.stringify(visit)}</p><button onClick={() => onArrival(2)}>Test arrival</button></> }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { post: mocks.post, delete: mocks.remove } }));
vi.mock('@/lib/secure-storage', async importOriginal => ({ ...await importOriginal<typeof SecureStorageModule>(), clearAllSensitive: mocks.clear }));
vi.mock('@/context/VerifiedSession', () => ({ useVerifiedSession: () => ({ id: 'user-1', role: mocks.role }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('react-router-dom', async importOriginal => ({ ...await importOriginal<typeof ReactRouterDomModule>(), useNavigate: () => mocks.navigate }));
let note: () => Promise<unknown>;
const everything = ['camera', 'meeting', 'microphone'];
beforeEach(() => { mocks.role = 'doctor'; mocks.ended = []; mocks.microphone = async () => {}; mocks.camera = async () => {}; vi.spyOn(console, 'error').mockImplementation(() => undefined);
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
const hangUp = () => fireEvent.click(document.querySelector('.lucide-phone-off')!.closest('button')!);
it.each([['doctor', '/patient-queue', 1], ['patient', '/appointments', 0]] as const)('hanging up as a %s switches everything off and leaves, also when the service does not answer', async (role, next, asked) => {
  setUser({ id: 'user-1', role });
  mocks.remove.mockReturnValue(new Promise(() => {})); mocks.role = role; await join(); mocks.ended = [];
  hangUp();
  expect(mocks.ended.sort()).toEqual(everything);
  expect(mocks.navigate).toHaveBeenCalledWith(next);
  // Only the doctor may close the visit; the service records a patient's request as an incident.
  expect(mocks.remove.mock.calls).toEqual(Array(asked).fill(['/video/session?appointmentId=apt-1']));
});
it('tells the doctor when the visit could not be closed', async () => {
  mocks.remove.mockRejectedValue(new Error('TEST_DOWN')); await join(); hangUp();
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: copy.visitNotEndedTitle })));
});
it('switches everything off when joining fails halfway, for example with a blocked camera', async () => {
  mocks.camera = async () => { throw new Error('TEST_BLOCKED'); };
  render(<MemoryRouter initialEntries={['/consultation?appointmentId=apt-1']}><ConsultationRoom /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: 'Join Consultation' }));
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Connection Failed' })));
  expect(mocks.ended.filter(item => item !== 'camera started').sort()).toEqual(everything);
});
it('leaving the page another way also ends the call', async () => {
  await join(); expect(mocks.ended).toEqual(['camera started', 'picture on']); mocks.ended = []; cleanup();
  expect(mocks.ended.sort()).toEqual(everything);
});
it('leaving while the microphone is starting does not enter the call afterwards', async () => {
  let started!: () => void; mocks.microphone = () => new Promise<void>(resolve => { started = resolve; });
  render(<MemoryRouter initialEntries={['/consultation?appointmentId=apt-1']}><ConsultationRoom /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: 'Join Consultation' }));
  await waitFor(() => expect(started).toBeDefined()); cleanup(); mocks.ended = [];
  await act(async () => { started(); });
  expect(mocks.ended.sort()).toEqual(everything); expect(mocks.toast).not.toHaveBeenCalled();
});
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
it('camera off switches the camera itself off, and on starts it again', async () => {
  await join(); mocks.ended = [];
  await press(controlLabels.cameraOff);
  expect(mocks.ended).toEqual(['camera']); expect(screen.getByText(copy.cameraOff)).toBeInTheDocument();
  await press(controlLabels.cameraOn);
  expect(mocks.ended).toEqual(['camera', 'camera started', 'picture on']); expect(screen.queryByText(copy.cameraOff)).toBeNull();
});
it('says when the camera cannot be started again, and stays off', async () => {
  await join(); await press(controlLabels.cameraOff);
  mocks.camera = async () => { throw new Error('TEST_BLOCKED'); };
  await press(controlLabels.cameraOn);
  expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: copy.cameraFailedTitle })); expect(screen.getByText(copy.cameraOff)).toBeInTheDocument();
});
it('no longer shows the picture of somebody who left, but keeps it when only the own tile goes', async () => {
  await join(); const waiting = () => screen.queryByText('Waiting for participant to join...');
  act(() => mocks.observer.videoTileDidUpdate({ boundAttendeeId: 'other', tileId: 2, localTile: false })); expect(waiting()).toBeNull();
  act(() => mocks.observer.videoTileWasRemoved(1)); expect(waiting()).toBeNull();
  act(() => mocks.observer.videoTileWasRemoved(2)); expect(waiting()).toBeInTheDocument();
});
it('gives the chat this visit and this person', async () => {
  mocks.role = 'patient'; await join();
  expect(screen.getByText(JSON.stringify({ appointmentId: 'apt-1', userId: 'user-1', isDoctor: false, visible: true }))).toBeInTheDocument();
});
it('keeps the chat running behind the notes of a doctor and shows how many lines came in', async () => {
  await join(); const arrive = () => act(async () => { fireEvent.click(screen.getByText('Test arrival')); });
  await arrive();
  const tab = screen.getByRole('tab', { name: 'Secure Chat (2 new)' });
  await act(async () => { fireEvent.mouseDown(tab); fireEvent.click(tab); });
  expect(screen.getByRole('tab', { name: 'Secure Chat' })).toHaveAttribute('aria-selected', 'true');
  await arrive(); expect(screen.getByRole('tab', { name: 'Secure Chat' })).toBeInTheDocument();
});
it('has a button for the chat where the window is too narrow for the side panel', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} })); mocks.role = 'patient';
  try {
    await join(); await act(async () => { fireEvent.click(screen.getByText('Test arrival')); });
    const button = screen.getByRole('button', { name: chatCopy.openPanel }); expect(button).toHaveTextContent('2'); expect(button).toHaveAttribute('aria-expanded', 'false');
    await press(chatCopy.openPanel);
    expect(screen.getByRole('button', { name: chatCopy.closePanel })).toHaveAttribute('aria-expanded', 'true'); expect(screen.getByRole('button', { name: chatCopy.closePanel })).toHaveTextContent('');
  } finally { cleanup(); vi.unstubAllGlobals(); }
});
