import accountTexts from '@/content/account-state.json';
import { isRejection } from '@/lib/api';
import type { SessionRefusal } from '@/lib/session-identity';

// Codes of the services for an account that can no longer start anything (protocol constants).
export const ACCOUNT_CLOSING = 'ACCOUNT_CLOSING';
export const ACCOUNT_SUSPENDED = 'ACCOUNT_SUSPENDED';

/** The account is being erased or is erased: nothing in it can be changed any more, so the person is signed out. */
export const isAccountClosing = (error: unknown): boolean => isRejection(error) && error.status === 403 && error.code === ACCOUNT_CLOSING;
/** For services that send only the code of such an account, without a text. */
export const accountStateText = (error: unknown): string | undefined =>
  isRejection(error) && error.status === 403 ? (accountTexts as Record<string, string | undefined>)[error.code ?? error.serverReason ?? ''] : undefined;
/** Route state for the sign-in page, which then explains why the session ended. */
export const accountClosingState: { sessionRefused: SessionRefusal } = { sessionRefused: 'account-closing' };
