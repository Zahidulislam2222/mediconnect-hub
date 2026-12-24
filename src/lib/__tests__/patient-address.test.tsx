// Second review m7: a patient's id never stands in the address bar (browser history, screenshots, shared screens).
import type * as ApiModule from '@/lib/api';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PatientCard } from '@/components/patient-queue/PatientCard';
import DoctorDashboard from '@/pages/DoctorDashboard';
import LiveMonitoring from '@/pages/LiveMonitoring';
import PatientRecords from '@/pages/PatientRecords';
import copy from '@/content/doctor-dashboard.json';
import { queueText } from '@/lib/appointment-policy';

const mocks = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('aws-amplify/auth', () => ({ signOut: vi.fn(), getCurrentUser: async () => ({ userId: 'doctor-1' }), fetchAuthSession: async () => ({ tokens: { idToken: { toString: () => 'test-token' } } }) }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, post: vi.fn(async () => []) } }));
vi.mock('@/lib/monitoring-socket', () => ({ monitoringConnection: async () => { throw new Error('test offline'); } }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('@/components/subscription/DoctorEarnings', () => ({ DoctorEarnings: () => null }));

const noon = new Date(); noon.setHours(12, 0, 0, 0);
const visit = { appointmentId: 'apt-1', patientId: 'secret-patient', patientName: 'Listed Patient', doctorName: 'Dr. Test', timeSlot: noon.toISOString(), status: 'CONFIRMED' };
beforeEach(() => { mocks.get.mockImplementation(async (path: string) => path.startsWith('/appointments') ? { existingBookings: [visit] }
  : path.startsWith('/vitals') ? { history: [] } : path.startsWith('/patients/') ? { patientId: 'secret-patient', name: 'Listed Patient' } : { name: 'Dr. Test' }); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const Address = () => { const { pathname, search, state } = useLocation(); return <p data-testid="address">{pathname}{search}|{(state as { patientId?: string } | null)?.patientId}</p>; };
const show = (page: React.ReactNode, at = '/start') => render(<MemoryRouter initialEntries={[at]}>{page}<Address /></MemoryRouter>);
const address = (text: string) => waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent(text));

it('from the queue', async () => {
  show(<PatientCard patient={visit} patientDirectory={[]} processingId={null} onUpdateStatus={vi.fn()} />);
  await userEvent.click(screen.getByRole('button', { name: queueText('moreActions', { patient: 'Listed Patient' }) }));
  await userEvent.click(await screen.findByRole('menuitem', { name: queueText('viewHistory') }));
  await address('/patient-records|secret-patient');
});
it('from the dashboard', async () => {
  show(<DoctorDashboard />);
  await userEvent.click(await screen.findByRole('button', { name: copy.moreActions.replace('{patient}', 'Listed Patient') }));
  await userEvent.click(await screen.findByRole('menuitem', { name: copy.viewRecord }));
  await address('/patient-records|secret-patient');
});
it('from the monitoring list, and the page still opens that patient', async () => {
  show(<LiveMonitoring />, '/live-monitoring');
  fireEvent.click(await screen.findByText('Listed Patient'));
  await address('/live-monitoring|secret-patient');
  await waitFor(() => expect(mocks.get).toHaveBeenCalledWith('/vitals?patientId=secret-patient&limit=20'));
});
it.each([['/live-monitoring', <LiveMonitoring key="m" />], ['/patient-records', <PatientRecords key="r" />]])('an old link to %s still works and loses the id', async (path, page) => {
  show(page, `${path}?patientId=secret-patient`);
  await address(`${path}|secret-patient`);
  await waitFor(() => expect(mocks.get.mock.calls.some(([url]) => String(url).startsWith('/vitals?patientId=secret-patient'))).toBe(true));
});
it('when a patient is chosen among the records', async () => {
  const { container } = show(<PatientRecords />, '/patient-records');
  fireEvent.click((await within(container).findAllByText('Listed Patient'))[0]);
  await address('/patient-records|secret-patient');
  expect(screen.getByTestId('address')).not.toHaveTextContent('?');
});
