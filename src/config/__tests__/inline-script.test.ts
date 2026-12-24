// Batch 2 S7: the connected site's policy allows no inline script, so index.html must not depend on one.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

const read = (file: string) => readFileSync(path.resolve(process.cwd(), file), 'utf8');
it('index.html has no inline script, and the global the video library needs is set before the application loads', () => {
  const scripts = [...read('index.html').matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
  expect(scripts.length).toBeGreaterThan(0);
  for (const [, attributes, body] of scripts) { expect(attributes).toContain('src='); expect(body.trim()).toBe(''); }
  expect(read('src/main.tsx').trimStart().startsWith("import './global-shim';")).toBe(true);
});
