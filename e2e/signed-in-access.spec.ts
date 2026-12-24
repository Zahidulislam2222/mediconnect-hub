import { expect, test } from '@playwright/test';
import { openSignedIn } from './signed-in/session';
import type { Role } from './signed-in/data';
import policy from '../src/content/session-policy.json' with { type: 'json' };
import sessionLimits from '../src/config/session-policy.json' with { type: 'json' };

/**
 * T8-43 in a real browser over the real App: direct link, reload and wrong role for every role, and a sign-in whose
 * account has no profile. The list is every protected route of src/App.tsx (checked by app-routes.test.ts).
 */
const own: Record<Role, string[]> = {
  patient: ['/patient-dashboard', '/billing', '/subscription', '/appointments', '/consultation', '/symptom-checker', '/healthRecords',
    '/pharmacy', '/patient/messages', '/patient/settings'],
  doctor: ['/doctor-dashboard', '/patient-queue', '/analytics', '/consultation', '/doctor/messages', '/live-monitoring', '/doctor/settings',
    '/patient-records', '/prescriptions', '/clinical-tools', '/doctor/knowledge', '/pharmacy/scan'],
  admin: ['/admin/dashboard', '/admin/users', '/admin/closures', '/admin/audit-logs', '/admin/system'],
  staff: ['/staff/dashboard', '/staff/schedule', '/staff/tasks', '/staff/directory'],
};
const roles = Object.keys(own) as Role[];
const everyRoute = [...new Set(roles.flatMap(role => own[role]))];
const pathOf = (url: string) => new URL(url).pathname;

for (const role of roles) {
  test(`${role}: every direct link opens the own page or goes to the own home`, async ({ page }) => {
    test.setTimeout(240_000);
    await openSignedIn(page, { role });
    for (const route of everyRoute) await test.step(route, async () => {
      await page.goto(route);
      const expected = own[role].includes(route) ? route : policy.home[role];
      await expect.poll(() => pathOf(page.url()), { message: `${role} opens ${route}` }).toBe(expected);
      await expect(page.getByText(policy.loading)).toHaveCount(0);
      expect(pathOf(page.url())).toBe(expected);
    });
  });
  test(`${role}: a reload keeps the page, and the sign-in page recognises the session`, async ({ page }) => {
    await openSignedIn(page, { role });
    const route = own[role][1];
    await page.goto(route);
    await expect(page.getByRole('main')).toBeVisible();
    await page.reload();
    await expect(page.getByRole('main')).toBeVisible();
    expect(pathOf(page.url())).toBe(route);
    await page.goto('/auth');
    await expect.poll(() => pathOf(page.url())).toBe(policy.home[role]);
  });
}

for (const role of ['patient', 'doctor'] as const) {
  const ownProfile = role === 'patient' ? '/patients/' : '/doctors/';
  test(`${role} without a profile is refused on a direct link, told why and signed out`, async ({ page }) => {
    await openSignedIn(page, { role, reply: ({ path }) => path.startsWith(ownProfile) ? { status: 404, body: { error: 'Not found' } } : undefined });
    await page.goto(policy.home[role]);
    await expect(page.getByRole('alert')).toContainText(policy.refusals['profile-missing'].title);
    expect(pathOf(page.url())).toBe('/auth');
    // No token stays behind, so a second try does not open the page either.
    expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.endsWith('Token')))).toEqual([]);
    await page.goto(policy.home[role]);
    await expect.poll(() => pathOf(page.url())).toBe('/auth');
  });
  test(`${role} keeps the session while the profile service is down, and enters after a retry`, async ({ page }) => {
    let down = true;
    await openSignedIn(page, { role, reply: ({ path }) => down && path.startsWith(ownProfile) ? { status: 503, body: { error: 'down' } } : undefined });
    await page.goto(policy.home[role]);
    await expect(page.getByRole('alert')).toContainText(policy.unavailableDescription, { timeout: 30_000 });
    expect(pathOf(page.url())).toBe(policy.home[role]);
    down = false;
    await page.getByRole('button', { name: policy.retryLabel }).click();
    await expect(page.getByRole('main')).toBeVisible();
    expect(pathOf(page.url())).toBe(policy.home[role]);
  });
}

