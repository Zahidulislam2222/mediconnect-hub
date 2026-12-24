import { expect, test, type Page, type WebSocketRoute } from './test';
import { appointments, person } from './signed-in/data';
import { openSignedIn, type SessionOptions } from './signed-in/session';
import copy from '../src/content/messages.json' with { type: 'json' };

/** The chat gateway announces a message over the connection the page opened; the page shows it without being asked. */
const ticket = 'A'.repeat(43);
async function openChat(page: Page, push: boolean) {
  const sockets: WebSocketRoute[] = []; const tickets: number[] = [];
  const reply: SessionOptions['reply'] = ({ path, query }) => {
    if (path === '/chat/history' && query.has('since')) return { body: { messages: [], checkedAt: new Date().toISOString() } };
    if (path !== '/chat/socket-ticket') return undefined;
    tickets.push(Date.now()); return { body: { ticket, region: 'US', expiresAt: 0, push } };
  };
  await openSignedIn(page, { role: 'patient', reply });
  // Registered last, so it answers instead of the closed door of the synthetic session.
  await page.routeWebSocket(url => url.searchParams.get('ticket') === ticket, socket => { sockets.push(socket); });
  await page.goto(`/patient/messages?appointmentId=${appointments[0].appointmentId}`);
  await expect(page.getByText('Your results are ready.').first()).toBeVisible();
  if (push) await expect.poll(() => sockets.length).toBe(1);
  return { sockets, tickets };
}
const announce = (socket: WebSocketRoute, senderId: string, text: string) =>
  socket.send(JSON.stringify({ type: 'message', messageId: `pushed-${text}`, senderId, text, timestamp: new Date().toISOString() }));

test('a message announced by the gateway appears at once, and one from another person does not', async ({ page }) => {
  const { sockets } = await openChat(page, true);
  await expect(page.getByText(copy.connectionLive)).toBeVisible();
  announce(sockets[0], 'somebody-else', 'Not for this conversation');
  announce(sockets[0], person.doctor.id, 'Pushed without a reload');
  await expect(page.getByText('Pushed without a reload').first()).toBeVisible({ timeout: 2000 });
  await expect(page.getByText('Not for this conversation')).toHaveCount(0);
});

test('a closed connection is opened again with a new ticket', async ({ page }) => {
  const { sockets, tickets } = await openChat(page, true);
  await sockets[0].close();
  await expect.poll(() => sockets.length, { timeout: 10_000 }).toBe(2);
  expect(tickets).toHaveLength(2);
  announce(sockets[1], person.doctor.id, 'After the interruption');
  await expect(page.getByText('After the interruption').first()).toBeVisible();
});

test('without push the page does not promise live messages, and opens no connection', async ({ page }) => {
  const { sockets } = await openChat(page, false);
  await expect(page.getByText(copy.connectionOpen)).toBeVisible();
  await expect(page.getByText(copy.connectionLive, { exact: true })).toHaveCount(0);
  expect(sockets).toHaveLength(0);
});
