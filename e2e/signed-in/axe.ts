import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
/** WCAG 2.0-2.2 level A and AA rules. Automated rules find only part of the accessibility problems. */
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

export interface Violation { id: string; impact?: string | null; nodes: { target: string; summary: string }[] }

export async function axeViolations(page: Page): Promise<Violation[]> {
  if (!await page.evaluate(() => 'axe' in window)) await page.evaluate(axeSource);
  return page.evaluate(async tags => {
    const axe = (window as unknown as { axe: { run(root: Document, options: object): Promise<{ violations: Array<{ id: string; impact?: string | null;
      nodes: Array<{ target: unknown[]; html: string; failureSummary?: string }> }> }> } }).axe;
    const { violations } = await axe.run(document, { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations'] });
    return violations.map(({ id, impact, nodes }) => ({ id, impact, nodes: nodes.map(node => ({
      target: node.target.join(' '), summary: `${node.html.slice(0, 220)} :: ${(node.failureSummary ?? '').replace(/\s+/g, ' ').slice(0, 260)}` })) }));
  }, WCAG_TAGS);
}