test('a sign-out that gets no answer empties the screen at once, ends after the limit and says so', async ({ page }) => {
  await openSignedIn(page, { role: 'doctor' });
  let revokes = 0;
  await page.route('https://cognito-idp.*/**', route => {
    if (!route.request().headers()['x-amz-target']?.endsWith('.RevokeToken')) return route.fallback();
    revokes++; // Never answered.
  });
  await page.goto('/doctor-dashboard');
  await expect(page.getByRole('main')).toBeVisible();
  await page.locator('button').filter({ has: page.locator('svg.lucide-log-out') }).first().click();
  await expect(page.getByText(policy.signingOut)).toBeVisible({ timeout: 1000 });
  await expect(page.locator('svg.lucide-log-out')).toHaveCount(0);
  expect(pathOf(page.url())).toBe('/doctor-dashboard');
  await expect.poll(() => pathOf(page.url()), { timeout: sessionLimits.signOutWaitSeconds * 1000 + 3000 }).not.toBe('/doctor-dashboard');
  await expect(page.getByText(policy.signOutUnconfirmed).first()).toBeVisible();
  expect(revokes).toBe(1);
  expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.endsWith('Token')))).toEqual([]);
  await page.goto('/doctor-dashboard');
  await expect.poll(() => pathOf(page.url())).toBe('/auth');
});
test('a sign-out that the service refuses ends in this browser and says so', async ({ page }) => {
  let revokes = 0;
  await openSignedIn(page, { role: 'patient', cognito: target => target === 'RevokeToken' ? (revokes++, { status: 500, body: { __type: 'InternalErrorException' } }) : undefined });
  await page.goto('/patient-dashboard');
  await expect(page.getByRole('main')).toBeVisible();
  await page.locator('button').filter({ has: page.locator('svg.lucide-log-out') }).first().click();
  await expect.poll(() => pathOf(page.url())).toBe('/auth');
  await expect(page.getByText(policy.signOutUnconfirmed).first()).toBeVisible();
  expect(revokes).toBe(sessionLimits.signOutAttempts);
  expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.endsWith('Token')))).toEqual([]);
});
test('a sign-out in one tab ends the pages of the other tabs', async ({ page }) => {
  await openSignedIn(page, { role: 'patient' });
  await page.goto('/consultation');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const other = await page.context().newPage();
  await openSignedIn(other, { role: 'patient' });
  await other.goto('/patient-dashboard');
  await expect(other.getByRole('main')).toBeVisible();
  expect(pathOf(page.url())).toBe('/consultation');
  await other.locator('button').filter({ has: other.locator('svg.lucide-log-out') }).first().click();
  await expect.poll(() => pathOf(other.url())).toBe('/auth');
  await expect.poll(() => pathOf(page.url())).toBe('/auth');
});
test('"Sign out" on the screen of an unavailable account ends the session', async ({ page }) => {
  await openSignedIn(page, { role: 'patient', reply: ({ path }) => path.startsWith('/patients/') ? { status: 503, body: { error: 'down' } } : undefined });
  await page.goto('/patient-dashboard');
  await page.getByRole('button', { name: policy.signOutLabel }).click({ timeout: 30_000 });
  await expect.poll(() => pathOf(page.url())).toBe('/auth');
  await expect(page.getByText(policy.signOutUnconfirmed)).toHaveCount(0);
  expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.endsWith('Token')))).toEqual([]);
});

test('an account with the groups of two roles is refused and signed out instead of looping', async ({ page }) => {
  await openSignedIn(page, { role: 'patient', groups: ['patient', 'doctor'] });
  await page.goto('/patient-dashboard');
  await expect(page.getByRole('alert')).toContainText(policy.refusals['account-roles'].title);
  expect(pathOf(page.url())).toBe('/auth');
});
