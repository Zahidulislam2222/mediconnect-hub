// T7-22, T7-23, T8-56: the Messages page sends what the chat API validates, never shows an unconfirmed message as sent,
// never moves a message into another conversation, loses no text, and never shows the encrypted FHIR copy.
import type * as ApiModule from '@/lib/api';
import type * as SecureStorageModule from '@/lib/secure-storage';
import type * as ReactRouterDomModule from 'react-router-dom';
import { Profiler } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Messages from '@/pages/Messages';
import { HttpResponseError, MutationOutcomeUnknownError } from '@/lib/api';
import { messagesContent as copy, withContactName } from '@/lib/messages-content';
import { CHAT_MESSAGE_MAX_LENGTH } from '@/lib/chat-contract';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), toast: vi.fn(), navigate: vi.fn(), socket: vi.fn(), signOut: vi.fn() }));
vi.mock('aws-amplify/auth', () => ({ getCurrentUser: async () => ({ userId: 'patient-1' }) }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, post: mocks.post } }));
vi.mock('@/lib/socket-ticket', () => ({ authorizedSocket: mocks.socket }));
vi.mock('@/lib/secure-storage', async importOriginal => ({ ...await importOriginal<typeof SecureStorageModule>(),
  getUser: () => ({ role: 'patient', name: 'Test Patient' }), clearAllSensitive: vi.fn() }));
