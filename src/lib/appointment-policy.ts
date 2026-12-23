import { z } from 'zod';
import policySource from '@/config/appointment-policy.json';
import textSource from '@/content/appointment-policy.json';
import queueSource from '@/content/patient-queue.json';
import { getAptTime } from '@/components/patient-queue/utils';

/**
 * Appointment timing policy (O4, owner decision 2026-12-12: keep the current behaviour and document it). The booking
 * service enforces it; the site only uses it to decide which actions to offer and to explain it.
 */
export const appointmentPolicy = z.object({
  noShowAfterMinutes: z.number().int().positive().max(240),
  checkInOpensBeforeStartMinutes: z.number().int().positive().max(1440),
  checkInClosesAfterStartMinutes: z.number().int().positive().max(1440),
  patientCancellationNoticeHours: z.number().int().positive().max(720),
  freeVisitSpecialties: z.array(z.string().regex(/^[a-z_]+$/)).min(1),
  specialtyAliases: z.record(z.string(), z.string().regex(/^[a-z_]+$/)),
}).strict().parse(policySource);

const text = z.string().trim().min(1);
const policyText = z.object({
  title: text, patientCancellation: text, missed: text, missedPayment: text, doctorFault: text,
  joinEarly: text.includes('{opens}'), joinClosed: text.includes('{closes}'), joinNotConfirmed: text,
}).strict().parse(textSource);

/** The patient-facing policy lines, filled from the configured values. */
export const appointmentPolicyContent = {
  title: policyText.title,
  lines: [policyText.patientCancellation, policyText.missed, policyText.missedPayment, policyText.doctorFault].map(line =>
    line.replace('{hours}', String(appointmentPolicy.patientCancellationNoticeHours))
      .replace('{minutes}', String(appointmentPolicy.noShowAfterMinutes))),
};

export const patientQueueContent = z.record(z.string(), text).parse(queueSource);
export function queueText(key: string, values: Record<string, string | number> = {}): string {
  const template = patientQueueContent[key];
  if (template === undefined) throw new Error(`Missing patient queue text: ${key}`);
  return Object.entries(values).reduce((result, [name, value]) => result.split(`{${name}}`).join(String(value)), template);
}

/** Whether a membership's free GP visit can apply to this specialty; same rule as the booking service, which decides the charge. */
export function isFreeVisitSpecialty(specialty: unknown): boolean {
  if (typeof specialty !== 'string') return false;
  const id = specialty.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return appointmentPolicy.freeVisitSpecialties.includes(appointmentPolicy.specialtyAliases[id] ?? id);
}

// The booking service judges the no-show window by `timeSlot`, so that value wins here too.
const startMs = (appointment: { timeSlot?: unknown; [field: string]: unknown } | null | undefined) => {
  const value = appointment?.timeSlot ?? getAptTime(appointment ?? {});
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : null;
};

/**
 * Missed: still CONFIRMED, the patient has not arrived, and the no-show window after the start has passed (any day).
 * The same rule decides when the doctor may mark a no-show.
 */
export function isMissedAppointment(appointment: { status?: unknown; patientArrived?: unknown; [field: string]: unknown } | null | undefined, now = Date.now()): boolean {
  if (!appointment || appointment.status !== 'CONFIRMED' || appointment.patientArrived === true) return false;
  const start = startMs(appointment);
  return start !== null && now >= start + appointmentPolicy.noShowAfterMinutes * 60_000;
}
export const canMarkNoShow = isMissedAppointment;

/** A visit can be completed only from its start time, also when it is already in progress. Without a readable time the service decides. */
export function canCompleteVisit(appointment: { timeSlot?: unknown; [field: string]: unknown }, now = Date.now()): boolean {
  const start = startMs(appointment);
  return start === null || now >= start;
}

/**
 * Over: finished, missed or cancelled by anyone. The booking service sends its own status and, in `resource`, the FHIR
 * one; its own wins. Every CANCELLED... status is closed, so a new reason for cancelling stays closed here too.
 */
export function isClosedAppointment(appointment: { status?: unknown; resource?: { status?: unknown } | null }): boolean {
  const status = String(appointment.status ?? appointment.resource?.status ?? '').toUpperCase();
  return status.startsWith('CANCELLED') || ['COMPLETED', 'REJECTED', 'FULFILLED', 'NOSHOW'].includes(status);
}

export interface JoinableAppointment { status?: unknown; patientArrived?: unknown; timeSlot?: unknown; [field: string]: unknown }
export type JoinState = 'open' | 'early' | 'closed' | 'notConfirmed';
/**
 * Whether a patient can join now. Joining checks the patient in, and the booking service refuses that outside this window;
 * a patient already checked in, or a visit in progress, can always be joined.
 */
export function joinState(appointment: JoinableAppointment, now = Date.now()): JoinState {
  if (appointment.status === 'IN_PROGRESS') return 'open';
  if (appointment.status !== 'CONFIRMED') return 'notConfirmed';
  if (appointment.patientArrived === true) return 'open';
  const start = startMs(appointment);
  if (start === null) return 'notConfirmed';
  if (now < start - appointmentPolicy.checkInOpensBeforeStartMinutes * 60_000) return 'early';
  return now < start + appointmentPolicy.checkInClosesAfterStartMinutes * 60_000 ? 'open' : 'closed';
}
export const joinText: Record<Exclude<JoinState, 'open'>, string> = {
  early: policyText.joinEarly.replace('{opens}', String(appointmentPolicy.checkInOpensBeforeStartMinutes)),
  closed: policyText.joinClosed.replace('{closes}', String(appointmentPolicy.checkInClosesAfterStartMinutes)),
  notConfirmed: policyText.joinNotConfirmed,
};
