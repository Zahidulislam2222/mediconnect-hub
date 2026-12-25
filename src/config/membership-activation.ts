import { z } from 'zod';
import source from './membership-activation.json';

/** How often and how long the page asks whether a paid plan has started. A missing value would mean checks without an end. */
export const activationSchema = z.object({
  checkEveryMs: z.number().int().min(1000).max(60_000),
  checkForMs: z.number().int().min(10_000).max(10 * 60_000),
}).strict();
export default activationSchema.parse(source);