vi.mock('@/hooks/use-sign-out', () => ({ useSignOut: () => mocks.signOut }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/components/layout/DashboardLayout', () => ({
  DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('react-router-dom', async importOriginal => ({
  ...await importOriginal<typeof ReactRouterDomModule>(), useNavigate: () => mocks.navigate,
}));

const bookings = { existingBookings: [
  { appointmentId: 'apt-a', doctorId: 'doctor-a', doctorName: 'Doctor Alpha' },
  { appointmentId: 'apt-b', doctorId: 'doctor-b', doctorName: 'Doctor Beta' },
] };
const alphaHistory = [{ senderId: 'doctor-a', text: 'Alpha history', timestamp: '2026-12-05T09:00:00Z' }];

function deferred<T>() {
  let resolve!: (value: T) => void; let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const box = (name: string) => screen.findByRole<HTMLInputElement>('textbox', { name: withContactName(copy.inputLabel, name) });
const answers = (history: (recipient: string) => unknown) => mocks.get.mockImplementation(async (path: string) => {
  if (path.startsWith('/appointments')) return bookings;
  if (path.startsWith('/chat/history')) return history(path.split('recipientId=')[1]);
  throw new Error('TEST_NO_PROFILE');
});
async function openAlpha(history: unknown = []) {
  answers(() => history);
  render(<MemoryRouter initialEntries={['/messages?appointmentId=apt-a']}><Messages /></MemoryRouter>);
  const input = await box('Doctor Alpha');
  await waitFor(() => expect(screen.queryByText(copy.historyLoading)).toBeNull());
  return input;
}
function send(input: HTMLInputElement, text: string) {
  fireEvent.change(input, { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: copy.sendLabel }));
}
const log = () => screen.getByRole('log');
const refused = () => new HttpResponseError('refused', 403);
const uuid = /^[0-9a-f-]{36}$/;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  mocks.socket.mockRejectedValue(new Error('TEST_NO_SOCKET'));
});
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('sending', () => {
  it.each(['Sent', 'Already sent'])('posts exactly the validated payload and shows the message once when the answer is "%s"', async status => {
    mocks.post.mockResolvedValue({ status });
    send(await openAlpha(), '  Hello doctor  ');
    await waitFor(() => expect(screen.queryByText(copy.sending)).toBeNull());
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.post).toHaveBeenCalledWith('/chat/ws-event', { type: 'message', recipientId: 'doctor-a', content: 'Hello doctor', messageId: expect.stringMatching(uuid) });
    expect(within(log()).getAllByText('Hello doctor')).toHaveLength(1);
    expect(within(log()).getByText(copy.sent)).toBeInTheDocument();
  });
  it('keeps a refused message in the conversation as not sent, and sends the same id and text again', async () => {
    mocks.post.mockRejectedValueOnce(refused());
    send(await openAlpha(), 'Please call me');
    expect(await within(log()).findByText(copy.notSent)).toBeVisible();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: copy.sendFailedTitle, description: withContactName(copy.sendFailedDescription, 'Doctor Alpha') }));
    mocks.post.mockResolvedValueOnce({ status: 'Sent' });
    fireEvent.click(screen.getByRole('button', { name: copy.sendAgain }));
    await waitFor(() => expect(screen.queryByText(copy.notSent)).toBeNull());
    expect(mocks.post.mock.calls[1]).toEqual(mocks.post.mock.calls[0]);
    expect(within(log()).getAllByText('Please call me')).toHaveLength(1);
  });
  it('does not call a send without an answer "not sent", and a resend repeats the id', async () => {
    mocks.post.mockRejectedValueOnce(new MutationOutcomeUnknownError());
    send(await openAlpha(), 'Maybe sent');
    expect(await within(log()).findByText(copy.notConfirmed)).toBeVisible();
    expect(screen.queryByText(copy.notSent)).toBeNull();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: copy.sendUnconfirmedTitle }));
    mocks.post.mockResolvedValueOnce({ status: 'Already sent' });
    fireEvent.click(screen.getByRole('button', { name: copy.sendAgain }));
    await waitFor(() => expect(screen.queryByText(copy.notConfirmed)).toBeNull());
    expect(mocks.post.mock.calls[1]).toEqual(mocks.post.mock.calls[0]);
  });
  it('shows an unconfirmed message once when the reloaded history has it', async () => {
    let stored: unknown[] = [];
    mocks.post.mockImplementationOnce(async (_path: string, payload: { messageId: string; content: string }) => {
      stored = [{ messageId: payload.messageId, senderId: 'patient-1', text: payload.content, timestamp: '2026-12-22T10:00:00Z' }];
      throw new MutationOutcomeUnknownError();
    });
    const input = await openAlpha();
    answers(() => stored);
    send(input, 'Saved after all');
    await waitFor(() => expect(within(log()).getByText(copy.sent)).toBeInTheDocument());
    expect(screen.queryByText(copy.notConfirmed)).toBeNull();
    expect(within(log()).getAllByText('Saved after all')).toHaveLength(1);
  });
  it('keeps a sent message on screen when a history answer from before the send arrives late', async () => {
    mocks.post.mockResolvedValue({ status: 'Sent' });
    const early = deferred<unknown[]>();
    answers(() => early.promise);
    render(<MemoryRouter initialEntries={['/messages?appointmentId=apt-a']}><Messages /></MemoryRouter>);
    send(await box('Doctor Alpha'), 'Sent during the read');
    await waitFor(() => expect(within(log()).getByText(copy.sent)).toBeInTheDocument());
    await act(async () => early.resolve(alphaHistory));
    expect(within(log()).getByText('Alpha history')).toBeVisible();
    expect(within(log()).getAllByText('Sent during the read')).toHaveLength(1);
  });
  it('uses a new id for every new message, also for the same text', async () => {
    mocks.post.mockResolvedValue({ status: 'Sent' });
    const input = await openAlpha();
    send(input, 'Hello'); send(input, 'Hello');
    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(2));
    expect(mocks.post.mock.calls[0][1].messageId).not.toBe(mocks.post.mock.calls[1][1].messageId);
  });
  it('sends once more with a new id when the service says the id belongs to another message', async () => {
    mocks.post.mockRejectedValueOnce(new HttpResponseError('used', 409, 'used', 'MESSAGE_ID_REUSED')).mockResolvedValueOnce({ status: 'Sent' });
    send(await openAlpha(), 'Hello');
    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(2));
    const [first, second] = mocks.post.mock.calls.map(call => call[1]);
    expect(second).toEqual({ ...first, messageId: expect.stringMatching(uuid) });
    expect(second.messageId).not.toBe(first.messageId);
    await waitFor(() => expect(within(log()).getByText(copy.sent)).toBeInTheDocument());
    expect(mocks.toast).not.toHaveBeenCalled();
  });
  it('shows why a suspended account cannot send', async () => {
    mocks.post.mockRejectedValue(new HttpResponseError('ACCOUNT_SUSPENDED', 403, 'ACCOUNT_SUSPENDED', undefined, 'Service text: suspended.'));
    send(await openAlpha(), 'Hello');
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: 'Service text: suspended.' })));
    expect(within(log()).getByText(copy.notSent)).toBeVisible();
  });
  it('does not loop when the service keeps refusing the id', async () => {
    mocks.post.mockRejectedValue(new HttpResponseError('used', 409, 'used', 'MESSAGE_ID_REUSED'));
    send(await openAlpha(), 'Hello');
    expect(await within(log()).findByText(copy.notSent)).toBeVisible();
    expect(mocks.post).toHaveBeenCalledTimes(2);
  });
  it('loses neither text when two sends in flight fail in either order, and leaves the draft alone', async () => {
    const first = deferred<unknown>(); const second = deferred<unknown>();
    mocks.post.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const input = await openAlpha();
    send(input, 'First message'); send(input, 'Second message');
    fireEvent.change(input, { target: { value: 'Third, being typed' } });
    await act(async () => { second.reject(refused()); });
    await act(async () => { first.reject(refused()); });
    expect(within(log()).getAllByText(copy.notSent)).toHaveLength(2);
    expect(within(log()).getByText('First message')).toBeVisible();
    expect(within(log()).getByText('Second message')).toBeVisible();
    expect(input.value).toBe('Third, being typed');
  });
  it('removes a message that was not sent when the user asks', async () => {
    mocks.post.mockRejectedValue(refused());
    send(await openAlpha(), 'Never mind');
    fireEvent.click(await screen.findByRole('button', { name: copy.discard }));
    expect(screen.queryByText('Never mind')).toBeNull();
  });
  it('keeps a failed message with its own recipient when another conversation was opened', async () => {
    const pending = deferred<unknown>();
    mocks.post.mockReturnValueOnce(pending.promise);
    send(await openAlpha(), 'For Doctor Alpha only');
    fireEvent.click(screen.getByRole('button', { name: /Doctor Beta/ }));
    const beta = await box('Doctor Beta');
    await act(async () => { pending.reject(refused()); });
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: withContactName(copy.sendFailedDescription, 'Doctor Alpha') }));
    expect(beta.value).toBe('');
    expect(screen.queryByText('For Doctor Alpha only')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Doctor Alpha/ }));
    expect(await within(log()).findByText('For Doctor Alpha only')).toBeVisible();
  });
  it('does not offer to send blank text or text over the API limit', async () => {
    const input = await openAlpha();
    expect(input.maxLength).toBe(CHAT_MESSAGE_MAX_LENGTH);
    for (const value of ['   ', 'x'.repeat(CHAT_MESSAGE_MAX_LENGTH + 1)]) {
      fireEvent.change(input, { target: { value } });
      expect(screen.getByRole('button', { name: copy.sendLabel })).toBeDisabled();
    }
    expect(mocks.post).not.toHaveBeenCalled();
  });
});

