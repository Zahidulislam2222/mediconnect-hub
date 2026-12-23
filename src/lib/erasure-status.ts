import notices from '@/content/privacy-notices.json';
import { isRejection, MutationOutcomeUnknownError, refusalSentence } from '@/lib/api';

/** Where the deletion of a patient's account stands, for the page itself: a short notice would be gone too soon. */
export interface ErasureNotice { title: string; text: string; /** The deletion may have started. */ started?: boolean }

// Protocol constants of the patient service.
const INCOMPLETE = 'ERASURE_INCOMPLETE';
const RUNNING = 409;
const MINUTE = 60_000;
const unfinished: ErasureNotice = { title: notices.erasureUnfinishedTitle, text: notices.erasureUnfinishedDescription, started: true };
const running: ErasureNotice = { title: notices.erasureRunningTitle, text: notices.erasureRunningDescription, started: true };

function approved(waitMs: number): ErasureNotice {
  if (waitMs <= 0) return { title: notices.approvedReadyTitle, text: notices.approvedReadyDescription };
  return { title: notices.approvedWaitingTitle, text: notices.approvedWaitingDescription.replace('{minutes}', String(Math.ceil(waitMs / MINUTE)))
    .replace('{time}', new Date(Date.now() + waitMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })) };
}

/** The answer to a request that did not finish the deletion. */
export function erasureAnswer(reply: { approved?: unknown; retryAfterSeconds?: unknown } | null | undefined): ErasureNotice {
  if (reply?.approved !== true) return { title: notices.erasureRecordedTitle, text: notices.erasureRecordedDescription };
  const seconds = Number(reply.retryAfterSeconds);
  return approved(seconds > 0 ? seconds * 1000 : notices.erasureWaitMinutes * MINUTE);
}

/** A failed request: only a refusal means that nothing was started, and that only by this request, not by the `earlier` one. */
export function erasureFailure(error: unknown, earlier?: ErasureNotice | null): ErasureNotice {
  if (isRejection(error)) {
    if (error.status === RUNNING) return running;
    const started = earlier?.started === true;
    return { title: notices.erasureRefusedTitle, started,
      text: refusalSentence(error) ?? (started ? notices.erasureRefusedInDoubtDescription : notices.erasureRefusedDescription) };
  }
  if (error instanceof MutationOutcomeUnknownError && error.reply?.code === INCOMPLETE) return unfinished;
  return { title: notices.erasureUnknownTitle, text: notices.erasureUnknownDescription, started: true };
}

/** What the stored profile says, so that it is still on the page after a reload. */
export function storedErasure(profile: Record<string, any>): ErasureNotice | null {
  const { erasure, erasureApproval, legalHold } = profile;
  if (erasure?.state === 'RETRY_REQUIRED') return unfinished;
  if (erasure?.state === 'IN_PROGRESS') return running;
  if (erasure?.state === 'COMPLETED') return { title: notices.erasureCompletedTitle, text: notices.erasureCompletedDescription, started: true };
  if (erasure?.state !== 'REVIEW_REQUIRED') return null;
  if (legalHold || erasureApproval?.decision !== 'APPROVED' || erasureApproval.requestId !== erasure.requestId) return erasureAnswer(null);
  const since = Date.now() - Date.parse(erasureApproval.reviewedAt ?? erasure.requestedAt);
  return approved(notices.erasureWaitMinutes * MINUTE - (Number.isFinite(since) ? since : 0));
}
