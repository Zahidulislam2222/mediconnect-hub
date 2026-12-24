import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import path from 'node:path';
import controls from '../../../src/content/control-labels.json' with { type: 'json' };
import policy from '../../../src/content/session-policy.json' with { type: 'json' };
import { chromium, expect, test, type Browser, type Page } from '@playwright/test';

/**
 * The real app window, driven through the debugging port of Windows' web view. Synthetic people only: every request to a
 * service is answered here. Needs MEDICONNECT_APP (path of the program) and MEDICONNECT_SETTINGS (its public settings).
 */
const program = process.env.MEDICONNECT_APP ?? '';
const settingsFile = process.env.MEDICONNECT_SETTINGS ?? '';
if (!program || !settingsFile) throw new Error('MEDICONNECT_APP and MEDICONNECT_SETTINGS are needed');
Object.assign(process.env, JSON.parse(readFileSync(settingsFile, 'utf8')));

const PORT = 9322;
const HOME = 'https://tauri.localhost';
let app: ChildProcess | undefined;
let browser: Browser | undefined;

const listening = () => new Promise<boolean>(resolve => {
  const socket = connect(PORT, '127.0.0.1', () => { socket.destroy(); resolve(true); }).on('error', () => resolve(false));
});
const onGitHub = process.env.GITHUB_ACTIONS === 'true';
const shell = (script: string) => { const done = spawnSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' }); return done.stdout + done.stderr; };
/** GitHub's machine runs everything as administrator, and there the web view may take its options from the machine's rules only. */
function optionsForGitHub(options: string) {
  const key = 'HKLM\\Software\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments';
  const done = spawnSync('reg', ['add', key, '/v', path.basename(program), '/t', 'REG_SZ', '/d', options, '/f'], { encoding: 'utf8' });
  if (done.status !== 0) throw new Error(done.stderr);
}
async function start(...flags: string[]): Promise<Page> {
  const options = [`--remote-debugging-port=${PORT}`, ...flags].join(' ');
  if (onGitHub) optionsForGitHub(options);
  app = spawn(program, [], { env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: options }, stdio: 'ignore' });
  await expect.poll(listening, { timeout: 60_000 }).toBe(true).catch(error => {
    console.log(`Program ended: ${app?.exitCode ?? 'no'}\n${shell("Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'mediconnect|msedgewebview2' } | Select-Object -First 4 -ExpandProperty CommandLine; Get-WinEvent -FilterHashtable @{LogName='Application';Level=2} -MaxEvents 5 -ErrorAction SilentlyContinue | ForEach-Object Message")}`);
    throw error;
  });
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
  const page = browser.contexts()[0].pages()[0] ?? await browser.contexts()[0].waitForEvent('page');
  await page.waitForURL(url => url.origin === HOME, { waitUntil: 'domcontentloaded' }); // The window is empty for a moment.
  return page;
}
async function stop() {
  await browser?.close().catch(() => undefined);
  const running = app;
  app = undefined; browser = undefined;
  if (!running) return;
  if (running.exitCode === null) {
    const ended = new Promise(resolve => running.once('exit', resolve));
    spawnSync('taskkill', ['/PID', String(running.pid)]); // Asks the window to close, as a person does.
    const closed = await Promise.race([ended.then(() => true), new Promise(resolve => setTimeout(() => resolve(false), 10_000))]);
    if (!closed) spawnSync('taskkill', ['/F', '/T', '/PID', String(running.pid)]);
    expect(closed, 'the app closes when its window is closed').toBe(true);
  }
  await expect.poll(listening, { message: 'the web view ends with the app' }).toBe(false);
}
/** Asks the older of the two windows to close; Windows lists the one opened last first. */
function closeMainWindow(pid: number) {
  const script = `Add-Type -Namespace Test -Name Win -MemberDefinition '
[DllImport("user32.dll")] public static extern System.IntPtr FindWindowEx(System.IntPtr p, System.IntPtr a, string c, string t);
[DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(System.IntPtr w, out int id);
[DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr w, uint m, System.IntPtr a, System.IntPtr b);'
$none=[IntPtr]::Zero; $found=@(); $at=$none
while (($at=[Test.Win]::FindWindowEx($none,$at,[NullString]::Value,'MediConnect')) -ne $none) { $id=0; [void][Test.Win]::GetWindowThreadProcessId($at,[ref]$id); if ($id -eq ${pid}) { $found+=$at } }
if ($found.Count -ne 2) { throw "Expected two windows, found $($found.Count)" }
[void][Test.Win]::PostMessage($found[1],0x0010,$none,$none)`;
  const result = spawnSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr);
}
/** The app keeps a sign-in when it is closed, so the next person starts without the one before. */
async function clearSession() {
  const page = await start();
  await page.evaluate(() => localStorage.clear());
  await stop();
}
const running = () => (spawnSync('tasklist', ['/FI', `IMAGENAME eq ${path.basename(program)}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8' }).stdout.match(/\.exe"/giu) ?? []).length;

test.afterEach(stop);

test('starts at the sign-in page under its own secure address, with the reviewed content rules', async () => {
  const page = await start();
  expect(page.url()).toBe(`${HOME}/auth`);
  await expect(page.getByRole('main').or(page.getByRole('heading')).first()).toBeVisible();
  expect(await page.evaluate(() => ({ secure: isSecureContext, devices: typeof navigator.mediaDevices?.getUserMedia }))).toEqual({ secure: true, devices: 'function' });
  const refused = await page.evaluate(async () => {
    const broken = new Promise<string>(resolve => document.addEventListener('securitypolicyviolation', event => resolve(event.effectiveDirective), { once: true }));
    await fetch('https://elsewhere.example.test/').catch(() => undefined);
    return Promise.race([broken, new Promise<string>(resolve => setTimeout(() => resolve('nothing refused'), 5000))]);
  });
  expect(refused).toBe('connect-src');
  // Dialogs and menus add style elements while the app runs.
  expect(await page.evaluate(() => {
    const style = document.createElement('style'); style.textContent = '#probe{width:123px}'; document.head.append(style);
    const probe = document.createElement('div'); probe.id = 'probe'; document.body.append(probe);
    const width = getComputedStyle(probe).width; style.remove(); probe.remove(); return width;
  })).toBe('123px');
});

test('the page gets no command of the app', async () => {
  const page = await start();
  const answers = await page.evaluate(async () => {
    const bridge = (window as unknown as { __TAURI_INTERNALS__?: { invoke(name: string, args?: object): Promise<unknown> } }).__TAURI_INTERNALS__;
    const names = ['plugin:app|version', 'plugin:window|create', 'plugin:webview|create_webview_window', 'plugin:event|emit', 'plugin:path|resolve_directory', 'plugin:opener|open_url', 'plugin:resources|close'];
    return Promise.all(names.map(name => bridge ? Promise.race([bridge.invoke(name, {}).then(() => `${name} answered`, () => 'refused'),
      new Promise<string>(resolve => setTimeout(() => resolve('refused'), 3000))]) : 'refused'));
  });
  expect(new Set(answers)).toEqual(new Set(['refused']));
});

test('the window does not leave the app, and terms open in a second window', async () => {
  const page = await start();
  for (const address of ['http://example.test/', 'file:///C:/Windows/win.ini', 'http://tauri.localhost/auth']) {
    await page.evaluate(target => { location.href = target; }, address).catch(() => undefined);
    await page.waitForTimeout(1000);
    expect(page.url()).toBe(`${HOME}/auth`);
  }
  await page.evaluate(() => { window.open('/terms-of-service', '_blank'); });
  // The web view gives the new window a page of its own, which only a new connection sees.
  const windows = await browser!.newBrowserCDPSession();
  const opened = async () => (await windows.send('Target.getTargets')).targetInfos.filter(target => target.type === 'page').map(target => target.url).sort();
  await expect.poll(opened).toEqual([`${HOME}/auth`, `${HOME}/terms-of-service`]);
  const again = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
  const terms = again.contexts()[0].pages().find(one => one.url().endsWith('/terms-of-service'));
  await expect(terms!.getByRole('heading', { level: 1 })).toBeVisible();
  await again.close();
  expect(page.url()).toBe(`${HOME}/auth`);
  // Closing the main window ends the app although the second one is open.
  const ended = new Promise(resolve => app!.once('exit', () => resolve(true)));
  closeMainWindow(app!.pid!);
  expect(await Promise.race([ended, new Promise(resolve => setTimeout(() => resolve(false), 10_000))]), 'the app ends with its main window').toBe(true);
});

const follow = (page: Page, address: string) => page.evaluate(href => {
  const link = document.createElement('a'); link.href = href; document.body.append(link); link.click();
}, address);
const within = async (seconds: number, seen: () => boolean) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 500))) if (seen()) return true;
  return false;
};

/** A skipped test must be seen: the run stays green, so the reason goes to the front page of the run. */
const notProven = (possible: boolean, reason: string) => {
  if (!possible) console.log(`::warning title=Outside links not proven::${reason}`);
  test.skip(!possible, reason);
};

test('a phone number opens the phone program of Windows, and the app stays where it is', async () => {
  test.skip(!onGitHub, 'Changes which program Windows uses for phone numbers; only on a machine that is thrown away');
  const file = path.join(process.env.RUNNER_TEMP ?? '', 'phone.txt');
  const phone = 'HKLM\\Software\\Classes\\tel'; // For the whole machine: the test runs as administrator there.
  for (const args of [[phone, '/ve', '/d', 'URL:tel'], [phone, '/v', 'URL Protocol', '/d', ''], [`${phone}\\shell\\open\\command`, '/ve', '/d', `cmd /c echo %1>> "${file}"`]]) {
    expect(spawnSync('reg', ['add', ...args, '/f']).status).toBe(0);
  }
  const dialled = (number: string) => existsSync(file) && readFileSync(file, 'utf8').includes(number);
  shell('Start-Process tel:111');
  notProven(await within(15, () => dialled('tel:111')), 'This Windows does not start a newly registered phone program, not even without the app');
  const page = await start();
  await follow(page, 'tel:112');
  expect(await within(15, () => dialled('tel:112'))).toBe(true);
  expect(page.url()).toBe(`${HOME}/auth`);
});

test('a web address outside the app opens in the browser of Windows', async () => {
  test.skip(!onGitHub, 'Opens a page in the browser of the person at this computer');
  const browsers = (address: string) => shell(`Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*${address}*' } | ForEach-Object Name`)
    .split(/\s+/u).filter(Boolean);
  shell('Start-Process https://windows.example.test/');
  notProven(await within(20, () => browsers('windows.example.test').length > 0), 'This Windows has no browser that opens an address, not even without the app');
  // A running browser takes the next address over within a moment and nothing is left to see. So both times it starts anew.
  for (const name of new Set(browsers('windows.example.test'))) spawnSync('taskkill', ['/F', '/T', '/IM', name]);
  expect(await within(10, () => browsers('windows.example.test').length === 0)).toBe(true);
  const page = await start();
  await follow(page, 'https://outside.example.test/');
  expect(await within(30, () => browsers('outside.example.test').length > 0), shell('Get-Process | Sort-Object StartTime -Descending -ErrorAction SilentlyContinue | Select-Object -First 25 Name, StartTime | Out-String')).toBe(true);
  expect(page.url()).toBe(`${HOME}/auth`);
});

test('a file the page makes can be saved', async () => {
  const page = await start();
  const saved = page.waitForEvent('download');
  await page.evaluate(() => {
    const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob(['synthetic record'], { type: 'text/plain' })); link.download = 'record.txt'; document.body.append(link); link.click();
  });
  const file = await saved;
  expect(file.suggestedFilename()).toBe('record.txt');
  expect(await file.failure()).toBeNull();
});

