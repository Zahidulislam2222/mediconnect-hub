import type * as ApiModule from '@/lib/api';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import type { ReactNode } from 'react';
import LiveMonitoring from '@/pages/LiveMonitoring';
import { HttpResponseError, MutationOutcomeUnknownError } from '@/lib/api';
import { emergencyContent as emergency } from '@/lib/emergency';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), toast: vi.fn() }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: mocks }));
vi.mock('aws-amplify/auth', () => ({ getCurrentUser: async () => ({ userId: 'test-doctor' }), fetchAuthSession: async () => ({}), signOut: vi.fn() }));
vi.mock('@/lib/monitoring-socket', () => ({ monitoringConnection: async () => { throw new Error('test offline'); } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('recharts', () => {
  const Panel = ({ children }: { children: ReactNode }) => <div>{children}</div>;
  return { ResponsiveContainer: Panel, AreaChart: Panel, Area: () => null, XAxis: () => null,
    YAxis: () => null, CartesianGrid: () => null, Tooltip: () => null };
});
afterEach(() => { cleanup(); localStorage.clear(); });

it('shows actual zero measurements and labels recent data without claiming a live socket', async () => {
  mocks.get.mockImplementation(async (path: string) => path.startsWith('/vitals')
    ? { history: [{ timestamp: new Date().toISOString(), heartRate: 0, temperature: 0 }] }
    : { name: 'Synthetic patient', patientId: 'test-b' });
  render(<MemoryRouter initialEntries={['/monitoring?patientId=test-b']}><LiveMonitoring /></MemoryRouter>);
  await screen.findByText('Recent data');
  expect(screen.getAllByText('0').length).toBeGreaterThanOrEqual(2);
  expect(screen.getByText('No device assessment')).toBeInTheDocument();
  expect(screen.queryByText('LIVE SIGNAL')).not.toBeInTheDocument();
});

it('a delayed previous patient response cannot replace the selected monitoring patient or invent a normal assessment', async () => {
  const delayed: Array<(value: unknown) => void> = [];
  mocks.get.mockImplementation(async (path: string) => {
    if (path.includes('test-a')) return new Promise(resolve => { delayed.push(resolve); });
    if (path.startsWith('/patients/')) return { name: 'Patient B', patientId: 'test-b' };
    if (path.startsWith('/vitals')) return { history: [{ timestamp: new Date().toISOString(), heartRate: 72 }] };
    return { existingBookings: [] };
  });
  function Screen() {
    const navigate = useNavigate();
    return <><button onClick={() => navigate('/monitoring?patientId=test-b')}>Switch test patient</button><LiveMonitoring /></>;
  }
  render(<MemoryRouter initialEntries={['/monitoring?patientId=test-a']}><Screen /></MemoryRouter>);
  await waitFor(() => expect(delayed).toHaveLength(2));
  fireEvent.click(screen.getByText('Switch test patient'));
  await waitFor(() => expect(screen.getAllByText('Patient B').length).toBeGreaterThan(0));
  expect(screen.getByText('No device assessment')).toBeInTheDocument();
  await act(async () => { for (const resolve of delayed) resolve({ name: 'Patient A', history: [{ timestamp: new Date().toISOString(), heartRate: 199 }] }); });
  expect(screen.queryByText('Patient A')).not.toBeInTheDocument();
  expect(screen.queryByText('199')).not.toBeInTheDocument();
  expect(screen.getAllByText('72').length).toBeGreaterThan(0);
  expect(screen.queryByText('✅ Normal Range')).not.toBeInTheDocument();
});

const refusal = new HttpResponseError('Patient access is not authorized', 403, 'Patient access is not authorized');
it.each<[string, () => Promise<unknown>, string, string, boolean]>([
  ['a sent alert', async () => ({ success: true, appointmentId: 'alert-1' }), emergency.sentTitle, 'Alert ID: alert-1.', false],
  ['normal values', async () => ({ success: false }), emergency.notNeededTitle, emergency.notNeededDescription, true],
  ['a refusal', async () => { throw refusal; }, emergency.refusedTitle, 'Patient access is not authorized', true],
  ['a refusal without a reason', async () => { throw new HttpResponseError('403 Forbidden', 403); }, emergency.refusedTitle, emergency.refusedDescription, true],
  ['too many requests', async () => { throw new HttpResponseError('API Error: 429', 429); }, emergency.refusedTitle, emergency.refusedOther, true],
  ['no answer', async () => { throw new MutationOutcomeUnknownError(); }, emergency.unconfirmedTitle, emergency.unconfirmedDescription, true],
  ['an answer that says nothing', async () => ({}), emergency.unconfirmedTitle, emergency.unconfirmedDescription, true],
])('tells the truth about the emergency alert after %s', async (_name, answer, title, text, call) => {
  mocks.get.mockImplementation(async (path: string) => path.startsWith('/vitals') ? { history: [] } : { name: 'Synthetic patient', patientId: 'test-b' });
  for (const [region, number] of [['US', '911'], ['EU', '112']]) {
    mocks.toast.mockClear(); mocks.post.mockImplementation(answer); localStorage.setItem('userRegion', region);
    render(<MemoryRouter initialEntries={['/monitoring?patientId=test-b']}><LiveMonitoring /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Dispatch Emergency Unit' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    const shown = mocks.toast.mock.calls[0][0];
    expect(shown).toMatchObject({ title, duration: Infinity });
    expect(shown.description).toContain(text);
    expect(shown.description.includes(emergency.sentDescription)).toBe(!call);
    expect(shown.description.includes(`call ${number} now`)).toBe(call);
    cleanup();
  }
});

it('never shows the encrypted form of a name, which the FHIR copy in a profile can hold', async () => {
  mocks.get.mockImplementation(async (path: string) => path.startsWith('/vitals') ? { history: [] }
    : { name: 'Readable Person', patientId: 'test-b', resource: { name: [{ text: 'phi:aes1:c2VjcmV0' }] } });
  render(<MemoryRouter initialEntries={['/monitoring?patientId=test-b']}><LiveMonitoring /></MemoryRouter>);
  expect((await screen.findAllByText('Readable Person')).length).toBeGreaterThan(0);
  expect(document.body.textContent).not.toMatch(/phi:/i);
});

it.each<[string, (path: string) => unknown, string]>([
  ['the profile of a listed patient holds only the stored form, the appointment has the readable one', path => path.startsWith('/patients/')
    ? { patientId: 'test-c', name: 'phi:aes1:c2VjcmV0', resource: { name: [{ text: 'phi:aes1:c2VjcmV0' }] } }
    : { existingBookings: [{ patientId: 'test-c', patientName: 'Name From Booking' }] }, 'Name From Booking'],
  ['nowhere a readable name', path => path.startsWith('/patients/') ? { patientId: 'test-c', resource: {} }
    : { existingBookings: [{ patientId: 'test-c', patientName: 'phi:aes1:c2VjcmV0' }] }, 'Unknown Patient'],
])('the patient list shows no encrypted name: %s', async (_, answer, shown) => {
  mocks.get.mockImplementation(async (path: string) => answer(path));
  render(<MemoryRouter initialEntries={['/monitoring']}><LiveMonitoring /></MemoryRouter>);
  expect(await screen.findByText(shown)).toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(/phi:/i);
});
