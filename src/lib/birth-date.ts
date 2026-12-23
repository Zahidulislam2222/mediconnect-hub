import { z } from 'zod';
import policySource from '@/config/birth-date.json';
import contentSource from '@/content/birth-date.json';

const text = z.string().trim().min(1);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const policy = z.object({ earliest: isoDate, settingsPath: text.startsWith('/'), fieldId: text }).strict().parse(policySource);
export const birthDateContent = z.object({
  label: text, optionalLabel: text, whyAtSignUp: text, whyInSettings: text,
  invalidTitle: text, invalidDescription: text.includes('{earliest}'), addLink: text, notKeptTitle: text, notKeptDescription: text,
}).strict().parse(contentSource);

export const earliestBirthDate = policy.earliest;
export const birthDateFieldId = policy.fieldId;
/** Opens Settings with the date of birth field focused. */
export const birthDateSettingsLink = { pathname: policy.settingsPath, hash: `#${policy.fieldId}` } as const;

/** Today in the browser's own calendar, as YYYY-MM-DD. */
export function latestBirthDate(now = new Date()): string {
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
}
/** The range the patient service accepts (shared/validation.ts in the backend repository). */
export function isBirthDate(value: string): boolean {
  if (!isoDate.safeParse(value).success || value < policy.earliest || value > latestBirthDate()) return false;
  // 31 February is read as a day in March, so the date must come back unchanged.
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}
/** The date from a stored profile, or an empty string when there is none that can be shown. */
export function storedBirthDate(value: unknown): string {
  const date = typeof value === 'string' ? value.slice(0, 10) : '';
  return isBirthDate(date) ? date : '';
}