describe('switching conversations', () => {
  it('clears the draft, history and name at once when another conversation opens', async () => {
    const beta = deferred<unknown[]>();
    answers(recipient => recipient === 'doctor-a' ? alphaHistory : beta.promise);
    // The page is read at every commit, so one render with the old name would be seen.
    let headings: (string | null)[] = [];
    render(<Profiler id="page" onRender={() => headings.push(document.querySelector('h2')?.textContent ?? null)}>
      <MemoryRouter initialEntries={['/messages?appointmentId=apt-a']}><Messages /></MemoryRouter></Profiler>);
    const input = await box('Doctor Alpha');
    await screen.findByText('Alpha history');
    fireEvent.change(input, { target: { value: 'Draft for Alpha' } });
    headings = [];
    fireEvent.click(screen.getByRole('button', { name: /Doctor Beta/ }));
    expect((await box('Doctor Beta')).value).toBe('');
    expect(new Set(headings)).toEqual(new Set(['Doctor Beta']));
    expect(screen.queryByText('Alpha history')).toBeNull();
    await act(async () => beta.resolve([]));
    expect(await screen.findByText(withContactName(copy.emptyConversation, 'Doctor Beta'))).toBeVisible();
  });
  it('shows no old draft or history when a conversation is reopened from the list', async () => {
    const again = deferred<unknown[]>(); let reads = 0;
    answers(() => reads++ === 0 ? alphaHistory : again.promise);
    render(<MemoryRouter initialEntries={['/messages?appointmentId=apt-a']}><Messages /></MemoryRouter>);
    const input = await box('Doctor Alpha');
    await screen.findByText('Alpha history');
    fireEvent.change(input, { target: { value: 'Unsent draft' } });
    fireEvent.click(screen.getByRole('button', { name: copy.backToContacts }));
    expect(screen.queryByRole('log')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Doctor Alpha/ }));
    expect((await box('Doctor Alpha')).value).toBe('');
    // The second history answer is still pending: anything shown now would be left over from before.
    expect(screen.queryByText('Alpha history')).toBeNull();
  });
  it('ignores a slower history answer of the previous conversation', async () => {
    const alpha = deferred<unknown[]>();
    answers(recipient => recipient === 'doctor-a' ? alpha.promise : []);
    render(<MemoryRouter initialEntries={['/messages?appointmentId=apt-a']}><Messages /></MemoryRouter>);
    await box('Doctor Alpha');
    fireEvent.click(screen.getByRole('button', { name: /Doctor Beta/ }));
    await box('Doctor Beta');
    await act(async () => alpha.resolve(alphaHistory));
    expect(screen.queryByText('Alpha history')).toBeNull();
  });
});