test('a second start shows the running app', async () => {
  await start();
  expect(running()).toBe(1);
  spawnSync(program, [], { timeout: 20_000 });
  expect(running()).toBe(1);
});

for (const role of ['patient', 'doctor', 'admin', 'staff'] as const) {
  const home = policy.home[role];
  test(`${role}: the session survives closing the app, and a sign-out ends it for good`, async () => {
    const { openSignedIn } = await import('../../../e2e/signed-in/session');
    let page = await start();
    await openSignedIn(page, { role });
    await page.goto(`${HOME}${home}`);
    await expect(page.getByRole('main')).toBeVisible();
    await stop();

    page = await start();
    expect(await page.evaluate(() => Object.keys(localStorage).some(key => key.endsWith('.refreshToken')))).toBe(true);
    await openSignedIn(page, { role });
    await page.goto(`${HOME}${home}`);
    await expect(page.getByRole('main')).toBeVisible();
    await page.locator('button').filter({ has: page.locator('svg.lucide-log-out') }).first().click();
    await expect.poll(() => new URL(page.url()).pathname, { timeout: 30_000 }).not.toBe(home);
    await stop();

    page = await start();
    expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.endsWith('Token')))).toEqual([]);
  });
}

test('a video visit uses the camera and the microphone, and both are off afterwards', async () => {
  const { callPath, callReply, joinCall, lastLine, running: live, watchDevices } = await import('../../../e2e/signed-in/call');
  const { openSignedIn } = await import('../../../e2e/signed-in/session');
  const page = await start('--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'); // Made by the web view, never a real camera.
  await watchDevices(page);
  await openSignedIn(page, { role: 'patient', reply: callReply });
  await page.goto(`${HOME}${callPath}`);
  await joinCall(page);
  await expect(page.getByText(lastLine)).toBeVisible();
  await expect.poll(() => live(page, 'video')).toBe(1);
  await page.getByRole('button', { name: controls.cameraOff }).click();
  await expect.poll(() => live(page, 'video')).toBe(0);
  await page.getByRole('button', { name: controls.leaveCall }).click();
  await expect.poll(async () => await live(page, 'video') + await live(page, 'audio')).toBe(0);
  await stop();
  await clearSession();
});

test('without a network the app still opens its pages', async () => {
  const page = await start();
  await page.context().setOffline(true);
  await page.goto(`${HOME}/terms-of-service`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});

for (const scale of [1, 2]) test(`the main pages have no automatic WCAG A/AA violations at ${scale * 100} % display size`, async () => {
  test.setTimeout(240_000);
  const { axeViolations } = await import('../../../e2e/signed-in/axe');
  const { openSignedIn } = await import('../../../e2e/signed-in/session');
  for (const role of ['patient', 'doctor', 'admin', 'staff'] as const) {
    const page = await start(`--force-device-scale-factor=${scale}`);
    expect(await page.evaluate(() => devicePixelRatio)).toBe(scale);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openSignedIn(page, { role });
    await page.goto(`${HOME}${policy.home[role]}`);
    await expect(page.getByRole('main')).toBeVisible();
    await page.waitForLoadState('networkidle');
    expect(await axeViolations(page), role).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${role} fits the window`).toBe(true);
    await stop();
    await clearSession();
  }
});
