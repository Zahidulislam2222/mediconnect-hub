// The chat beside a call: stored by the messages service, looked for again at an interval, and never lost silently.
import type * as ApiModule from '@/lib/api';
import type { PushedMessage } from '@/hooks/use-chat-connection';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CallChat } from '@/components/consultation/CallChat';
import settings from '@/config/call-chat.json';
import copy from '@/content/call-chat.json';
import { HttpResponseError, MutationOutcomeUnknownError } from '@/lib/api';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, post: mocks.post } }));
/** The live connection of the page: what the service announces, as the page hears it. */
const live = vi.hoisted(() => ({ handlers: undefined as undefined | { onMessage: (message: PushedMessage) => void; onOpen: () => Promise<boolean> } }));
vi.mock('@/hooks/use-chat-connection', () => ({ useChatConnection: (_user: string, handlers: typeof live.handlers) => { live.handlers = handlers; return 'live'; } }));
let history: () => unknown;
const visits = [{ appointmentId: 'other', patientId: 'pat-9', doctorId: 'doc-9' }, { appointmentId: 'apt-1', patientId: 'pat-1', doctorId: 'doc-1' }];
beforeEach(() => {
  vi.useFakeTimers(); history = () => [];
  mocks.get.mockImplementation(async (path: string) => path.startsWith('/appointments') ? { existingBookings: visits } : history());
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const later = (seconds = settings.refreshSeconds) => act(async () => { await vi.advanceTimersByTimeAsync(seconds * 1000); });
const open = async (isDoctor = false) => { render(<CallChat appointmentId="apt-1" userId={isDoctor ? 'doc-1' : 'pat-1'} isDoctor={isDoctor} />); await settle(); };
const write = async (text: string) => {
  fireEvent.change(screen.getByLabelText(copy.inputLabel), { target: { value: text } });
  fireEvent.submit(screen.getByLabelText(copy.inputLabel).closest('form')!); await settle();
};

it.each([[false, 'patientId=pat-1', 'doc-1'], [true, 'doctorId=doc-1', 'pat-1']] as const)('sends to the other person of this visit (doctor: %s)', async (isDoctor, own, other) => {
  mocks.post.mockResolvedValue({ timestamp: '2026-12-24T02:30:00Z' });
  await open(isDoctor); await write('  hello  ');
  expect(mocks.get).toHaveBeenCalledWith(`/appointments?${own}`);
  expect(mocks.post).toHaveBeenCalledWith('/chat/ws-event', { type: 'message', recipientId: other, content: 'hello', messageId: expect.any(String) });
  expect(screen.getByText('hello')).toBeInTheDocument(); expect(screen.getByLabelText(copy.inputLabel)).toHaveValue('');
});
it('shows a line of the other person after the next look, without a live connection', async () => {
  await open(); expect(screen.getByText(copy.empty)).toBeInTheDocument();
  history = () => [{ messageId: 'm1', senderId: 'doc-1', text: 'take a seat', timestamp: '2026-12-24T02:30:00Z' }];
  await later(); expect(screen.getByText('take a seat')).toBeInTheDocument();
});
it.each([['a refusal', new HttpResponseError('no', 403, 'no'), copy.notSent], ['no clear answer', new MutationOutcomeUnknownError(), copy.unconfirmed]])('keeps the line after %s and sends it again under the same id', async (_name, error, notice) => {
  mocks.post.mockRejectedValueOnce(error); await open(); await write('important');
  expect(screen.getByRole('alert')).toHaveTextContent(notice); expect(screen.getByText('important')).toBeInTheDocument();
  mocks.post.mockResolvedValueOnce({});
  fireEvent.click(screen.getByRole('button', { name: copy.tryAgain })); await settle();
  expect(screen.queryByRole('alert')).toBeNull(); expect(screen.getAllByText('important')).toHaveLength(1);
  expect(mocks.post.mock.calls[1][1].messageId).toBe(mocks.post.mock.calls[0][1].messageId);
});
const announce = (senderId = 'doc-1') => act(async () => { live.handlers!.onMessage({ type: 'message', senderId, timestamp: '2026-12-24T02:30:00Z' }); await vi.advanceTimersByTimeAsync(0); });
const looks = () => mocks.get.mock.calls.filter(([path]) => path.startsWith('/chat/history')).length;
it('shows a line as soon as it is announced, without waiting for the next look, and asks nothing when somebody else wrote', async () => {
  await open(); const before = looks();
  history = () => [{ messageId: 'm1', senderId: 'doc-1', text: 'right now', timestamp: '2026-12-24T02:30:00Z' }];
  await announce('doc-9'); expect(looks()).toBe(before);
  await announce(); expect(screen.getByText('right now')).toBeInTheDocument(); expect(looks()).toBe(before + 1);
  await later(settings.refreshSeconds - 1); expect(looks()).toBe(before + 1);
  await later(1); expect(looks()).toBe(before + 2);
});
it('looks once more when a line is announced while an older answer is on its way, and after the connection came back', async () => {
  await open(); let answer!: (value: unknown) => void;
  history = () => new Promise(resolve => { answer = resolve; }); await announce(); await announce(); await announce(); const during = looks();
  history = () => [{ messageId: 'm1', senderId: 'doc-1', text: 'just missed', timestamp: '2026-12-24T02:30:00Z' }];
  await act(async () => { answer([]); await vi.advanceTimersByTimeAsync(0); });
  expect(looks()).toBe(during + 1); expect(screen.getByText('just missed')).toBeInTheDocument();
  await act(async () => { void live.handlers!.onOpen(); await vi.advanceTimersByTimeAsync(0); }); expect(looks()).toBe(during + 2);
});
it('does not let announcements undo a pause the service asked for, nor ask again after a refusal', async () => {
  await open(); history = () => { throw new HttpResponseError('slow down', 429); }; await later(); const before = looks();
  await announce(); await later(settings.tooManyRequestsSeconds - 1); expect(looks()).toBe(before);
  history = () => { throw new HttpResponseError('no', 403); }; await later(1); expect(looks()).toBe(before + 1);
  await announce(); await later(300); expect(looks()).toBe(before + 1);
});
it('drops the doubt when the history has the line', async () => {
  mocks.post.mockRejectedValueOnce(new MutationOutcomeUnknownError()); await open(); await write('arrived');
  history = () => [{ messageId: mocks.post.mock.calls[0][1].messageId, senderId: 'pat-1', text: 'arrived', timestamp: '2026-12-24T02:30:00Z' }];
  await later(); expect(screen.queryByRole('alert')).toBeNull(); expect(screen.getAllByText('arrived')).toHaveLength(1);
});
it('says when the visit cannot be read, and opens at a later look', async () => {
  mocks.get.mockRejectedValueOnce(new Error('TEST_DOWN')); await open();
  expect(screen.getByRole('status')).toHaveTextContent(copy.unavailable); expect(screen.getByRole('button', { name: copy.send })).toBeDisabled();
  await later(); expect(screen.queryByRole('status')).toBeNull();
});
it('keeps the lines when a later look fails, and stops looking after the call', async () => {
  history = () => [{ messageId: 'm1', senderId: 'doc-1', text: 'still here', timestamp: '2026-12-24T02:30:00Z' }]; await open();
  history = () => { throw new Error('TEST_DOWN'); }; await later();
  expect(screen.getByText('still here')).toBeInTheDocument(); expect(screen.getByRole('status')).toHaveTextContent(copy.refreshFailed);
  cleanup(); const asked = mocks.get.mock.calls.length; await vi.advanceTimersByTimeAsync(settings.refreshSeconds * 3000);
  expect(mocks.get.mock.calls.length).toBe(asked);
});
const from = (messageId: string, senderId: string, text: string, second: number) => ({ messageId, senderId, text, timestamp: `2026-12-24T02:30:${String(second).padStart(2, '0')}Z` });
const asked = () => mocks.get.mock.calls.map(([path]) => String(path)).filter(path => path.startsWith('/chat/history'));
it('asks for the whole list once and then only for what is new, by the time of the service', async () => {
  history = () => [from('m1', 'doc-1', 'first', 1)]; await open();
  history = () => ({ messages: [from('m2', 'doc-1', 'second', 5)], checkedAt: '2026-12-24T02:31:00Z' }); await later();
  history = () => ({ messages: [], checkedAt: '2026-12-24T02:32:00Z' }); await later();
  expect(asked()).toEqual(['/chat/history?recipientId=doc-1', `/chat/history?recipientId=doc-1&since=${encodeURIComponent('2026-12-24T02:30:01Z')}`, `/chat/history?recipientId=doc-1&since=${encodeURIComponent('2026-12-24T02:31:00Z')}`]);
  expect(screen.getByText('first')).toBeInTheDocument(); expect(screen.getByText('second')).toBeInTheDocument();
});
it('keeps a line sent while an older answer was still on its way', async () => {
  await open(); let answer = (_: unknown) => {}; history = () => new Promise(resolve => { answer = resolve; }); await later();
  mocks.post.mockResolvedValue({ timestamp: '2026-12-24T02:30:09Z' }); await write('take 2 tablets');
  await act(async () => { answer([]); });
  expect(screen.getByText('take 2 tablets')).toBeInTheDocument();
});
it('reports lines of the other person that came in later, not the old ones, the own ones or the same one twice', async () => {
  const onArrival = vi.fn(); history = () => [from('m1', 'doc-1', 'old', 1)];
  render(<CallChat appointmentId="apt-1" userId="pat-1" isDoctor={false} visible={false} onArrival={onArrival} />); await settle();
  expect(onArrival).not.toHaveBeenCalled();
  history = () => [from('m1', 'doc-1', 'old', 1), from('m2', 'pat-1', 'own', 2), from('m3', 'doc-1', 'new', 3)]; await later(); await later();
  expect(onArrival.mock.calls).toEqual([[1]]);
});
it('asks less often after the service said that there were too many requests', async () => {
  await open(); history = () => { throw new HttpResponseError('429', 429); }; await later(); const before = asked().length;
  await later(); expect(asked()).toHaveLength(before);
  await later(settings.tooManyRequestsSeconds); expect(asked().length).toBeGreaterThan(before);
});
it('names the writer of each line for a screen reader', async () => {
  history = () => [from('m1', 'doc-1', 'hello', 1), from('m2', 'pat-1', 'hi', 2)]; await open();
  expect(screen.getByRole('log').textContent).toMatch(new RegExp(`${copy.other}: hello.*${copy.you}: hi`));
});
it('shows a line once when it was found while its own sending had no answer yet', async () => {
  await open(); let fail = (_: unknown) => {}; mocks.post.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; })); await write('slow line');
  history = () => [from(mocks.post.mock.calls[0][1].messageId, 'pat-1', 'slow line', 5)]; await later();
  await act(async () => { fail(new MutationOutcomeUnknownError()); });
  expect(screen.getAllByText('slow line')).toHaveLength(1); expect(screen.queryByRole('alert')).toBeNull();
});
it('stops asking after a refusal', async () => {
  history = () => { throw new HttpResponseError('no', 403, 'no'); }; await open();
  expect(screen.getByRole('status')).toHaveTextContent(copy.unavailable); const before = asked().length; await later(600);
  expect(asked()).toHaveLength(before);
});
it('leaves somebody who reads older lines where they are, and follows again after they write', async () => {
  history = () => [from('m1', 'doc-1', 'old', 1)]; await open(); const box = screen.getByRole('log');
  Object.defineProperties(box, { scrollHeight: { value: 1000 }, clientHeight: { value: 200 } });
  box.scrollTop = 300; fireEvent.scroll(box);
  history = () => [from('m2', 'doc-1', 'new', 9)]; await later(); expect(box.scrollTop).toBe(300);
  mocks.post.mockResolvedValue({ timestamp: '2026-12-24T02:30:20Z' }); await write('mine'); expect(box.scrollTop).toBe(1000);
});
