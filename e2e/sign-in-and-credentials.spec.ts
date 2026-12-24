import { expect, test, type APIRequestContext, type Page } from './test';
import { axeViolations } from './signed-in/axe';
import { clientIdOf, openSignedIn, syntheticTokens } from './signed-in/session';
import { doctorProfile, type Role } from './signed-in/data';
import policy from '../src/content/session-policy.json' with { type: 'json' };
import layout from '../src/content/signed-in-layout.json' with { type: 'json' };
import review from '../src/content/credential-review.json' with { type: 'json' };
import status from '../src/content/credential-status.json' with { type: 'json' };
import signUp from '../src/content/sign-up.json' with { type: 'json' };
import labels from '../src/content/control-labels.json' with { type: 'json' };
import planChange from '../src/content/plan-change.json' with { type: 'json' };
import erasure from '../src/content/erasure-retry.json' with { type: 'json' };

/** The development server adds inline scripts and demo buttons that a finished build does not have. */
const isDevServer = async (request: APIRequestContext) => (await (await request.get('/')).text()).includes('/@vite/client');
const storedTokens = (page: Page) => page.evaluate(() => Object.keys(localStorage).filter(key => /\.(accessToken|idToken|refreshToken|LastAuthUser)$/.test(key)));
const pathOf = (page: Page) => new URL(page.url()).pathname;
const settled = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => undefined))));

/** The real Amplify sign-in with a password and an authenticator code; only Cognito's answers are synthetic. */
function cognitoFor(role: Role) {
  return (target: string, body: Record<string, any>) => {
    if (target === 'InitiateAuth' && body.AuthFlow === 'USER_SRP_AUTH') return { body: { ChallengeName: 'PASSWORD_VERIFIER', Session: 'synthetic-session-value-1',
      ChallengeParameters: { SALT: 'a1b2c3d4', SECRET_BLOCK: 'c3ludGhldGlj', SRP_B: 'ab'.repeat(384), USERNAME: 'synthetic', USER_ID_FOR_SRP: 'synthetic' } } };
    if (target === 'RespondToAuthChallenge' && body.ChallengeName === 'PASSWORD_VERIFIER') return { body: { ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: 'synthetic-session-value-2', ChallengeParameters: {} } };
    if (target === 'RespondToAuthChallenge') return { body: syntheticTokens(role, body.ClientId) };
    return undefined;
  };
}

for (const [role, region] of [['patient', 'US'], ['patient', 'EU'], ['doctor', 'US'], ['doctor', 'EU'], ['admin', 'US'], ['admin', 'EU'], ['staff', 'US'], ['staff', 'EU']] as [Role, 'US' | 'EU'][]) {
  test(`${role} ${region}: a sign-in survives a reload and a sign-out leaves no token`, async ({ page }) => {
    await openSignedIn(page, { role, signedOut: true, cognito: cognitoFor(role) });
    const portal = role === 'admin' || role === 'staff';
    await page.goto(portal ? policy.mfaLoginPath : '/auth');
    if (portal) {
      await page.getByRole('button', { name: region, exact: true }).click();
      await page.getByRole('button', { name: role === 'admin' ? 'Admin' : 'Staff', exact: true }).click();
    } else {
      await page.getByRole('tab', { name: region, exact: true }).click();
      await page.getByRole('tab', { name: role === 'doctor' ? 'Doctor' : 'Patient' }).click();
    }
    await page.getByLabel('Email Address').fill('person@example.test');
    await page.getByLabel('Password', { exact: true }).fill('Synthetic-1');
    await page.keyboard.press('Enter');
    const code = portal ? page.getByRole('textbox', { name: 'Six-digit authenticator code' }) : page.getByRole('textbox').first();
    await expect(page.getByText(portal ? 'MFA Verification' : 'Two-Factor Auth')).toBeVisible();
    await code.fill('123456');
    await page.getByRole('button', { name: portal ? /verify/i : 'Sign In Securely' }).last().click();
    await expect.poll(() => pathOf(page)).toBe(policy.home[role]);
    await expect(page.getByRole('main')).toBeVisible();

    const own = `CognitoIdentityServiceProvider.${clientIdOf(role, region)}.`;
    const tokens = await storedTokens(page);
    expect(tokens).toHaveLength(4);
    expect(tokens.filter(key => !key.startsWith(own))).toEqual([]);

    await page.reload();
    await expect(page.getByRole('main')).toBeVisible();
    expect(pathOf(page)).toBe(policy.home[role]);
    await page.getByRole('button', { name: layout.logOut }).first().click();
    await expect.poll(() => pathOf(page)).toMatch(/^\/(auth|admin-auth)$/);
    await expect.poll(() => storedTokens(page)).toEqual([]);
    await page.goto(policy.home[role]);
    await expect.poll(() => pathOf(page)).toMatch(/^\/(auth|admin-auth)$/);
  });
}

