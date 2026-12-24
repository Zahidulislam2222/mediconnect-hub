/** Stripe's type for card details its own form refused before anything was sent (protocol constant). */
const VALIDATION_ERROR = 'validation_error';

/** Why the card form refused the input, or null when the payment may have reached the provider. */
export function cardInputProblem(error: { type?: string; message?: string } | undefined, fallback: string): string | null {
  return error?.type === VALIDATION_ERROR ? error.message ?? fallback : null;
}
