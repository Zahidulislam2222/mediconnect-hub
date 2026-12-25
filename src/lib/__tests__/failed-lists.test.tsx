// A person must never read "nothing here" when the service did not answer: each page says that the list could not be
// loaded, offers another try, and shows its normal empty text only for a list that really is empty.
import type * as ApiModule from '@/lib/api';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ComponentType } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Appointments from '@/pages/Appointments';
import HealthRecords from '@/pages/HealthRecords';
import PatientRecords from '@/pages/PatientRecords';
import Prescriptions from '@/pages/Prescriptions';
import StaffDirectory from '@/pages/staff/StaffDirectory';
import StaffSchedule from '@/pages/staff/StaffSchedule';
import StaffTasks from '@/pages/staff/StaffTasks';
import { HttpResponseError } from '@/lib/api';
import lists from '@/content/list-failures.json';

const mocks = vi.hoisted(() => ({ down: '', get: vi.fn(), post: vi.fn(), toast: vi.fn() }));
vi.mock('aws-amplify/auth', () => ({ getCurrentUser: async () => ({ userId: 'user-1' }), fetchAuthSession: async () => ({}), fetchUserAttributes: async () => ({ sub: 'user-1', name: 'Test' }), signOut: vi.fn() }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, post: mocks.post } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

const visit = { appointmentId: 'apt-1', patientId: 'pat-1', patientName: 'Listed Patient', status: 'COMPLETED', timeSlot: '2026-12-01T10:00:00Z' };
let visits: object[] = [];
/** Every list is empty; the one whose path starts with `down` fails. */
const answer = (path: string, value: unknown) => mocks.down && path.startsWith(mocks.down) ? Promise.reject(new Error('TEST_DOWN')) : Promise.resolve(value);
beforeEach(() => {
  visits = []; mocks.down = '';
  vi.spyOn(console, 'error').mockImplementation(() => undefined); vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  mocks.get.mockImplementation((path: string) => answer(path, path.startsWith('/appointments') ? { existingBookings: visits } : path === '/doctors' ? { doctors: [] }
    : path.startsWith('/prescription') ? { prescriptions: [] } : path.startsWith('/relationships') ? { connections: [] } : path.startsWith('/tasks') ? { tasks: [] }
    : path.startsWith('/shifts') ? { shifts: [] } : path.startsWith('/directory') ? { staff: [] } : { name: 'Test Person' }));
  mocks.post.mockImplementation((path: string) => answer(path, []));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const show = (Page: ComponentType, path = '/') => render(<MemoryRouter initialEntries={[path]}><Page /></MemoryRouter>);
const openTab = (name: RegExp) => fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0, ctrlKey: false });

it.each<[string, ComponentType, string, string, RegExp]>([
  ['Prescriptions', Prescriptions, '/appointments', lists.prescriptionPatients, /No patients found\./],
  ['HealthRecords', HealthRecords, '/ehr', lists.documents, /No records found in your vault/],
  ['PatientRecords', PatientRecords, '/appointments', lists.patients, /No patients found in records/],
  ['Appointments', Appointments, '/appointments', lists.appointments, /No (upcoming|past) appointments/],
  ['Appointments, when the doctors fail first', Appointments, '/doctors', lists.appointments, /No (upcoming|past) appointments/],
  ['StaffTasks', StaffTasks, '/tasks', lists.tasks, /No tasks found|All \(0\)/],
  ['StaffSchedule', StaffSchedule, '/shifts', lists.shifts, /No shifts scheduled/],
  ['StaffDirectory', StaffDirectory, '/directory', lists.directory, /No staff members found|\(0\)/],
])('%s: a failed list is not an empty list, and can be loaded again', async (_name, Page, down, message, empty) => {
  mocks.down = down;
  show(Page);
  await waitFor(() => expect(screen.getAllByRole('alert')[0]).toHaveTextContent(message));
  await waitFor(() => expect(screen.getAllByRole('button', { name: lists.retry })[0]).toBeEnabled());
  expect(screen.queryByText(empty)).toBeNull();
  mocks.down = '';
  fireEvent.click(screen.getAllByRole('button', { name: lists.retry })[0]);
  expect((await screen.findAllByText(empty)).length).toBeGreaterThan(0);
  expect(screen.queryByRole('alert')).toBeNull();
});
it("Prescriptions: does not say that a patient has no medicines when the prescriptions failed", async () => {
  visits = [visit]; mocks.down = '/prescription';
  show(Prescriptions);
  expect(await screen.findByText(lists.medicinesUnknown)).toBeInTheDocument();
  expect(screen.queryByText(/0 Active Meds/)).toBeNull();
  fireEvent.click(screen.getByText('Listed Patient'));
  expect(await screen.findByRole('alert')).toHaveTextContent(lists.prescriptions);
  expect(screen.queryByText(/No active prescriptions/)).toBeNull();
  mocks.down = '';
  fireEvent.click(screen.getByRole('button', { name: lists.retry }));
  expect(await screen.findByText(/No active prescriptions/)).toBeInTheDocument();
});
it('HealthRecords: the timeline and the care relationships are not shown as empty either', async () => {
  mocks.down = '/ehr';
  show(HealthRecords);
  await screen.findByRole('alert');
  expect(screen.getByText(lists.unknown)).toBeInTheDocument();
  openTab(/Timeline/);
  expect(await screen.findByRole('alert')).toHaveTextContent(lists.documents);
  expect(screen.queryByText(/No timeline events/)).toBeNull();
  cleanup(); mocks.down = '/relationships';
  show(HealthRecords);
  await screen.findByText(/No records found in your vault/);
  openTab(/Relationships/);
  expect(await screen.findByRole('alert')).toHaveTextContent(lists.careRelationships);
  expect(screen.queryByText(/No Clinical Connections/)).toBeNull();
});
it.each(['/ehr', '/vitals', '/patients/pat-1'])('PatientRecords: says that part of the record is missing when %s fails', async down => {
  visits = [visit]; mocks.down = down;
  show(PatientRecords, '/patient-records?patientId=pat-1');
  expect(await screen.findByRole('alert')).toHaveTextContent(lists.patientDetails);
  openTab(/Documents/);
  if (down === '/ehr') { expect(await screen.findByText(lists.patientDocuments)).toBeInTheDocument(); expect(screen.queryByText(/No documents found/)).toBeNull(); }
  else expect(await screen.findByText(/No documents found/)).toBeInTheDocument();
  mocks.down = '';
  fireEvent.click(screen.getByRole('button', { name: lists.retry }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(screen.getByText(/No documents found/)).toBeInTheDocument();
});
it('PatientRecords: a patient without device readings (404) is not reported as a missing part of the record', async () => {
  visits = [visit];
  const others = mocks.get.getMockImplementation() as (path: string) => Promise<unknown>;
  mocks.get.mockImplementation((path: string) => path.startsWith('/vitals') ? Promise.reject(new HttpResponseError('404_NOT_FOUND', 404)) : others(path));
  show(PatientRecords, '/patient-records?patientId=pat-1');
  await waitFor(() => expect(mocks.get).toHaveBeenCalledWith(expect.stringContaining('/vitals')));
  openTab(/Documents/);
  expect(await screen.findByText(/No documents found/)).toBeInTheDocument();
  expect(screen.queryByText(lists.patientDetails)).toBeNull();
});
it('PatientRecords: shows the text of a used-up daily allowance for the risk analysis', async () => {
  visits = [visit];
  show(PatientRecords, '/patient-records?patientId=pat-1');
  await screen.findByRole('tab', { name: /AI Risk Analysis/ });
  await waitFor(() => expect(mocks.get).toHaveBeenCalledWith(expect.stringContaining('/vitals')));
  openTab(/AI Risk Analysis/);
  ['98', '80', '120', '40'].forEach((value, index) => fireEvent.change(screen.getAllByRole('spinbutton')[index], { target: { value } }));
  mocks.post.mockRejectedValue(new HttpResponseError('RATE_LIMIT_EXCEEDED', 429, 'RATE_LIMIT_EXCEEDED', 'RATE_LIMIT_EXCEEDED', 'Service text: try tomorrow.'));
  fireEvent.click(screen.getByRole('button', { name: /Check Sepsis Risk/ }));
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: 'Service text: try tomorrow.' })));
});
