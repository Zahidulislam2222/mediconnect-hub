// O4 / doctor no-show (2026-12-12): "Cancel appointment" (CANCELLED, refunded) and "Mark no-show" (CANCELLED_NO_SHOW,
// confirmed, only when CONFIRMED, not arrived and the configured window after the start has passed) are separate; a
// Missed tab lists such appointments from any day; refusals show the service's reason; the summary counts every ending.
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiNamespace from '@/lib/api';
import { HttpResponseError } from '@/lib/api';
import { PatientCard } from '@/components/patient-queue/PatientCard';
import { DailySummaryDialog } from '@/components/patient-queue/DailySummaryDialog';
import { AppointmentPolicyNotice } from '@/components/appointments/AppointmentPolicyNotice';
import PatientQueue from '@/pages/PatientQueue';
import { appointmentPolicy, canCompleteVisit, isMissedAppointment, queueText } from '@/lib/appointment-policy';
import policySource from '@/config/appointment-policy.json';

const mocks = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), toast: vi.fn() }));
vi.mock('@/lib/api', async original => ({ ...await original<typeof ApiNamespace>(), api: { get: mocks.get, put: mocks.put } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('aws-amplify/auth', () => ({ getCurrentUser: async () => ({ userId: 'test-doctor' }), signOut: async () => {} }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: ReactNode }) => <>{children}</> }));

const MINUTE = 60_000;
const startedAgo = (minutes: number) => new Date(Date.now() - minutes * MINUTE).toISOString();
const appointment = (changes: Record<string, unknown> = {}) => ({
  appointmentId: 'test-apt', patientId: 'test-patient', patientName: 'Test Patient', status: 'CONFIRMED',
  timeSlot: startedAgo(appointmentPolicy.noShowAfterMinutes + 5), patientArrived: false, ...changes,
});

async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  const trigger = screen.getAllByRole('button').find(button => button.getAttribute('aria-haspopup') === 'menu')!;
  await user.click(trigger);
  return screen.findByRole('menu');
}

beforeEach(() => { vi.clearAllMocks(); });
afterEach(cleanup);

describe('no-show policy', () => {
  it('matches the booking service rules (cancellation-policy.ts: 10 minutes; 24 hours; check-in 60 before to 30 after; its GP specialties)', () => {
    expect(policySource).toEqual({ noShowAfterMinutes: 10, checkInOpensBeforeStartMinutes: 60, checkInClosesAfterStartMinutes: 30, patientCancellationNoticeHours: 24,
      freeVisitSpecialties: ['general_practice', 'family_medicine', 'internal_medicine', 'primary_care'],
      specialtyAliases: { gp: 'general_practice', g_p: 'general_practice', general_practitioner: 'general_practice' } });
  });

  it('judges the window by timeSlot, like the service, when both times are present', () => {
    const slot = '2026-01-01T09:00:00Z';
    const apt = { status: 'CONFIRMED', timeSlot: slot, resource: { start: '2026-01-01T12:00:00Z' } };
    expect(isMissedAppointment(apt, Date.parse(slot) + 11 * MINUTE)).toBe(true);
  });

  it('keeps the window in configuration, not in code', () => {
    expect(appointmentPolicy.noShowAfterMinutes).toBe(policySource.noShowAfterMinutes);
    expect(appointmentPolicy.patientCancellationNoticeHours).toBe(policySource.patientCancellationNoticeHours);
  });

  it('counts an appointment as missed only once the window has passed, any day', () => {
    const start = Date.parse('2026-01-01T09:00:00Z');
    const apt = { status: 'CONFIRMED', timeSlot: new Date(start).toISOString() };
    const window = appointmentPolicy.noShowAfterMinutes * MINUTE;
    expect(isMissedAppointment(apt, start + window - 1)).toBe(false);
    expect(isMissedAppointment(apt, start + window)).toBe(true);
    expect(isMissedAppointment(apt, start + 30 * 24 * 60 * MINUTE)).toBe(true);
    expect(isMissedAppointment({ ...apt, patientArrived: true }, start + window)).toBe(false);
    for (const status of ['IN_PROGRESS', 'WAITING', 'CANCELLED', 'COMPLETED']) expect(isMissedAppointment({ ...apt, status }, start + window)).toBe(false);
    expect(isMissedAppointment({ status: 'CONFIRMED', timeSlot: 'not a date' }, start + window)).toBe(false);
    expect(isMissedAppointment({ status: 'CONFIRMED', resource: { start: new Date(start).toISOString() } }, start + window)).toBe(true);
  });

  it('shows the patient-facing cancellation and missed-appointment policy with the configured values', () => {
    render(<AppointmentPolicyNotice />);
    const notice = screen.getByRole('region', { name: /cancellation and missed appointment policy/i });
    expect(notice).toHaveTextContent(`${appointmentPolicy.patientCancellationNoticeHours} hours before`);
    expect(notice).toHaveTextContent(`within ${appointmentPolicy.noShowAfterMinutes} minutes`);
    expect(notice).toHaveTextContent(/not refunded automatically/);
    expect(notice).toHaveTextContent(/doctor cancels a paid appointment, your payment is refunded/);
    // Only a doctor's cancellation refunds by itself; the site must not promise more.
    expect(notice).not.toHaveTextContent(/misses the appointment, it is refunded/);
    expect(notice.textContent).not.toMatch(/[{}]/);
  });
});

