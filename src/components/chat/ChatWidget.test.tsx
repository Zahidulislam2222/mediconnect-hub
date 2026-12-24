// Phase 7 assistant criteria C9/C10: AI identity, stop, restart, announcements, contact path, optional sources and
// the emergency alert, and a page that keeps working when the assistant is down.
import type * as ApiModule from '@/lib/api';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '@/components/chat/ChatWidget';
import { assistantContent as copy, assistantSettings } from '@/lib/assistant-content';
import { HttpResponseError, MutationOutcomeUnknownError } from '@/lib/api';
import { IsolatedFeature } from '@/components/IsolatedFeature';
import { clearAllSensitive } from '@/lib/secure-storage';
import { publicSiteRoutes } from '@/config/public-site-routing';

const mocks = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { post: mocks.post, get: vi.fn() } }));

const greeting = { sessionId: 'session-1', message: 'Hello from the service', intent: 'greeting', cached: false, remaining: 9 };
const answer = (extra: object = {}) => ({ sessionId: 'session-1', message: 'Open Appointments to book.', intent: 'faq', cached: false, remaining: 8, ...extra });
/** Rejects like the real client when the caller aborts. */
const pending = () => mocks.post.mockImplementationOnce((_path: string, _body: unknown, options?: { signal?: AbortSignal }) =>
  new Promise((_resolve, reject) => { options?.signal?.addEventListener('abort', () => reject(options.signal?.reason)); }));

async function openWidget() {
  render(<MemoryRouter><button>Page button</button><ChatWidget /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: copy.openLabel }));
  await waitFor(() => expect(screen.queryByText(copy.writing)).toBeNull());
  return screen.getByRole('dialog', { name: copy.title });
}
function ask(text: string) {
  fireEvent.change(screen.getByRole('textbox', { name: copy.inputLabel }), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: copy.sendLabel }));
}
const log = () => screen.getByRole('log', { name: copy.logLabel });

beforeEach(() => { mocks.post.mockReset(); mocks.post.mockResolvedValueOnce(greeting); });
afterEach(cleanup);

describe('assistant identity and help', () => {
  it('says it is an AI and shows the contact path even when the service is down', async () => {
    mocks.post.mockReset(); mocks.post.mockRejectedValue(new Error('TEST_DOWN'));
    await openWidget();
    expect(screen.getByText(copy.aiNotice)).toBeVisible();
    expect(within(log()).getByText(copy.greeting)).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent(copy.unavailable);
    expect(screen.getByRole('link', { name: copy.contactLabel })).toHaveAttribute('href', publicSiteRoutes.contact);
    expect(screen.getByRole('button', { name: 'Page button' })).toBeEnabled();
  });
  it('keeps the page when the assistant itself cannot be shown', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const Broken = () => { throw new Error('TEST_RENDER_FAILURE'); };
    render(<><p>The page</p><IsolatedFeature><Broken /></IsolatedFeature></>);
    expect(screen.getByText('The page')).toBeVisible();
    vi.restoreAllMocks();
  });
  it('shows the words the assistant marks as important in bold, and everything else as plain text', async () => {
    mocks.post.mockResolvedValueOnce(answer({ message: 'Open **Billing** now. 2 ** 3 <b>stays</b> **' }));
    await openWidget(); ask('Where?');
    const bold = await within(log()).findByText('Billing');
    expect(bold.tagName).toBe('STRONG');
    expect(bold.parentElement).toHaveTextContent('Open Billing now. 2 ** 3 <b>stays</b> **');
  });
  it('asks a signed-out visitor to sign in instead of claiming a failure', async () => {
    mocks.post.mockReset(); mocks.post.mockRejectedValue(new HttpResponseError('401 Unauthorized', 401));
    await openWidget();
    expect(screen.getByRole('alert')).toHaveTextContent(copy.signedOut);
  });
});

