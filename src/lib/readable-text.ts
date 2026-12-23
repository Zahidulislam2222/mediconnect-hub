/** Names and emails can be stored encrypted; that stored form starts with this marker (backend shared/kms-crypto). */
const ENCRYPTED_MARKER = 'phi:';

/**
 * A stored name or email for display. Ciphertext is never shown, and null means the service could not read the value:
 * both give the "protected" text. A value that was never given has its own text.
 */
export function readableText(value: unknown, labels: { protected: string; missing: string }): string {
  if (value === null) return labels.protected;
  if (typeof value !== 'string' || !value.trim()) return labels.missing;
  return value.trimStart().toLowerCase().startsWith(ENCRYPTED_MARKER) ? labels.protected : value;
}
