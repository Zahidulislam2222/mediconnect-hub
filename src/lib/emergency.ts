import { z } from 'zod';
import source from '@/content/emergency.json';
import { HttpResponseError, isRejection, rejectionReason, serviceMessage } from '@/lib/api';

const text = z.string().trim().min(1);
export const emergencyContent = z.object({ numbers: z.object({ US: text, EU: text }).strict(), sentTitle: text, sentDescription: text, alertId: text.includes('{id}'),
  notNeededTitle: text, notNeededDescription: text, refusedTitle: text, refusedDescription: text, refusedOther: text, unconfirmedTitle: text, unconfirmedDescription: text,
  call: text.includes('{number}') }).strict().parse(source);

export interface EmergencyNotice { title: string; description: string }
const copy = emergencyContent;
const callNow = () => copy.call.replace('{number}', copy.numbers[localStorage.getItem('userRegion') === 'EU' ? 'EU' : 'US']);

const namesNumber = (text: string) => Object.values(copy.numbers).some(number => new RegExp(`\\b${number}\\b`).test(text));
/** The text with the line that says where to turn in an emergency, exactly once: the services end their own texts with it. */
export const withEmergencyCall = (text: string): string => namesNumber(text) ? text : `${text}\n\n${callNow()}`;
/**
 * What the service wrote about a failed request, for the assistant, the symptom checker and the picture check. A reply that
 * is not in our services' form (a gateway's `{ message: "Forbidden" }`) explains nothing, so the page keeps its own text.
 */
export function careText(error: unknown, text: string | undefined): string | undefined {
  if (!text) return undefined;
  const foreign = error instanceof HttpResponseError && error.code === undefined
    && (error.serverReason === undefined || error.serverReason === error.explanation) && !namesNumber(text);
  return foreign ? undefined : withEmergencyCall(text);
}

/** Only `success: true` means that somebody was notified; a 200 with `success: false` means that nothing was sent. */
export function emergencyAnswer(answer: { success?: unknown; appointmentId?: unknown } | null | undefined): EmergencyNotice {
  if (answer?.success === true) {
    const id = typeof answer.appointmentId === 'string' ? ` ${copy.alertId.replace('{id}', answer.appointmentId)}` : '';
    return { title: copy.sentTitle, description: `${copy.sentDescription}${id}` };
  }
  return answer?.success === false ? { title: copy.notNeededTitle, description: `${copy.notNeededDescription} ${callNow()}` } : emergencyFailure(null);
}
/** A refusal sent nothing. After any other failure nobody knows, so the person must not rely on it. */
export function emergencyFailure(error: unknown): EmergencyNotice {
  return isRejection(error)
    ? { title: copy.refusedTitle, description: `${serviceMessage(error) ?? rejectionReason(error) ?? (error.status === 403 ? copy.refusedDescription : copy.refusedOther)} ${callNow()}` }
    : { title: copy.unconfirmedTitle, description: `${copy.unconfirmedDescription} ${callNow()}` };
}
