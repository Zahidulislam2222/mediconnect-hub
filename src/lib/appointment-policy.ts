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
  patientCancellationNoticeHours: z.number().int().positive().max(720),
  freeVisitSpecialties: z.array(z.string().regex(/^[a-z_]+$/)).min(1),
}).strict().parse(policySource);

const text = z.string().trim().min(1);
const policyText = z.object({
  title: text, patientCancellation: text, missed: text, missedPayment: text, doctorFault: text,
}).strict().parse(textSource);

/** The patient-facing policy lines, filled from the configured values. */
export const appointmentPolicyContent = {
  title: policyText.title,
  lines: [policyText.patientCancellation, policyText.missed, policyText.missedPayment, policyText.doctorFault].map(line =>
    line.replace('{hours}', String(appointmentPolicy.patientCancellationNoticeHours))
      .replace('{minutes}', String(appointmentPolicy.noShowAfterMinutes))),
};

export const patientQueueContent = z.record(text).parse(queueSource);
export function queueText(key: string, values: Record<string, string | number> = {}): string {
  const template = patientQueueContent[key];
  if (template === undefined) throw new Error(`Missing patient queue text: ${key}`);
  return Object.entries(values).reduce((result, [name, value]) => result.split(`{${name}}`).join(String(value)), template);
}

/** Whether a membership's free GP visit can apply to this specialty (the booking service decides the charge). */
export function isFreeVisitSpecialty(specialty: unknown): boolean {
  if (typeof specialty !== 'string') return false;
  return appointmentPolicy.freeVisitSpecialties.includes(specialty.trim().toLowerCase().replace(/[\s-]+/g, '_'));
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