describe('patient card actions', () => {
  const renderCard = (patient: Record<string, unknown>, onUpdateStatus = vi.fn()) => {
    render(<MemoryRouter><PatientCard patient={patient} patientDirectory={[]} processingId={null} onUpdateStatus={onUpdateStatus} /></MemoryRouter>);
    return onUpdateStatus;
  };

  it('offers Cancel appointment and Mark no-show separately; no-show needs confirmation', async () => {
    const user = userEvent.setup();
    const onUpdateStatus = renderCard(appointment());
    const menu = await openMenu(user);
    expect(within(menu).queryByText(/Mark No-Show \/ Cancel/)).toBeNull();
    await user.click(within(menu).getByRole('menuitem', { name: queueText('markNoShow') }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Test Patient has not joined');
    expect(onUpdateStatus).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: queueText('noShowConfirm') }));
    expect(onUpdateStatus).toHaveBeenCalledExactlyOnceWith('test-apt', 'CANCELLED_NO_SHOW', 'Test Patient');
  });

  it('dismissing the confirmation sends nothing', async () => {
    const user = userEvent.setup();
    const onUpdateStatus = renderCard(appointment());
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: queueText('markNoShow') }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: queueText('noShowDismiss') }));
    expect(onUpdateStatus).not.toHaveBeenCalled();
  });

  it('Cancel appointment still sends CANCELLED (refunded)', async () => {
    const user = userEvent.setup();
    const onUpdateStatus = renderCard(appointment());
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: queueText('cancelAppointment') }));
    expect(onUpdateStatus).toHaveBeenCalledExactlyOnceWith('test-apt', 'CANCELLED', 'Test Patient');
  });

  it.each([
    ['before the window has passed', { timeSlot: startedAgo(appointmentPolicy.noShowAfterMinutes - 2) }],
    ['once the patient has arrived', { patientArrived: true }],
    ['during a consultation', { status: 'IN_PROGRESS' }],
    ['for a future appointment', { timeSlot: new Date(Date.now() + 60 * MINUTE).toISOString() }],
  ])('does not offer Mark no-show %s', async (_name, changes) => {
    const user = userEvent.setup();
    renderCard(appointment(changes));
    const menu = await openMenu(user);
    expect(within(menu).queryByRole('menuitem', { name: queueText('markNoShow') })).toBeNull();
    expect(within(menu).getByRole('menuitem', { name: queueText('cancelAppointment') })).toBeInTheDocument();
  });
});

