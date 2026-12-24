// Batch 2 A and B: an administrator reviews new doctors; stored ciphertext is never shown; "verified" reads the real field.
import type * as ReactRouterDomModule from 'react-router-dom';
import type * as ApiModule from '@/lib/api';
import type * as SecureStorageModule from '@/lib/secure-storage';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AdminUsers from '@/pages/admin/AdminUsers';
import { HttpResponseError, MutationOutcomeUnknownError } from '@/lib/api';
import { reviewContent as copy, reviewPolicy } from '@/lib/credential-review';
import lists from '@/content/admin-users.json';
import { auditContent } from '@/lib/audit-log';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), toast: vi.fn(), navigate: vi.fn(), clear: vi.fn() }));
vi.mock('react-router-dom', async importOriginal => ({ ...await importOriginal<typeof ReactRouterDomModule>(), useNavigate: () => mocks.navigate }));
vi.mock('aws-amplify/auth', () => ({ signOut: vi.fn() }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, post: mocks.post } }));
vi.mock('@/lib/secure-storage', async importOriginal => ({ ...await importOriginal<typeof SecureStorageModule>(), getUser: () => ({ name: 'Ari Admin' }), clearAllSensitive: mocks.clear }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

const REVIEWS = '/doctors/credential-reviews';
const waiting = { doctorId: 'doctor-1', name: 'Dr. Noor Sample', specialization: 'Cardiology', createdAt: '2026-12-01T10:00:00.000Z' };
const review = { doctorId: 'doctor-1', name: 'Dr. Noor Sample', email: 'noor@example.com', specialization: 'Cardiology', licenseNumber: 'TEST-9',
  verificationStatus: 'PENDING_OFFICER_APPROVAL', isIdentityVerified: true, isDiplomaAutoVerified: true, extractedText: 'Doctor of Medicine Noor Sample',
  diplomaViewUrl: 'https://files.example.test/diploma.pdf?signature=synthetic', reviewVersion: 'version-1' };
const NOTE = 'Checked against the official register.';
let list: unknown; let detail: unknown;
const patient = { patientId: 'patient-1', name: 'phi:abc123', email: 'PHI:def456', isIdentityVerified: true, createdAt: '2026-12-01T10:00:00.000Z' };
const doctor = { doctorId: 'doctor-2', name: null, email: null, specialization: 'Radiology', verificationStatus: 'APPROVED', isIdentityVerified: true };
const answer = (value: unknown) => value instanceof Error ? Promise.reject(value) : Promise.resolve(value);

beforeEach(() => {
  list = { reviews: [waiting] }; detail = review;
  mocks.get.mockImplementation((path: string) => answer(path === REVIEWS ? list : path === `${REVIEWS}/doctor-1` ? detail
    : path.startsWith('/api/v1/admin/users/patients') ? { patients: [patient], count: 1 } : path.startsWith('/api/v1/admin/users/doctors') ? { doctors: [doctor], count: 1 } : {}));
  mocks.post.mockResolvedValue({ doctorId: 'doctor-1', verificationStatus: 'APPROVED' });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const refusal = (code: string) => new HttpResponseError(code, 409, code);
const button = (name: string) => screen.getByRole('button', { name });
async function openDoctors() {
  render(<MemoryRouter><AdminUsers /></MemoryRouter>);
  await screen.findByText(copy.protected, { selector: 'td.font-medium' });
  fireEvent.mouseDown(screen.getByRole('tab', { name: 'Doctors' }), { button: 0 });
}
async function openReview() {
  await openDoctors();
  const opener = await screen.findByRole('button', { name: 'Review Dr. Noor Sample' });
  opener.focus(); fireEvent.click(opener);
  await screen.findByText(copy.automaticTextWarning);
}
const writeNote = (value = NOTE) => fireEvent.change(screen.getByLabelText(copy.note), { target: { value } });

describe('account lists', () => {
  it('shows "Protected" instead of ciphertext or an unreadable value, and reads the real verified field', async () => {
    await openDoctors();
    const row = (await screen.findByText('Radiology')).closest('tr')!;
    expect(within(row).getByText(copy.protected)).toBeInTheDocument();
    expect(within(row).getByText('Yes')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Patients' }), { button: 0 });
    const patientRow = (await screen.findAllByText(copy.protected))[0].closest('tr')!;
    expect(within(patientRow).getAllByText(copy.protected)).toHaveLength(2);
    expect(within(patientRow).getByText('Yes')).toBeInTheDocument();
    expect(document.body.textContent!.toLowerCase()).not.toContain('phi:');
  });
  it('names an account by its id in the suspend dialog when its name cannot be shown', async () => {
    await openDoctors();
    fireEvent.click(await screen.findByRole('button', { name: 'Suspend' }));
    expect(await screen.findByText(`${copy.protected} (doctor-2)`)).toBeInTheDocument();
  });
});

describe('doctors waiting for review', () => {
  it('lists them with a count', async () => {
    await openDoctors();
    expect(await screen.findByRole('button', { name: 'Review Dr. Noor Sample' })).toBeInTheDocument();
    expect(screen.getByText(copy.title).textContent).toBe(`${copy.title}1`);
  });
  it('says when nobody is waiting', async () => {
    list = { reviews: [] }; await openDoctors();
    expect(await screen.findByText(copy.empty)).toBeInTheDocument();
  });
  it('offers another try when the list cannot be loaded', async () => {
    list = new Error('unavailable'); await openDoctors();
    expect(await screen.findByText(copy.loadFailed)).toBeInTheDocument();
    list = { reviews: [waiting] }; fireEvent.click(button(copy.retry));
    expect(await screen.findByRole('button', { name: 'Review Dr. Noor Sample' })).toBeInTheDocument();
  });
  it('ends the session on a 401', async () => {
    list = new HttpResponseError('401 Unauthorized', 401); await openDoctors();
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/auth'));
    expect(mocks.clear).toHaveBeenCalled();
  });
});

describe('the review dialog', () => {
  it('shows the facts and opens the diploma in a separate tab without access to this page', async () => {
    await openReview();
    for (const value of ['noor@example.com', 'TEST-9', copy.identityPassed, 'Doctor of Medicine Noor Sample']) expect(screen.getByText(value)).toBeInTheDocument();
    const link = screen.getByRole('link', { name: copy.openDiploma });
    expect(link).toHaveAttribute('href', review.diplomaViewUrl);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });
  it('never opens an address that is not a web address', async () => {
    detail = { ...review, diplomaViewUrl: 'javascript:alert(1)' }; await openDoctors();
    fireEvent.click(await screen.findByRole('button', { name: 'Review Dr. Noor Sample' }));
    expect(await screen.findByText(copy.detailFailed)).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });
  it.each([['APPROVE', copy.approve, copy.approvedTitle], ['REJECT', copy.reject, copy.rejectedTitle]])(
    'sends %s with the note and the version that was read, then closes and moves the focus to the section', async (decision, name, title) => {
      await openReview();
      expect(button(name)).toBeDisabled();
      writeNote('x'.repeat(reviewPolicy.noteMinLength - 1)); expect(button(name)).toBeDisabled();
      writeNote(`  ${NOTE}  `); list = { reviews: [] }; fireEvent.click(button(name));
      await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title })));
      expect(mocks.post).toHaveBeenCalledExactlyOnceWith(`${REVIEWS}/doctor-1`, { decision, note: NOTE, reviewVersion: 'version-1' });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(await screen.findByText(copy.empty)).toBeInTheDocument();
      expect(screen.getByText(copy.title)).toHaveFocus();
    });
  it.each([[{ isIdentityVerified: false }, copy.approveBlockedIdentity], [{ diplomaViewUrl: null }, copy.approveBlockedDiploma]])(
    'does not allow an approval while a proof is missing (%o), but allows a rejection', async (change, reason) => {
      detail = { ...review, ...change }; await openReview(); writeNote();
      expect(button(copy.approve)).toBeDisabled();
      expect(button(copy.approve)).toHaveAccessibleDescription(reason);
      expect(button(copy.reject)).toBeEnabled();
    });
  it('loads the details again when they changed meanwhile and keeps the note', async () => {
    await openReview(); writeNote(); mocks.post.mockRejectedValueOnce(refusal('REVIEW_CHANGED'));
    detail = { ...review, licenseNumber: 'TEST-10', reviewVersion: 'version-2' };
    fireEvent.click(button(copy.approve));
    expect(await screen.findByText(copy.errors.REVIEW_CHANGED)).toBeInTheDocument();
    expect(await screen.findByText('TEST-10')).toBeInTheDocument();
    expect(screen.getByLabelText(copy.note)).toHaveValue(NOTE);
    fireEvent.click(button(copy.approve));
    await waitFor(() => expect(mocks.post).toHaveBeenLastCalledWith(`${REVIEWS}/doctor-1`, expect.objectContaining({ reviewVersion: 'version-2' })));
  });
  it('closes and reloads the list when the doctor is no longer waiting', async () => {
    await openReview(); writeNote(); mocks.post.mockRejectedValueOnce(refusal('NOT_WAITING_FOR_REVIEW')); list = { reviews: [] };
    fireEvent.click(button(copy.reject));
    expect(await screen.findByText(copy.empty)).toBeInTheDocument();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: copy.errors.NOT_WAITING_FOR_REVIEW }));
  });
  it('does not call an unconfirmed decision failed or saved', async () => {
    await openReview(); writeNote(); mocks.post.mockRejectedValueOnce(new MutationOutcomeUnknownError());
    fireEvent.click(button(copy.approve));
    expect(await screen.findByText(copy.outcomeUnknown)).toBeInTheDocument();
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(mocks.get.mock.calls.filter(([path]) => path === `${REVIEWS}/doctor-1`)).toHaveLength(2);
  });
  it('explains a decision the administrator may not make', async () => {
    await openReview(); writeNote(); mocks.post.mockRejectedValueOnce(new HttpResponseError('Nobody can review their own credentials', 403, 'Nobody can review their own credentials'));
    fireEvent.click(button(copy.approve));
    expect(await screen.findByText(copy.notAllowed)).toBeInTheDocument();
  });
});