describe('conversation', () => {
  it('announces new messages in a polite log and names who wrote them', async () => {
    await openWidget();
    expect(log()).toHaveAttribute('aria-live', 'polite');
    mocks.post.mockResolvedValueOnce(answer());
    ask('How do I book?');
    expect(await within(log()).findByText('Open Appointments to book.')).toBeVisible();
    expect(within(log()).getByText('How do I book?').closest('[data-author]')).toHaveTextContent(copy.youLabel);
    expect(mocks.post).toHaveBeenLastCalledWith('/chatbot/message', { message: 'How do I book?', sessionId: 'session-1' }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });
  it('shows the emergency line of an answer once, complete and on its own line', async () => {
    await openWidget();
    const text = 'Open Billing.\n\nIn an emergency, call 911 now.';
    mocks.post.mockResolvedValueOnce(answer({ message: text }));
    ask('Where are my bills?');
    const shown = await within(log()).findByText(/In an emergency/);
    expect(shown.textContent).toBe(text);
    expect(shown).toHaveClass('whitespace-pre-wrap');
    expect(within(log()).getAllByText(/In an emergency/)).toHaveLength(1);
  });
  it.each([
    ['a plain text of a gateway', new HttpResponseError('Forbidden', 403, 'Forbidden', undefined, 'Forbidden'), copy.unavailable],
    ['a service text without the line', new HttpResponseError('IDENTITY', 403, 'IDENTITY', 'IDENTITY', 'Confirm your identity.'), 'Confirm your identity.'],
  ])('always says where to turn in an emergency, also after %s', async (_name, error, text) => {
    await openWidget();
    mocks.post.mockRejectedValueOnce(error);
    ask('Hello');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(text);
    expect(alert).toHaveTextContent(/911/);
    expect(alert).not.toHaveTextContent('Forbidden');
  });
  it('says that an answer is being written, and stops it on request', async () => {
    await openWidget();
    pending();
    ask('A long question');
    expect(screen.getByRole('status')).toHaveTextContent(copy.writing);
    const signal = mocks.post.mock.lastCall?.[2].signal as AbortSignal;
    fireEvent.click(screen.getByRole('button', { name: copy.stopLabel }));
    expect(signal.aborted).toBe(true);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(copy.stopped));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('textbox', { name: copy.inputLabel })).toHaveFocus();
    mocks.post.mockResolvedValueOnce(answer({ message: 'Second answer' }));
    ask('A new question');
    expect(await within(log()).findByText('Second answer')).toBeVisible();
  });
  it('restarts with an empty conversation and a new session', async () => {
    await openWidget();
    mocks.post.mockResolvedValueOnce(answer());
    ask('How do I book?');
    await within(log()).findByText('Open Appointments to book.');
    mocks.post.mockResolvedValueOnce({ ...greeting, sessionId: 'session-2', message: 'Fresh start' });
    fireEvent.click(screen.getByRole('button', { name: copy.restartLabel }));
    expect(await within(log()).findByText('Fresh start')).toBeVisible();
    expect(screen.queryByText('How do I book?')).toBeNull();
    expect(mocks.post).toHaveBeenLastCalledWith('/chatbot/message', { message: null, sessionId: undefined }, expect.anything());
    expect(screen.getByRole('status')).toHaveTextContent(copy.restarted);
  });
  it('a restart drops the answer that was still being written', async () => {
    await openWidget();
    let finish!: (value: unknown) => void;
    mocks.post.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    ask('Old question');
    mocks.post.mockResolvedValueOnce({ ...greeting, sessionId: 'session-2', message: 'Fresh start' });
    fireEvent.click(screen.getByRole('button', { name: copy.restartLabel }));
    await within(log()).findByText('Fresh start');
    await act(async () => finish(answer({ message: 'Late answer' })));
    expect(screen.queryByText('Late answer')).toBeNull();
  });
  it.each([
    [new HttpResponseError('ACCOUNT_SUSPENDED', 403, 'ACCOUNT_SUSPENDED', undefined, 'Service text: suspended.'), 'Service text: suspended.'],
    [new HttpResponseError('RATE_LIMIT_EXCEEDED', 429), copy.limitReached],
    [new HttpResponseError('TOKEN_LIMIT_EXCEEDED', 429), copy.limitReached],
    [new HttpResponseError('Too many requests. Please try again later.', 429), copy.tooManyRequests],
    [new HttpResponseError('TOO_MANY_REQUESTS', 429, 'TOO_MANY_REQUESTS', 'TOO_MANY_REQUESTS'), copy.tooManyRequests],
    [new HttpResponseError('TOO_MANY_REQUESTS', 429, 'TOO_MANY_REQUESTS', undefined, 'Service text: wait a minute.'), 'Service text: wait a minute.'],
    [new HttpResponseError('INVALID_MESSAGE', 400), copy.refused],
    [new HttpResponseError('401 Unauthorized', 401), copy.signedOut],
    [new Error('TEST_DOWN'), copy.unavailable],
  ])('announces a failed answer truthfully (%s) and keeps the question', async (error, message) => {
    await openWidget();
    mocks.post.mockRejectedValueOnce(error);
    ask('My question');
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: copy.inputLabel }).value).toBe('My question');
  });
  it.each([
    ['an account that is not verified', new HttpResponseError('IDENTITY_NOT_VERIFIED', 403, 'IDENTITY_NOT_VERIFIED', undefined, 'Verify first.\n\nEmergency: call 911.')],
    ['a service that is down', new MutationOutcomeUnknownError({ status: 503, code: 'ASSISTANT_UNAVAILABLE', message: 'Down.\n\nEmergency: call 112.' })],
    ['a daily limit', new HttpResponseError('RATE_LIMIT_EXCEEDED', 429, 'RATE_LIMIT_EXCEEDED', undefined, 'Limit reached.\n\nEmergency: call 911.')],
  ])('shows the service text with its emergency number after %s, and the person can still write', async (_label, error) => {
    mocks.post.mockReset(); mocks.post.mockRejectedValueOnce(error);
    await openWidget();
    expect(screen.getByRole('alert')).toHaveTextContent(/Emergency: call (911|112)\./);
    const box = screen.getByRole('textbox', { name: copy.inputLabel }); expect(box).toBeEnabled();
    mocks.post.mockResolvedValueOnce(answer({ intent: 'emergency', message: 'Call 911 now.' }));
    ask('chest pain');
    expect(await screen.findByText('Call 911 now.')).toBeVisible();
    expect(screen.getByText(copy.emergencyTitle)).toBeVisible();
  });
  it('limits the message to the length the service accepts', async () => {
    await openWidget();
    expect(screen.getByRole('textbox', { name: copy.inputLabel })).toHaveAttribute('maxlength', String(assistantSettings.messageMaxLength));
  });
  it('forgets the conversation when the session is cleared', async () => {
    await openWidget();
    mocks.post.mockResolvedValueOnce(answer({ message: 'Private answer' }));
    ask('Private question');
    await within(log()).findByText('Private answer');
    act(() => clearAllSensitive());
    expect(screen.queryByText('Private answer')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('keyboard', () => {
  it('moves focus into the panel, closes on Escape and returns focus to the opener', async () => {
    const panel = await openWidget();
    expect(screen.getByRole('textbox', { name: copy.inputLabel })).toHaveFocus();
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: copy.openLabel })).toHaveFocus();
  });
  it('keeps the conversation when the panel is closed and opened again', async () => {
    await openWidget();
    fireEvent.click(screen.getByRole('button', { name: copy.closeLabel }));
    fireEvent.click(screen.getByRole('button', { name: copy.openLabel }));
    expect(within(log()).getByText('Hello from the service')).toBeVisible();
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });
});