describe('patient queue', () => {
  const yesterday = appointment({ appointmentId: 'apt-old', patientName: 'Old Missed', timeSlot: new Date(Date.now() - 26 * 60 * MINUTE).toISOString() });
  const arrived = appointment({ appointmentId: 'apt-arrived', patientName: 'Arrived Patient', patientArrived: true });
  const future = appointment({ appointmentId: 'apt-future', patientName: 'Future Patient', timeSlot: new Date(Date.now() + 2 * 24 * 60 * MINUTE).toISOString() });

  beforeEach(() => {
    mocks.get.mockImplementation(async (path: string) => {
      if (path.startsWith('/appointments')) return { existingBookings: [yesterday, arrived, future] };
      if (path.startsWith('/doctors/')) return { name: 'Test Doctor' };
      return null;
    });
  });

  async function openMissed(user: ReturnType<typeof userEvent.setup>) {
    render(<MemoryRouter><PatientQueue /></MemoryRouter>);
    const tab = await screen.findByRole('tab', { name: queueText('missedTab', { count: 1 }) });
    await user.click(tab);
    return screen.findByText('Old Missed');
  }

  it('lists missed appointments from any day in the Missed tab, not arrived or future ones', async () => {
    const user = userEvent.setup();
    await openMissed(user);
    const panel = screen.getByRole('tabpanel');
    expect(within(panel).queryByText('Arrived Patient')).toBeNull();
    expect(within(panel).queryByText('Future Patient')).toBeNull();
  });

  it('marks a no-show with the confirmed status and reports success', async () => {
    const user = userEvent.setup();
    mocks.put.mockResolvedValue({ appointmentId: 'apt-old', status: 'CANCELLED_NO_SHOW' });
    await openMissed(user);
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: queueText('markNoShow') }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: queueText('noShowConfirm') }));
    await waitFor(() => expect(mocks.put).toHaveBeenCalledExactlyOnceWith('/appointments', { appointmentId: 'apt-old', status: 'CANCELLED_NO_SHOW' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ title: queueText('statusUpdatedTitle'),
      description: queueText('statusUpdatedTemplate', { status: queueText('statusLabels.CANCELLED_NO_SHOW') }) }));
  });

  // Batch 3 G9: the booking service refuses a status that does not follow from the visit; its `message` is for the doctor.
  it.each(['STATUS_NOT_ALLOWED', 'VISIT_NOT_STARTED'])('shows the service message, not the code, after %s', async code => {
    const user = userEvent.setup();
    mocks.put.mockRejectedValue(new HttpResponseError(code, 409, code, code, 'Service text for the doctor.'));
    await openMissed(user);
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: queueText('cancelAppointment') }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ variant: 'destructive', title: queueText('updateRejectedTitle'), description: 'Service text for the doctor.' }));
  });
  it.each([403, 409])('shows the service reason after a %i refusal', async status => {
    const user = userEvent.setup();
    const reason = 'The patient joined meanwhile; this appointment can no longer be marked as a no-show.';
    mocks.put.mockRejectedValue(new HttpResponseError(reason, status, reason));
    await openMissed(user);
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: queueText('cancelAppointment') }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ variant: 'destructive', title: queueText('updateRejectedTitle'), description: reason }));
  });

  it('never shows a raw code, and treats a server failure as unconfirmed', async () => {
    const user = userEvent.setup();
    mocks.put.mockRejectedValueOnce(new HttpResponseError('API Error: 409', 409)).mockRejectedValueOnce(new Error('API Error: 500'));
    await openMissed(user);
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: queueText('cancelAppointment') }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ variant: 'destructive', title: queueText('updateRejectedTitle'), description: queueText('updateRejectedDescription') }));
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: queueText('cancelAppointment') }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ variant: 'destructive', title: queueText('updateUnconfirmedTitle'), description: queueText('updateUnconfirmedDescription') }));
  });
});