// Batch 3 G12 (D-34): a list that could not be read is not an empty list.
describe('a user list that cannot be loaded', () => {
  const card = (title: string) => screen.getByText(title).closest('.rounded-lg, .rounded-xl, .rounded-2xl')!.textContent;
  it('says so, gives no number, and can be loaded again', async () => {
    const normal = mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation((path: string) => path.startsWith('/api/v1/admin/users/patients') ? Promise.reject(new Error('TEST_DOWN')) : normal(path));
    render(<MemoryRouter><AdminUsers /></MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent(lists.patientsFailed);
    expect(screen.queryByText('No patients found')).toBeNull();
    await waitFor(() => expect(card('Total Doctors')).toContain('1'));
    expect(card('Total Patients')).toBe(`Total Patients${lists.countUnknown}`);
    expect(card('Total Users')).toBe(`Total Users${lists.countUnknown}`);
    mocks.get.mockImplementation(normal);
    fireEvent.click(screen.getByRole('button', { name: lists.retryPatients }));
    await waitFor(() => expect(card('Total Patients')).toBe('Total Patients1'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(card('Total Users')).toBe('Total Users2');
  });
  it('does not call one page the total while more pages exist', async () => {
    const normal = mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation((path: string) => path.startsWith('/api/v1/admin/users/patients') ? Promise.resolve({ patients: [patient], count: 1, lastEvaluatedKey: { patientId: 'patient-1' } }) : normal(path));
    render(<MemoryRouter><AdminUsers /></MemoryRouter>);
    await waitFor(() => expect(card('Total Patients')).toBe('Total Patients1+'));
  });
});

describe("a person's audit trail", () => {
  const openTrail = async (trail: unknown) => {
    const normal = mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation((path: string) => path.includes('/audit/logs/user/') ? answer(trail) : path.endsWith('/patients/patient-1') ? answer(patient) : normal(path));
    render(<MemoryRouter><AdminUsers /></MemoryRouter>);
    fireEvent.click((await screen.findAllByRole('button', { name: 'View' }))[0]);
  };
  const entry = (extra: object) => ({ timestamp: '2026-12-23T10:00:00Z', actorId: 'a', action: 'TEST', ...extra });
  it('shows entries of both kinds of service and says when it was cut', async () => {
    await openTrail({ logs: [entry({ details: 'From a Node service' }), entry({ description: 'From the admin service' })], complete: false });
    expect(await screen.findByText('From a Node service')).toBeInTheDocument();
    expect(screen.getByText('From the admin service')).toBeInTheDocument();
    expect(screen.getByText(auditContent.trailIncomplete)).toBeInTheDocument();
  });
  it('never shows a late answer about one person under another', async () => {
    const other = { ...patient, patientId: 'patient-2', email: 'second@example.com' };
    let late!: (value: unknown) => void;
    const normal = mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation((path: string) => path.startsWith('/api/v1/admin/users/patients/') ? answer(path.endsWith('-1') ? patient : other)
      : path.startsWith('/api/v1/admin/users/patients') ? answer({ patients: [patient, other] }) : path.endsWith('/logs/user/patient-1') ? new Promise(resolve => { late = resolve; })
      : path.endsWith('/logs/user/patient-2') ? answer({ logs: [entry({ details: 'Entry of the second person' })] }) : normal(path));
    render(<MemoryRouter><AdminUsers /></MemoryRouter>);
    fireEvent.click((await screen.findAllByRole('button', { name: 'View' }))[0]);
    await waitFor(() => expect(late).toBeDefined());
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Close' })[0]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getAllByRole('button', { name: 'View' })[1]);
    await screen.findByText('Entry of the second person');
    await act(async () => late({ logs: [entry({ details: 'Entry of the first person' })], complete: false }));
    expect(screen.queryByText('Entry of the first person')).toBeNull();
    expect(screen.getByText('Entry of the second person')).toBeInTheDocument();
    expect(screen.queryByText(auditContent.trailIncomplete)).toBeNull();
  });
  it('does not call a failed read an empty trail', async () => {
    await openTrail(new Error('TEST_DOWN'));
    expect(await screen.findByText(auditContent.trailFailed)).toBeInTheDocument();
    expect(screen.queryByText(auditContent.trailEmpty)).toBeNull();
  });
});
