// Review R12: a scan goes into the signed-in patient's own record. The page says only what the service answered, and a
// doctor is not offered an upload the service refuses.
import type * as ApiModule from '@/lib/api';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import HealthRecords from '@/pages/HealthRecords';
import PatientRecords from '@/pages/PatientRecords';
import accountTexts from '@/content/account-state.json';
import copy from '@/content/scan-upload.json';
import { HttpResponseError, MutationOutcomeUnknownError } from '@/lib/api';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), toast: vi.fn() }));
vi.mock('aws-amplify/auth', () => ({ getCurrentUser: async () => ({ userId: 'user-1' }), fetchAuthSession: async () => ({}), signOut: vi.fn() }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, post: mocks.post } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  mocks.get.mockImplementation(async (path: string) => path.startsWith('/appointments') ? { existingBookings: [{ patientId: 'pat-1', patientName: 'Listed Patient', timeSlot: '2026-12-01T10:00:00Z' }] } : { name: 'Test Person', connections: [] });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); });

async function upload(answer: () => Promise<unknown>) {
  mocks.post.mockImplementation((path: string) => path === '/upload-scan' ? answer() : Promise.resolve([]));
  const { container } = render(<MemoryRouter><HealthRecords /></MemoryRouter>);
  const input = await waitFor(() => { const found = container.querySelector<HTMLInputElement>('input[accept=".dcm"]'); expect(found).not.toBeNull(); return found!; });
  await waitFor(() => expect(mocks.post).toHaveBeenCalled());
  mocks.post.mockClear();
  fireEvent.change(input, { target: { files: [new File(['synthetic'], 'scan.dcm')] } });
}
const last = async (title: string) => waitFor(() => expect(mocks.toast).toHaveBeenLastCalledWith(expect.objectContaining({ title })));
const listRead = () => mocks.post.mock.calls.some(([path]) => path === '/ehr');

it('says that the scan is in the record, and claims no more than that', async () => {
  await upload(async () => ({ message: 'Scan processed successfully', resource: {} }));
  await last(copy.savedTitle);
  expect(JSON.stringify(mocks.toast.mock.calls)).not.toMatch(/PACS|FHIR/);
  await waitFor(() => expect(listRead()).toBe(true));
});
it.each([
  ['no DICOM file', new HttpResponseError('No DICOM file provided', 400, 'No DICOM file provided'), 'No DICOM file provided'],
  ['a closing account', new HttpResponseError('ACCOUNT_CLOSING', 403, 'ACCOUNT_CLOSING'), accountTexts.ACCOUNT_CLOSING],
  ['a suspended account', new HttpResponseError('ACCOUNT_SUSPENDED', 403, 'ACCOUNT_SUSPENDED'), accountTexts.ACCOUNT_SUSPENDED],
])('shows why the service refused: %s', async (_name, error, description) => {
  await upload(async () => { throw error; });
  await waitFor(() => expect(mocks.toast).toHaveBeenLastCalledWith({ variant: 'destructive', title: copy.refusedTitle, description }));
});
it('says that the outcome is not known after a server error, and reads the list again', async () => {
  await upload(async () => { throw new MutationOutcomeUnknownError({ status: 500, code: 'Failed to process DICOM', error: 'Failed to process DICOM' }); });
  await waitFor(() => expect(mocks.toast).toHaveBeenLastCalledWith({ variant: 'destructive', title: copy.unknownTitle, description: copy.unknownDescription }));
  await waitFor(() => expect(listRead()).toBe(true));
});
it('offers a doctor no scan upload on a patient record', async () => {
  mocks.post.mockResolvedValue([]);
  const { container } = render(<MemoryRouter initialEntries={['/patient-records?patientId=pat-1']}><PatientRecords /></MemoryRouter>);
  fireEvent.mouseDown(await screen.findByRole('tab', { name: /Documents/ }), { button: 0 });
  expect(await screen.findByRole('button', { name: /Add Document/ })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Upload Scan|DICOM/ })).toBeNull();
  expect(container.querySelector('input[accept=".dcm"]')).toBeNull();
});
