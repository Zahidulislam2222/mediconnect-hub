/** Imported by the page's code, but these answers never fail. */
export class HttpResponseError extends Error {}
export class MutationOutcomeUnknownError extends Error {}
export const isRejection = () => false;
export const rejectionReason = () => undefined;
export const serviceMessage = () => undefined;
export const sentenceOf = () => undefined;
export const refusalSentence = () => undefined;
export const isExpiredCursor = () => false;
export const isTransientFailure = () => false;
export const api = {
  get: async path => path.includes('/schedule')
    ? { timezone: 'Asia/Kolkata', schedule: { Monday: '09:15-10:15' } }
    : { existingBookings: [] },
  post: async (path, body) => {
    window.__bookingPosts.push({ path, body });
    return { id: 'test-appointment' };
  },
};
