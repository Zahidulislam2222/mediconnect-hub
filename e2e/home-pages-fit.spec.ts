import { expect, test } from './test';
import policy from '../src/content/session-policy.json' with { type: 'json' };
import layout from '../src/content/signed-in-layout.json' with { type: 'json' };
import { openSignedIn } from './signed-in/session';

/** Found by the Windows app in a window of 1024 px: a button of the staff page stuck out of the window. */
for (const role of ['patient', 'doctor', 'admin', 'staff'] as const) test(`the home page of ${role} fits every window width`, async ({ page }) => {
  test.setTimeout(90_000);
  await openSignedIn(page, { role });
  for (const width of [320, 390, 600, 767, 768, 830, 1023, 1024, 1100, 1280, 1440]) {
    // Opened anew at each width: a menu closed in a small window stays closed when the window grows.
    await page.setViewportSize({ width, height: 800 });
    await page.goto(policy.home[role]);
    await expect(page.getByRole('link', { name: layout.skipToContent })).toBeAttached();
    await page.waitForLoadState('networkidle');
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth), { message: `too wide at ${width} px`, timeout: 3000 }).toBeLessThanOrEqual(0);
  }
});