/** Enough of the payment library for the page to open its windows; no card is entered and nothing is paid. */
const paymentLibrary = `window.Stripe = Object.assign(() => ({ elements: () => ({ getElement: () => null, create: () => ({ mount() {}, on() {}, off() {}, destroy() {}, update() {} }), update() {} }),
  createToken() {}, createPaymentMethod() {}, confirmCardPayment() {}, registerAppInfo() {}, _registerWrapper() {} }), { version: 3 });`;

const viewports = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };
for (const [size, viewport] of Object.entries(viewports)) {
  test(`a member changes the plan with the keyboard, sees the charge first and gets no second subscription (${size})`, async ({ page }) => {
    await page.setViewportSize(viewport); await page.emulateMedia({ reducedMotion: 'reduce' });
    const writes: unknown[] = []; let planId = 'plus';
    await openSignedIn(page, { role: 'patient', reply: ({ method, path, body }) => {
      if (method === 'GET' && path === '/subscriptions/status') return { body: { planId, status: 'active', discountPercent: 20, freeGpVisitsRemaining: 0, familyMembers: [],
        cycleStart: '2026-12-20T12:00:00Z', cycleEnd: '2027-01-20T12:00:00Z', cancelAtPeriodEnd: false } };
      if (method !== 'POST' || !path.startsWith('/subscriptions/')) return undefined;
      writes.push({ path, body }); planId = 'premium';
      return { status: 202, body: { status: 'processing', planId: 'plus', requestedPlanId: 'premium' } };
    } });
    await page.route('https://js.stripe.com/**', route => route.fulfill({ contentType: 'application/javascript', body: paymentLibrary }));
    await page.goto('/subscription');
    await page.getByRole('button', { name: planChange.switchPlan }).press('Enter');
    const dialog = page.getByRole('dialog', { name: planChange.title.replace('{to}', 'MediConnect Premium') });
    await expect(dialog).toContainText('at most $20 before tax');
    await settled(page); expect(await axeViolations(page)).toEqual([]);
    expect(writes).toEqual([]);
    await dialog.getByRole('checkbox').press('Space');
    await dialog.getByRole('button', { name: planChange.confirm.replace('{to}', 'MediConnect Premium') }).press('Enter');
    await expect(dialog.getByRole('status')).toHaveText(planChange.changed.replace('{to}', 'MediConnect Premium'));
    expect(writes).toEqual([{ path: '/subscriptions/upgrade', body: { newPlanId: 'premium' } }]);
    await settled(page); expect(await axeViolations(page)).toEqual([]);
    const box = await dialog.boundingBox(); expect(box!.x).toBeGreaterThanOrEqual(0); expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
  });
  test(`credential review works with the keyboard and has no automatic WCAG A/AA violations (${size})`, async ({ page }) => {
    await page.setViewportSize(viewport); await page.emulateMedia({ reducedMotion: 'reduce' });
    const decisions: unknown[] = [];
    await openSignedIn(page, { role: 'admin', reply: ({ method, path, body }) => {
      if (method !== 'POST' || !path.startsWith('/doctors/credential-reviews/')) return undefined;
      decisions.push({ path, body }); return { body: { doctorId: 'waiting-1', verificationStatus: 'REJECTED_AUTO' } };
    } });
    await page.goto('/admin/users');
    await page.getByRole('tab', { name: 'Doctors' }).click();
    const opener = page.getByRole('button', { name: 'Review Dr. Wai Ting' });
    await expect(opener).toBeVisible(); await settled(page);
    expect(await axeViolations(page)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

    await opener.focus(); await page.keyboard.press('Enter');
    await expect(page.getByText(review.automaticTextWarning)).toBeVisible(); await settled(page); await page.waitForTimeout(500);
    expect(await axeViolations(page)).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden(); await expect(opener).toBeFocused();

    await page.keyboard.press('Enter');
    await page.getByRole('textbox', { name: review.note }).fill('The license number is not in the register.');
    await expect(page.getByRole('button', { name: review.approve, exact: true })).toBeDisabled();
    await expect(page.getByText(review.approveBlockedIdentity)).toBeVisible();
    await page.getByRole('button', { name: review.reject, exact: true }).focus(); await page.keyboard.press('Enter');
    await expect(page.getByText(review.rejectedTitle, { exact: true })).toBeVisible();
    expect(decisions).toEqual([{ path: '/doctors/credential-reviews/waiting-1', body: { decision: 'REJECT', note: 'The license number is not in the register.', reviewVersion: 'synthetic-version' } }]);
    await expect(page.getByRole('heading', { name: review.title })).toBeFocused();
  });

  test(`a rejected doctor is told why and can upload again (${size})`, async ({ page }) => {
    await page.setViewportSize(viewport); await page.emulateMedia({ reducedMotion: 'reduce' });
    const rejected = { ...doctorProfile, verificationStatus: 'REJECTED_AUTO', diplomaUrl: 's3://synthetic/diploma.pdf', credentialReviewNote: 'The name was not readable.' };
    await openSignedIn(page, { role: 'doctor', reply: ({ method, path }) => method === 'GET' && path === `/doctors/${doctorProfile.doctorId}` ? { body: rejected } : undefined });
    for (const path of ['/doctor/settings', '/doctor-dashboard']) {
      await page.goto(path);
      await expect(page.getByText(status.statuses.REJECTED_AUTO.title)).toBeVisible();
      await expect(page.getByText(rejected.credentialReviewNote)).toBeVisible(); await settled(page);
      expect(await axeViolations(page)).toEqual([]);
    }
    await page.getByRole('link', { name: status.upload }).click();
    await expect(page.getByText('Medical Credentials')).toBeVisible();
    await expect(page.getByText(rejected.credentialReviewNote)).toBeVisible(); await settled(page);
    expect(await axeViolations(page)).toEqual([]);
    await page.getByRole('button', { name: status.backToDashboard }).click();
    await expect.poll(() => pathOf(page)).toBe(policy.home.doctor);
  });

  test(`sign-up names every password rule and can send a new code (${size})`, async ({ page }) => {
    await page.setViewportSize(viewport); await page.emulateMedia({ reducedMotion: 'reduce' });
    const calls: string[] = [];
    await openSignedIn(page, { role: 'patient', signedOut: true, cognito: target => {
      calls.push(target);
      if (target === 'SignUp') return { body: { UserConfirmed: false, UserSub: 'synthetic', CodeDeliveryDetails: { DeliveryMedium: 'EMAIL', Destination: 'p***@e***' } } };
      if (target === 'ResendConfirmationCode') return { status: 400, body: { __type: 'UserNotFoundException', message: 'User does not exist.' } };
      return undefined;
    } });
    await page.goto('/auth');
    await page.getByRole('button', { name: /create|sign up|register/i }).last().click();
    await page.getByLabel('Full Name').fill('Pat Example'); await page.getByLabel('Email Address').fill('pat@example.test');
    const password = page.getByLabel('Password', { exact: true });
    await expect(password).toHaveAccessibleDescription(new RegExp(signUp.passwordRules.symbol.slice(0, 8)));
    await settled(page); expect(await axeViolations(page)).toEqual([]);
    await page.getByRole('checkbox').check(); await password.fill('Abcdefg1'); await page.keyboard.press('Enter');
    await expect(page.getByText(signUp.passwordRejectedTitle, { exact: true })).toBeVisible(); expect(calls).toEqual([]);
    await password.fill('Abcdefg1!'); await page.keyboard.press('Enter');
    const again = page.getByRole('button', { name: signUp.resendCode });
    await expect(again).toBeVisible(); await again.focus(); await page.keyboard.press('Enter');
    await expect(page.getByText(signUp.codeRequested)).toBeVisible();
    await expect(page.getByRole('button', { name: /another code in \d+ seconds/ })).toBeFocused();
    await page.keyboard.press('Enter'); expect(calls.filter(call => call === 'ResendConfirmationCode')).toHaveLength(1);
    // The open toast: the library's two focus stops around it are hidden and pass the focus on at once; nothing else may be wrong.
    const close = page.getByRole('button', { name: labels.closeNotification });
    await expect(close).toBeAttached(); await settled(page);
    expect((await axeViolations(page)).filter(violation => violation.id !== 'aria-hidden-focus')).toEqual([]);
    await close.focus(); await page.keyboard.press('Enter'); await expect(close).toHaveCount(0);
    expect(await axeViolations(page)).toEqual([]);
  });

  test(`unfinished erasures have no automatic WCAG A/AA violations (${size})`, async ({ page }) => {
    await page.setViewportSize(viewport); await page.emulateMedia({ reducedMotion: 'reduce' });
    await openSignedIn(page, { role: 'admin' });
    await page.goto('/admin/closures');
    const run = page.getByRole('button', { name: erasure.retryDoctor.replace('{id}', 'erased-1') });
    await expect(run).toBeVisible(); await settled(page); expect(await axeViolations(page)).toEqual([]);
    await run.focus(); await page.keyboard.press('Enter');
    await expect(page.getByRole('alertdialog')).toBeVisible(); await page.waitForTimeout(500);
    expect(await axeViolations(page)).toEqual([]);
    await page.keyboard.press('Escape'); await expect(run).toBeFocused();
  });
}

test('the page needs no inline script, which the connected site\'s policy blocks', async ({ page, request }) => {
  test.skip(await isDevServer(request), 'about the finished build: run it with a preview of that build');
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(error.message));
  page.on('console', message => { if (/Content Security Policy/.test(message.text())) problems.push(message.text()); });
  await openSignedIn(page, { role: 'patient' });
  await page.route(url => url.pathname === '/patient-dashboard', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': "script-src 'self' https://js.stripe.com" } });
  });
  await page.goto('/patient-dashboard');
  await expect(page.getByRole('main')).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { global?: unknown }).global === window)).toBe(true);
  expect(problems).toEqual([]);
});