describe('optional answer fields', () => {
  it('lists the sources under the answer', async () => {
    await openWidget();
    mocks.post.mockResolvedValueOnce(answer({ sources: [{ id: 'kb-1', title: 'Booking a visit' }, { id: 'kb-2', title: 'Your account' }] }));
    ask('How do I book?');
    const list = await screen.findByRole('list', { name: copy.sourcesTitle });
    expect(within(list).getAllByRole('listitem').map(item => item.textContent)).toEqual(['Booking a visit', 'Your account']);
  });
  it.each([undefined, null, [], 'text', [{ id: 'kb-1' }], [{ title: 5 }]])('still shows the answer when sources are %j', async sources => {
    await openWidget();
    mocks.post.mockResolvedValueOnce(answer({ sources }));
    ask('How do I book?');
    expect(await within(log()).findByText('Open Appointments to book.')).toBeVisible();
    expect(screen.queryByRole('list', { name: copy.sourcesTitle })).toBeNull();
  });
  it('shows an emergency answer as an alert with its own text', async () => {
    await openWidget();
    mocks.post.mockResolvedValueOnce(answer({ intent: 'emergency', message: 'Call your local emergency number now.', remaining: undefined, cached: undefined }));
    ask('I have chest pain');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(copy.emergencyTitle);
    expect(alert).toHaveTextContent('Call your local emergency number now.');
  });
  it('treats an answer without text as a failure', async () => {
    await openWidget();
    mocks.post.mockResolvedValueOnce({ sessionId: 'session-1', message: '' });
    ask('Hello');
    expect(await screen.findByRole('alert')).toHaveTextContent(copy.unavailable);
  });
});
