import { expect, test } from './test';
import pickup from '../src/content/pickup-scan.json' with { type: 'json' };
import { openSignedIn } from './signed-in/session';

/** Review of 2026-12-24: the pickup page worked, but no menu or link led to it. */
test('a doctor finds the medicine pickup in the menu', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openSignedIn(page, { role: 'doctor' });
  await page.goto('/doctor-dashboard');
  await page.getByRole('link', { name: pickup.menu }).click();
  await expect(page.getByRole('heading', { name: pickup.title })).toBeVisible();
});
