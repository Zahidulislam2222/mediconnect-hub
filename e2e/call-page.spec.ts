import { expect, test, type Page } from './test';
import { callPath, callReply, joinCall, lastLine, running, watchDevices } from './signed-in/call';
import { openSignedIn } from './signed-in/session';
import chat from '../src/content/call-chat.json' with { type: 'json' };
import controls from '../src/content/control-labels.json' with { type: 'json' };

/**
 * The call page with a camera and microphone made by the browser. The meeting itself never connects: the page, its own
 * camera and its chat are what is checked here (live check 2026-12-24 and its review).
 */
test.use({ permissions: ['camera', 'microphone'] });
async function join(page: Page) {
  await watchDevices(page);
  await openSignedIn(page, { role: 'patient', reply: callReply });
  await page.goto(callPath);
  await joinCall(page);
}
const insideWindow = async (page: Page, label: string) => {
  const box = await page.getByRole('button', { name: label }).boundingBox(); const size = page.viewportSize()!;
  expect(box, label).not.toBeNull();
  expect(box!.y, label).toBeGreaterThanOrEqual(0); expect(box!.y + box!.height, label).toBeLessThanOrEqual(size.height);
  expect(box!.x, label).toBeGreaterThanOrEqual(0); expect(box!.x + box!.width, label).toBeLessThanOrEqual(size.width);
};

test('a long conversation leaves the call buttons and the message box where they are', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 700 });
  await join(page);
  await expect(page.getByText(lastLine)).toBeInViewport();
  for (const label of [controls.mute, controls.cameraOff, controls.leaveCall, chat.send]) await insideWindow(page, label);
  await expect(page.getByRole('button', { name: chat.openPanel })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /assistant/i })).toHaveCount(0);
});

test('on a phone the chat opens over the video and closes again', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 700 });
  await join(page);
  for (const label of [controls.mute, controls.cameraOff, controls.leaveCall, chat.openPanel]) await insideWindow(page, label);
  await expect(page.getByLabel(chat.inputLabel)).toBeHidden();
  await page.getByRole('button', { name: chat.openPanel }).click();
  await expect(page.getByText(lastLine)).toBeInViewport();
  for (const label of [controls.leaveCall, chat.send, chat.closePanel]) await insideWindow(page, label);
  await page.getByRole('button', { name: chat.closePanel }).click();
  await expect(page.getByLabel(chat.inputLabel)).toBeHidden();
});

test('the camera is really off after "off", runs again after "on", and everything is off after leaving', async ({ page }) => {
  await join(page);
  await expect.poll(() => running(page, 'video')).toBe(1);
  await page.getByRole('button', { name: controls.cameraOff }).click();
  await expect.poll(() => running(page, 'video')).toBe(0);
  expect(await running(page, 'audio')).toBeGreaterThan(0);
  await page.getByRole('button', { name: controls.cameraOn }).click();
  await expect.poll(() => running(page, 'video')).toBe(1);
  await page.getByRole('button', { name: controls.leaveCall }).click();
  await expect.poll(async () => await running(page, 'video') + await running(page, 'audio')).toBe(0);
});
