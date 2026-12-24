import { resendSignUpCode } from 'aws-amplify/auth';

/**
 * Cognito answers that depend on the account (unknown, already confirmed, too many codes). They are not shown as
 * failures: a different answer would tell a stranger whether an address has an account.
 */
const ACCOUNT_ANSWERS = ['UserNotFoundException', 'InvalidParameterException', 'NotAuthorizedException', 'LimitExceededException', 'CodeDeliveryFailureException'];

/** Asks for a new confirmation code. Throws only when the request itself failed, whatever the address. */
export async function requestNewSignUpCode(email: string): Promise<void> {
  try { await resendSignUpCode({ username: email }); }
  catch (error) {
    if (!ACCOUNT_ANSWERS.includes((error as { name?: string } | null)?.name ?? '')) throw error;
  }
}