describe('daily summary', () => {
  // A visit of some minutes ago belongs to yesterday just after midnight, so these run at noon.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date(new Date().setHours(12, 0, 0, 0)) }); });
  afterEach(() => { vi.useRealTimers(); });
  it('counts cancelled, no-show and doctor-missed appointments, each with its label', () => {
    const history = [
      appointment({ appointmentId: 'a', status: 'COMPLETED', patientName: 'Done Patient' }),
      appointment({ appointmentId: 'b', status: 'CANCELLED', patientName: 'Cancelled Patient' }),
      appointment({ appointmentId: 'c', status: 'CANCELLED_NO_SHOW', patientName: 'No Show Patient' }),
      appointment({ appointmentId: 'd', status: 'CANCELLED_DOCTOR_FAULT', patientName: 'Doctor Fault Patient' }),
      appointment({ appointmentId: 'e', status: 'CONFIRMED', patientName: 'Pending Patient' }),
    ];
    render(<DailySummaryDialog show onOpenChange={() => {}} fullHistory={history} />);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent(queueText('summaryCancelledHeading', { count: 3 }));
    for (const name of ['Cancelled Patient', 'No Show Patient', 'Doctor Fault Patient']) expect(within(dialog).getByText(name)).toBeInTheDocument();
    expect(within(dialog).queryByText('Pending Patient')).toBeNull();
    for (const label of ['summaryCancelled', 'summaryNoShow', 'summaryDoctorFault']) expect(within(dialog).getByText(queueText(label))).toBeInTheDocument();
  });

  it('shows the summary even when the only entries are no-shows', () => {
    render(<DailySummaryDialog show onOpenChange={() => {}} fullHistory={[appointment({ status: 'CANCELLED_NO_SHOW' })]} />);
    expect(screen.getByRole('dialog')).toHaveTextContent(queueText('summaryCancelledHeading', { count: 1 }));
  });
});

describe('missed list card', () => {
  it('offers no Start, names its menu, and returns focus to it when the dialog is dismissed', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><PatientCard patient={appointment()} isMissed patientDirectory={[]} processingId={null} onUpdateStatus={vi.fn()} /></MemoryRouter>);
    expect(screen.queryByRole('button', { name: /start/i })).not.toBeInTheDocument();
    const trigger = screen.getByRole('button', { name: queueText('moreActions', { patient: 'Test Patient' }) });
    await user.click(trigger);
    await user.click(await screen.findByRole('menuitem', { name: queueText('markNoShow') }));
    await user.click(await screen.findByRole('button', { name: queueText('noShowDismiss') }));
    await waitFor(() => expect(trigger).toHaveFocus());
  });
});

describe('completing a visit', () => {
  const card = (changes: Record<string, unknown>) => render(<MemoryRouter><PatientCard patient={appointment({ status: 'IN_PROGRESS', ...changes })}
    patientDirectory={[]} processingId={null} onUpdateStatus={() => undefined} /></MemoryRouter>);
  it('is not offered before the start time, also when the visit is in progress', () => {
    const timeSlot = new Date(Date.now() + 5 * MINUTE).toISOString();
    card({ timeSlot });
    expect(screen.queryByRole('button', { name: 'Complete Visit' })).toBeNull();
    expect(screen.getByText(queueText('completeFromStart', { time: new Date(timeSlot).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }))).toBeInTheDocument();
  });
  it('is offered from the start time', () => { card({ timeSlot: startedAgo(0) }); expect(screen.getByRole('button', { name: 'Complete Visit' })).toBeEnabled(); });
  it('turns on exactly at the start and leaves an unreadable time to the service', () => {
    const start = Date.parse('2026-12-23T10:00:00Z'); const visit = { timeSlot: '2026-12-23T10:00:00Z' };
    expect([start - 1, start].map(now => canCompleteVisit(visit, now))).toEqual([false, true]);
    expect(canCompleteVisit({ timeSlot: 'soon' }, start)).toBe(true);
  });
});

it('takes the patient to the consultation for the visit note, but not in the address', async () => {
  const Room = () => { const { search, state } = useLocation(); return <p>{search} for {(state as { patientId?: string } | null)?.patientId}</p>; };
  mocks.get.mockImplementation(async (path: string) => path.startsWith('/appointments') ? { existingBookings: [appointment({ timeSlot: startedAgo(1), patientArrived: true })] } : {});
  mocks.put.mockResolvedValue({ ok: true });
  render(<MemoryRouter initialEntries={['/patient-queue']}><Routes><Route path="/patient-queue" element={<PatientQueue />} /><Route path="/consultation" element={<Room />} /></Routes></MemoryRouter>);
  await userEvent.click(await screen.findByRole('button', { name: 'Start' }));
  expect(await screen.findByText('?appointmentId=test-apt for test-patient', undefined, { timeout: 5000 })).toBeInTheDocument();
});
