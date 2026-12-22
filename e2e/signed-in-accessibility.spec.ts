import { test, expect } from '@playwright/test';
import { axeViolations } from './signed-in/axe';
import { openSignedIn } from './signed-in/session';
import { person, type Role } from './signed-in/data';

/** Every main signed-in page, with a text that is on the page only after its data has loaded. */
const pages: Record<Role, [path: string, ready: string | RegExp][]> = {
  patient: [
    ['/patient-dashboard', /Dr\. Dana Sample/], ['/appointments', /Dr\. Dana Sample/], ['/billing', /\$12\.50/], ['/subscription', /Plus/],
    ['/consultation', /No appointment selected/], ['/consultation?appointmentId=apt-now', /Join Consultation/], ['/patient/messages', /Dr\. Dana Sample/],
    ['/patient/messages?appointmentId=apt-now', /Your results are ready/], ['/symptom-checker', /symptom/i], ['/healthRecords', /lab-report\.pdf/],
    ['/pharmacy', /Examplomycin/], ['/patient/settings', /Notification/i], ['/knowledge', /Eating well/],
    ['/knowledge/article-1', /Synthetic article text/],
  ],
  doctor: [
    ['/doctor-dashboard', /Pat Example/], ['/patient-queue', /Pat Example/], ['/analytics', /4,200/], ['/doctor/messages', /Pat Example/],
    ['/doctor/messages?appointmentId=apt-now', /Your results are ready/], ['/live-monitoring', /Pat Example/],
    [`/live-monitoring?patientId=${person.patient.id}`, /Pat Example/], ['/patient-records', /Pat Example/],
    [`/patient-records?patientId=${person.patient.id}`, /Pat Example/], ['/prescriptions', /Pat Example/], ['/clinical-tools', /Drug/],
    ['/pharmacy/scan', /Pickup code/], ['/doctor/settings', /Monday/], ['/doctor/knowledge', /Eating well/],
    ['/doctor/knowledge/article-1', /Synthetic article text/],
  ],
  admin: [
    ['/admin/dashboard', /11,600/], ['/admin/users', /Pat Example/], ['/admin/closures', /Dr\. Dana Sample/],
    ['/admin/audit-logs', /Synthetic audit entry/], ['/admin/system', /booking-service/],
  ],
  staff: [
    ['/staff/dashboard', /Notice 1/], ['/staff/schedule', /Radiology/], ['/staff/tasks', /Task t-1/], ['/staff/directory', /Sam Staff/],
  ],
};
const viewports = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };

for (const role of Object.keys(pages) as Role[]) for (const [size, viewport] of Object.entries(viewports)) {
  test(`${role} pages have no automatic WCAG A/AA violations (${size})`, async ({ page }, testInfo) => {
    test.setTimeout(300_000);
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const { unanswered } = await openSignedIn(page, { role });
    for (const [path, ready] of pages[role]) await test.step(path, async () => {
      await page.goto(path);
      await expect.soft(page.locator('body'), `${path} loads its data`).toContainText(ready, { timeout: 15_000 });
      // Entry animations change opacity, which axe reads as low contrast; measure the finished page.
      await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => undefined))));
      const violations = await axeViolations(page);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await testInfo.attach('axe', { body: JSON.stringify({ role, size, path, url: page.url(), overflow, violations }), contentType: 'application/json' });
      expect.soft(violations, `${path} (${size})`).toEqual([]);
      expect.soft(overflow, `${path} (${size}) does not scroll sideways`).toBeLessThanOrEqual(0);
    });
    expect.soft(unanswered, 'every request has a synthetic answer').toEqual([]);
  });
}

/** Forms and dialogs that are not on the page until someone opens them. */
const opened: [role: Role, path: string, button: string | RegExp, popup: 'dialog' | 'alertdialog' | 'form'][] = [
  ['patient', '/appointments', 'Book New', 'form'],
  ['patient', '/billing', 'Open the MediConnect AI assistant', 'dialog'],
  ['doctor', '/patient-queue', 'Show the summary of today', 'dialog'],
  ['staff', '/staff/tasks', 'Create Task', 'dialog'], ['staff', '/staff/tasks', /^Update task/, 'dialog'],
  ['staff', '/staff/schedule', 'Create Shift', 'dialog'], ['staff', '/staff/schedule', /^Edit shift/, 'dialog'],
  ['admin', '/admin/users', /^(View|Details)/, 'dialog'], ['admin', '/admin/users', /^Suspend/, 'dialog'],
];
for (const [role, path, button, popup] of opened) for (const [size, viewport] of Object.entries(viewports)) {
  test(`${role} ${path}: ${button} (${size}) has no automatic WCAG A/AA violations`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openSignedIn(page, { role });
    await page.goto(path);
    await page.getByRole('button', { name: button, exact: typeof button === 'string' }).first().click();
    const shown = popup === 'form' ? page.locator('form') : page.getByRole(popup);
    await expect(shown.first()).toBeVisible();
    await page.waitForTimeout(500); // the opening animation changes opacity
    const violations = await axeViolations(page);
    await testInfo.attach('axe', { body: JSON.stringify({ role, size, path: `${path} [${button}]`, url: page.url(), overflow: 0, violations }), contentType: 'application/json' });
    expect(violations).toEqual([]);
  });
}
