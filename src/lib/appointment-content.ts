import { z } from 'zod';
import source from '@/content/appointment-actions.json';

const text = z.string().trim().min(1);
export const appointmentActionContent = z.object({
  cancelConfirmation: text, cancelledTitle: text, cancelledDescription: text,
  missedStatus: text, statusLabels: z.record(z.string(), text), statusUnknown: text, errorTitle: text, cancelFailed: text, checkInFailed: text,
}).parse(source);

/** The word shown for a stored appointment status; a stored code is never shown as it is. */
export const appointmentStatusLabel = (status?: string): string => status === 'CANCELLED_NO_SHOW' ? appointmentActionContent.missedStatus
  : appointmentActionContent.statusLabels[status || 'COMPLETED'] ?? appointmentActionContent.statusUnknown;