for (const viewport of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
  test(`the cookie question never hides the sign-up button for good (${viewport.width}x${viewport.height})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openSignedIn(page, { role: 'patient', signedOut: true, firstVisit: true });
    await page.goto('/auth');
    await expect(page.getByRole('button', { name: 'Accept All' })).toBeVisible();
    // Focus instead of a mouse click: this step must not depend on what the banner covers.
    await page.getByRole('button', { name: /create|sign up|register/i }).last().focus(); await page.keyboard.press('Enter');
    const submit = page.getByRole('button', { name: 'Create Secure Account' });
    await expect(submit).toBeVisible(); await settled(page);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const reachable = () => submit.evaluate(button => {
      const box = button.getBoundingClientRect();
      return [0.1, 0.5, 0.9].every(part => button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height * part)));
    });
    await expect.poll(reachable).toBe(true);
    // The room is given back once the question is answered.
    await page.getByRole('button', { name: 'Accept All' }).click();
    await expect(page.getByRole('button', { name: 'Accept All' })).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.body.style.paddingBottom)).toBe('');
  });
}

test('a production build offers no demo way around the checks', async ({ page, request }) => {
  test.skip(await isDevServer(request), 'about the finished build: run it with a preview of that build');
  await openSignedIn(page, { role: 'doctor', reply: ({ method, path }) => method === 'GET' && path === `/doctors/${doctorProfile.doctorId}`
    ? { body: { ...doctorProfile, isIdentityVerified: false, verificationStatus: 'UNVERIFIED' } } : undefined });
  await page.goto('/auth');
  await expect(page.getByText(/Identity Verification/i).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /Skip Verification/ })).toHaveCount(0);
});
