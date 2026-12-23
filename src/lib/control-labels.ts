import { z } from 'zod';
import source from '@/content/control-labels.json';

/** Names for icon-only and repeated controls, read by screen readers. */
export const controlLabels = source;
z.record(z.string(), z.string().trim().min(1)).parse(source);
export const labelFor = (label: keyof typeof source, name: string): string => source[label].split('{name}').join(name);
