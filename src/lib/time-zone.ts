import { z } from 'zod';
import source from '@/content/doctor-schedule.json';

const text = z.string().trim().min(1);
export const scheduleContent = z.object({ noteLabel: text, note: text.includes('{zone}').includes('{minutes}'),
  zoneChange: text.includes('{saved}').includes('{zone}') }).strict().parse(source);

/** This browser's IANA time zone, or undefined when it does not tell. */
export function browserTimeZone(): string | undefined {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined; } catch { return undefined; }
}
