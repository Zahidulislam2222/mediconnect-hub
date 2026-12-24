import { expect, test, type Locator, type Page } from './test';
import { openSignedIn } from './signed-in/session';
import assistant from '../src/content/assistant.json' with { type: 'json' };
import layout from '../src/content/signed-in-layout.json' with { type: 'json' };
import controls from '../src/content/control-labels.json' with { type: 'json' };
import pickup from '../src/content/pickup-scan.json' with { type: 'json' };

/** A person reads a popup before closing it. In the first milliseconds the dialog library still ignores Escape (react-dismissable-layer 1.1.10). */
const settled = (popup: Locator) => popup.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)).then(() => undefined));

/** Keyboard only: a popup opens with Enter, takes focus, closes with Escape and gives the focus back. */
async function opensAndCloses(page: Page, trigger: Locator, popup: Locator) {
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(popup).toBeVisible();
  await expect.poll(() => popup.evaluate(element => element.contains(document.activeElement)), { message: 'focus is inside' }).toBe(true);
  await page.keyboard.press('Tab');
  await expect.poll(() => popup.evaluate(element => element.contains(document.activeElement)), { message: 'Tab stays inside' }).toBe(true);
  await settled(popup);
  await page.keyboard.press('Escape');
  await expect(popup).toBeHidden();
  await expect(trigger).toBeFocused();
}

test('phone menu', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openSignedIn(page, { role: 'patient' });
  await page.goto('/patient-dashboard');
  await opensAndCloses(page, page.getByRole('button', { name: layout.openMenu }), page.getByRole('dialog', { name: layout.menuTitle }));
});

test('skip link moves past the side menu', async ({ page }) => {
  await openSignedIn(page, { role: 'patient' });
  await page.goto('/billing');
  await expect(page.getByRole('link', { name: layout.skipToContent })).toBeAttached(); // A built page first shows its start picture, which has a heading and a main part as well.
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: layout.skipToContent })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
});

test('doctor queue: actions menu and summary dialog', async ({ page }) => {
  await openSignedIn(page, { role: 'doctor' });
  await page.goto('/patient-queue');
  const actions = page.getByRole('button', { name: /^More actions for/ }).first();
  await actions.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();
  await expect(actions).toBeFocused();
  await opensAndCloses(page, page.getByRole('button', { name: controls.completedDetails }), page.getByRole('dialog'));
});

test('pickup form: the error is announced and the confirmation gives the focus back', async ({ page }) => {
  await openSignedIn(page, { role: 'doctor' });
  await page.goto('/pharmacy/scan');
  const code = page.getByRole('textbox', { name: pickup.inputLabel });
  await code.fill('wrong');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toHaveText(pickup.invalidCode);
  await expect(code).toHaveAttribute('aria-invalid', 'true');
  await code.fill('PICKUP-synthetic-1');
  await opensAndCloses(page, page.getByRole('button', { name: pickup.submit }), page.getByRole('alertdialog'));
});

test('staff dialogs', async ({ page }) => {
  await openSignedIn(page, { role: 'staff' });
  await page.goto('/staff/tasks');
  await opensAndCloses(page, page.getByRole('button', { name: /^Create Task$/ }), page.getByRole('dialog'));
  await opensAndCloses(page, page.getByRole('button', { name: /^Update task/ }).first(), page.getByRole('dialog'));
  await page.goto('/staff/schedule');
  await opensAndCloses(page, page.getByRole('button', { name: /^Create Shift$/ }), page.getByRole('dialog'));
  await opensAndCloses(page, page.getByRole('button', { name: /^Edit shift/ }).first(), page.getByRole('dialog'));
  await opensAndCloses(page, page.getByRole('button', { name: /^Delete shift/ }).first(), page.getByRole('alertdialog').or(page.getByRole('dialog')));
});

test('assistant panel', async ({ page }) => {
  await openSignedIn(page, { role: 'patient' });
  await page.goto('/billing');
  const opener = page.getByRole('button', { name: assistant.openLabel });
  await opener.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('textbox', { name: assistant.inputLabel })).toBeFocused();
  await expect(page.getByText(assistant.aiNotice)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: assistant.title })).toBeHidden();
  await expect(opener).toBeFocused();
});

test('a doctor can open a patient record without a mouse', async ({ page }) => {
  await openSignedIn(page, { role: 'doctor' });
  await page.goto('/patient-records');
  const patient = page.getByRole('button', { name: /Pat Example/ });
  await patient.focus();
  await page.keyboard.press('Enter');
  await expect(patient).toHaveAttribute('aria-current', 'true');
  // The id must not stand in the address, and a reload still opens the same patient.
  await expect(page).toHaveURL(/\/patient-records$/);
  await page.reload();
  await expect(patient).toHaveAttribute('aria-current', 'true');
  await expect(page).toHaveURL(/\/patient-records$/);
});