describe('contacts', () => {
  it('filters the list by the labelled search', async () => {
    await openAlpha();
    fireEvent.change(screen.getByRole('searchbox', { name: copy.searchLabel }), { target: { value: ' beta ' } });
    expect(screen.getByRole('button', { name: /Doctor Beta/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: /Doctor Alpha/ })).toBeNull();
    fireEvent.change(screen.getByRole('searchbox', { name: copy.searchLabel }), { target: { value: 'nobody' } });
    expect(screen.getByText(copy.noSearchResults)).toBeVisible();
  });
  it('says the contacts could not be loaded instead of "no contacts", and retries', async () => {
    mocks.get.mockRejectedValue(new Error('TEST_DOWN'));
    render(<MemoryRouter><Messages /></MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent(copy.contactsFailed);
    expect(screen.queryByText(copy.noContacts)).toBeNull();
    answers(() => []);
    fireEvent.click(screen.getByRole('button', { name: copy.retry }));
    expect(await screen.findByRole('button', { name: /Doctor Alpha/ })).toBeVisible();
  });
  it('has a name on every button', async () => {
    await openAlpha();
    for (const button of screen.getAllByRole('button')) expect(button).toHaveAccessibleName();
  });
});

interface TestSocket { onopen?: () => void; onclose?: () => void; onmessage?: (event: { data: string }) => void; readyState: number; close(): void }
function fakeSocket() {
  const all: TestSocket[] = [];
  vi.stubGlobal('WebSocket', class { static OPEN = 1; readyState = 0; constructor() { all.push(this as unknown as TestSocket); } close() { this.readyState = 3; } });
  return { all };
}

describe('history and live updates', () => {
  it('shows the decrypted text and an honest label for a withheld one, never the encrypted copy', async () => {
    await openAlpha([
      { senderId: 'doctor-a', text: 'Your results are ready', timestamp: '2026-12-05T10:00:00Z', resource: { payload: [{ contentString: 'phi:aes1:test-key:TESTCIPHERTEXT' }] } },
      { senderId: 'doctor-a', text: 'phi:aes1:test-key:UNDECRYPTED', timestamp: '2026-12-05T10:01:00Z' },
      { senderId: 'doctor-a', text: null, textUnavailable: true, resource: { payload: [] }, timestamp: '2026-12-05T10:02:00Z' },
    ]);
    expect(within(log()).getByText('Your results are ready')).toBeVisible();
    expect(within(log()).getAllByText(copy.unreadableMessage)).toHaveLength(2);
    expect(within(log()).queryByText(/phi:/)).toBeNull();
  });
  it('says the history could not be loaded instead of showing an empty conversation', async () => {
    await openAlpha({ error: 'not a list' });
    expect(screen.getByRole('alert')).toHaveTextContent(copy.historyFailed);
    expect(screen.queryByText(withContactName(copy.emptyConversation, 'Doctor Alpha'))).toBeNull();
  });
  it('claims live updates only while they are certain, and offers a manual check when they are not', async () => {
    const socket = fakeSocket(); mocks.socket.mockResolvedValue({ url: 'wss://socket.example.invalid', push: false });
    await openAlpha();
    // D-31: the service has no push address, so nothing is promised and no connection is opened.
    expect(await screen.findByText(copy.connectionOpen)).toBeVisible(); expect(socket.all).toHaveLength(0);
    const reads = () => mocks.get.mock.calls.filter(([path]) => path.startsWith('/chat/history')).length;
    const before = reads();
    fireEvent.click(screen.getByRole('button', { name: copy.refresh }));
    await waitFor(() => expect(reads()).toBe(before + 1));
    cleanup(); mocks.socket.mockResolvedValue({ url: 'wss://socket.example.invalid', push: true });
    await openAlpha(alphaHistory); await waitFor(() => expect(socket.all).toHaveLength(1));
    expect(screen.queryByText(copy.connectionLive)).toBeNull();
    answers(() => ({ messages: [], checkedAt: '2026-12-24T10:00:00Z' })); await act(async () => socket.all[0].onopen?.());
    expect(screen.getByText(copy.connectionLive)).toBeVisible();
    act(() => { socket.all[0].onmessage?.({ data: JSON.stringify({ type: 'message', senderId: 'doctor-b', text: 'Other conversation', timestamp: '2026-12-23T09:00:00Z' }) }); });
    expect(screen.queryByText('Other conversation')).toBeNull();
    act(() => { socket.all[0].onclose?.(); });
    expect(screen.queryByText(copy.connectionLive)).toBeNull(); expect(screen.getByText(copy.connectionOffline)).toBeVisible();
    expect(screen.getByRole('button', { name: copy.refresh })).toBeEnabled();
  });
  it('shows an announced message at once, keeps it when an older history answer arrives later, and shows it only once', async () => {
    const socket = fakeSocket(); mocks.socket.mockResolvedValue({ url: 'wss://socket.example.invalid', push: true });
    await openAlpha(alphaHistory); await waitFor(() => expect(socket.all).toHaveLength(1));
    const late = deferred<unknown>(); answers(() => late.promise);
    act(() => socket.all[0].onopen?.());
    expect(screen.queryByText(copy.historyLoading)).toBeNull(); // a look the user did not ask for
    const pushed = { type: 'message', messageId: 'm-1', senderId: 'doctor-a', text: 'Just written', timestamp: '2026-12-24T10:00:00Z' };
    act(() => { socket.all[0].onmessage?.({ data: JSON.stringify(pushed) }); socket.all[0].onmessage?.({ data: JSON.stringify(pushed) }); });
    expect(within(log()).getAllByText('Just written')).toHaveLength(1);
    await act(async () => late.resolve({ messages: [], checkedAt: '2026-12-24T09:59:00Z' }));
    expect(within(log()).getAllByText('Just written')).toHaveLength(1);
    expect(within(log()).getByText('Alpha history')).toBeVisible();
  });
  it('reads only what was missed when the connection opens; until that worked it does not say "live"', async () => {
    const socket = fakeSocket(); mocks.socket.mockResolvedValue({ url: 'wss://socket.example.invalid', push: true });
    await openAlpha(alphaHistory); await waitFor(() => expect(socket.all).toHaveLength(1));
    answers(() => { throw new Error('TEST_DOWN'); });
    await act(async () => socket.all[0].onopen?.());
    expect(within(log()).getByText('Alpha history')).toBeVisible(); expect(screen.queryByText(copy.historyFailed)).toBeNull();
    expect(screen.getByText(copy.connectionOpen)).toBeVisible(); expect(screen.getByRole('button', { name: copy.refresh })).toBeEnabled();
    const missed = { messageId: 'm-9', senderId: 'doctor-a', text: 'Missed line', timestamp: '2026-12-24T10:00:00Z' };
    answers(() => ({ messages: [missed], checkedAt: '2026-12-24T10:00:05Z' }));
    await act(async () => socket.all[0].onopen?.());
    expect(await within(log()).findByText('Missed line')).toBeVisible(); expect(screen.getByText(copy.connectionLive)).toBeVisible();
    // From then on the service is asked from its own time on, and an answer without news leaves the list as it is.
    const scroll = vi.fn(); Element.prototype.scrollIntoView = scroll; await act(async () => socket.all[0].onopen?.());
    expect(mocks.get.mock.calls.at(-1)![0]).toBe(`/chat/history?recipientId=doctor-a&since=${encodeURIComponent('2026-12-24T10:00:05Z')}`);
    expect(within(log()).getAllByText('Missed line')).toHaveLength(1); expect(scroll).not.toHaveBeenCalled();
  });
  it('keeps an announced message in its place when a complete read asked for later does not have it yet', async () => {
    const socket = fakeSocket(); mocks.socket.mockResolvedValue({ url: 'wss://socket.example.invalid', push: true });
    await openAlpha(alphaHistory); await waitFor(() => expect(socket.all).toHaveLength(1));
    act(() => { socket.all[0].onmessage?.({ data: JSON.stringify({ type: 'message', messageId: 'm-1', senderId: 'doctor-a', text: 'Just announced', timestamp: '2026-12-24T10:00:00Z' }) }); });
    act(() => { socket.all[0].onclose?.(); });
    answers(() => [...alphaHistory, { messageId: 'm-2', senderId: 'doctor-a', text: 'Written after it', timestamp: '2026-12-24T10:00:01Z' }]);
    fireEvent.click(screen.getByRole('button', { name: copy.refresh }));
    const after = await within(log()).findByText('Written after it'), announced = within(log()).getByText('Just announced');
    expect(announced.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // An answer that starts after it leaves a gap before it, so it goes with the others of that time.
    answers(() => [{ messageId: 'm-3', senderId: 'doctor-a', text: 'Much later', timestamp: '2026-12-24T12:00:00Z' }]);
    fireEvent.click(screen.getByRole('button', { name: copy.refresh }));
    expect(await within(log()).findByText('Much later')).toBeVisible(); expect(within(log()).queryByText('Just announced')).toBeNull();
  });
  it('shows messages by their time, also when they are announced in another order', async () => {
    const socket = fakeSocket(); mocks.socket.mockResolvedValue({ url: 'wss://socket.example.invalid', push: true });
    await openAlpha(alphaHistory); await waitFor(() => expect(socket.all).toHaveLength(1));
    const announce = (messageId: string, text: string, timestamp: string) => act(() => { socket.all[0].onmessage?.({ data: JSON.stringify({ type: 'message', messageId, senderId: 'doctor-a', text, timestamp }) }); });
    announce('m-5', 'Second line', '2026-12-24T12:02:00Z'); announce('m-4', 'First line', '2026-12-24T12:01:00Z');
    expect(within(log()).getByText('First line').compareDocumentPosition(within(log()).getByText('Second line')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  // Second review, 2026-12-24: both ways ended with "live" on screen and a message missing.
  it('asks from the last complete history, not from a later message that was announced or sent', async () => {
    const socket = fakeSocket(); mocks.socket.mockResolvedValue({ url: 'wss://socket.example.invalid', push: true });
    await openAlpha(alphaHistory); await waitFor(() => expect(socket.all).toHaveLength(1));
    const asked = () => mocks.get.mock.calls.map(([path]) => String(path)).filter(path => path.includes('&since=')).map(path => decodeURIComponent(path.split('&since=')[1]));
    answers(() => { throw new Error('TEST_DOWN'); }); await act(async () => socket.all[0].onopen?.());
    act(() => { socket.all[0].onmessage?.({ data: JSON.stringify({ type: 'message', messageId: 'm-2', senderId: 'doctor-a', text: 'Announced later', timestamp: '2026-12-24T10:05:00Z' }) }); });
    const between = { messageId: 'm-1', senderId: 'doctor-a', text: 'Written before that', timestamp: '2026-12-24T10:00:00Z' };
    answers(() => ({ messages: [between], more: false, checkedAt: '2026-12-24T10:06:00Z' })); await act(async () => socket.all[0].onopen?.());
    const lastInHistory = alphaHistory[alphaHistory.length - 1].timestamp;
    expect(asked()).toEqual([lastInHistory, lastInHistory]);
    const written = within(log()).getByText('Written before that'), later = within(log()).getByText('Announced later');
    expect(written.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it('reads on while the service says that more follow, also past a page it knows, and is not live when a page does not move on', async () => {
    const socket = fakeSocket(); mocks.socket.mockResolvedValue({ url: 'wss://socket.example.invalid', push: true });
    await openAlpha(alphaHistory); await waitFor(() => expect(socket.all).toHaveLength(1));
    const last = { messageId: 'm-3', senderId: 'doctor-a', text: 'On the second page', timestamp: '2026-12-24T11:00:00Z' };
    const pages = [{ messages: alphaHistory, more: true, checkedAt: '2026-12-24T10:59:00Z' }, { messages: [last], more: false, checkedAt: '2026-12-24T11:00:05Z' }];
    answers(() => pages.shift()); await act(async () => socket.all[0].onopen?.());
    expect(within(log()).getByText('On the second page')).toBeVisible(); expect(within(log()).getAllByText('Alpha history')).toHaveLength(1);
    expect(screen.getByText(copy.connectionLive)).toBeVisible();
    const before = mocks.get.mock.calls.length;
    answers(() => ({ messages: [last], more: true, checkedAt: '2026-12-24T11:00:05Z' })); await act(async () => socket.all[0].onopen?.());
    expect(mocks.get.mock.calls.length).toBe(before + 1); expect(screen.getByText(copy.connectionOpen)).toBeVisible();
  });
});
