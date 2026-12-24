// The connection for new messages: opened again after the gateway closed it, each time with a new ticket, never without end.
import type * as ApiModule from '@/lib/api';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useChatConnection } from '@/hooks/use-chat-connection';
import settings from '@/config/chat-connection.json';
import { HttpResponseError } from '@/lib/api';

const mocks = vi.hoisted(() => ({ socket: vi.fn() }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: {} }));
vi.mock('@/lib/socket-ticket', () => ({ authorizedSocket: mocks.socket }));
interface TestSocket { url: string; readyState: number; onopen?: () => void; onclose?: () => void; onmessage?: (event: { data: string }) => void }
let sockets: TestSocket[];
const onOpen = vi.fn<() => Promise<boolean>>(), onMessage = vi.fn();
beforeEach(() => {
  vi.useFakeTimers(); vi.spyOn(Math, 'random').mockReturnValue(0); onOpen.mockResolvedValue(true); sockets = []; let ticket = 0;
  mocks.socket.mockImplementation(async () => ({ url: `wss://socket.example.invalid/?ticket=${++ticket}`, push: true }));
  vi.stubGlobal('WebSocket', class { static OPEN = 1; readyState = 0; constructor(public url: string) { sockets.push(this); } close() { this.readyState = 3; } });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetAllMocks(); });
const pass = (seconds: number) => act(async () => { await vi.advanceTimersByTimeAsync(seconds * 1000); });
const start = async (user: string | undefined = 'person-1') => { const view = renderHook(({ id }) => useChatConnection(id, { onOpen, onMessage }), { initialProps: { id: user as string | undefined } }); await pass(0); return view; };
const opens = (socket: TestSocket) => act(async () => { socket.readyState = 1; socket.onopen?.(); await vi.advanceTimersByTimeAsync(0); });
const closes = (socket: TestSocket) => act(() => { socket.readyState = 3; socket.onclose?.(); });

it('is live once what was missed has been read, and opens nothing where the service does not push', async () => {
  const { result } = await start(); expect(result.current).toBe('connecting');
  await opens(sockets[0]); expect(result.current).toBe('live'); expect(onOpen).toHaveBeenCalledTimes(1);
  cleanup(); mocks.socket.mockResolvedValue({ url: 'wss://socket.example.invalid/', push: false });
  const second = await start(); expect(second.result.current).toBe('open');
  await pass(600); expect(sockets).toHaveLength(1);
});
it('does not claim to be live while the missed messages could not be read, and tries that a few times', async () => {
  onOpen.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('TEST_DOWN'));
  const { result } = await start(); await opens(sockets[0]); expect(result.current).toBe('open');
  await pass(settings.retrySeconds[0]); expect(result.current).toBe('open');
  await pass(settings.retrySeconds[1]); expect(result.current).toBe('live'); expect(onOpen).toHaveBeenCalledTimes(3); cleanup();
  onOpen.mockClear(); onOpen.mockResolvedValue(false); const failing = await start(); await opens(sockets[1]);
  await pass(600); expect(onOpen).toHaveBeenCalledTimes(settings.retrySeconds.length + 1); expect(failing.result.current).toBe('open');
});
it('repairs the ordinary end after a quiet while with a new ticket, without telling anybody', async () => {
  const { result } = await start(); await opens(sockets[0]); await pass(settings.stableSeconds); closes(sockets[0]); expect(result.current).toBe('live');
  await pass(settings.retrySeconds[0]); expect(sockets.map(socket => socket.url)).toEqual(['wss://socket.example.invalid/?ticket=1', 'wss://socket.example.invalid/?ticket=2']);
  await opens(sockets[1]); expect(result.current).toBe('live'); expect(onOpen).toHaveBeenCalledTimes(2);
  await pass(settings.stableSeconds); mocks.socket.mockRejectedValueOnce(new Error('TEST_DOWN')); closes(sockets[1]); await pass(settings.retrySeconds[0]);
  expect(result.current).toBe('offline');
});
it('waits longer after every failure, also when a connection opens and drops at once', async () => {
  const { result } = await start();
  for (const [index, seconds] of [...settings.retrySeconds, settings.retrySeconds.at(-1)!].entries()) {
    if (index % 2) await opens(sockets[index]);
    closes(sockets[index]); expect(result.current).toBe('offline'); await pass(seconds - 0.1); expect(sockets).toHaveLength(index + 1);
    await pass(0.1); expect(sockets).toHaveLength(index + 2);
  }
  const last = sockets.at(-1)!; await opens(last); await pass(settings.stableSeconds); closes(last); const count = sockets.length;
  await pass(settings.retrySeconds[0]); expect(sockets).toHaveLength(count + 1);
});
it('forgets earlier failures when a connection that held is ended by a change of the network', async () => {
  await start(); for (const [index, seconds] of settings.retrySeconds.entries()) { closes(sockets[index]); await pass(seconds); }
  const held = sockets.at(-1)!; await opens(held); await pass(settings.stableSeconds);
  mocks.socket.mockRejectedValueOnce(new Error('TEST_DOWN')); act(() => { window.dispatchEvent(new Event('online')); });
  const count = sockets.length; await pass(settings.retrySeconds[0]); expect(sockets).toHaveLength(count);
  await pass(settings.retrySeconds[0]); expect(sockets).toHaveLength(count + 1);
});
it('spreads the attempts of many people', async () => {
  vi.mocked(Math.random).mockReturnValue(1); await start(); closes(sockets[0]);
  await pass(settings.retrySeconds[0]); expect(sockets).toHaveLength(1); await pass(settings.retrySeconds[0] * settings.retrySpread); expect(sockets).toHaveLength(2);
});
it('asks slowly after a refusal and when asked for fewer requests', async () => {
  for (const [status, seconds] of [[401, settings.refusedRetrySeconds], [403, settings.refusedRetrySeconds], [429, settings.retrySeconds.at(-1)!]]) {
    mocks.socket.mockClear(); mocks.socket.mockRejectedValueOnce(new HttpResponseError('no', status));
    const { result } = await start(); expect(result.current).toBe('offline');
    await pass(seconds - 1); expect(mocks.socket).toHaveBeenCalledTimes(1); await pass(1); expect(mocks.socket).toHaveBeenCalledTimes(2); cleanup();
  }
});
it('opens again when the network comes back, after sleep, and when it was quiet for longer than the gateway allows', async () => {
  const { result } = await start(); await opens(sockets[0]);
  act(() => { window.dispatchEvent(new Event('offline')); }); expect(result.current).toBe('offline'); expect(sockets[0].readyState).toBe(3);
  await pass(300); expect(sockets).toHaveLength(1);
  act(() => { window.dispatchEvent(new Event('online')); window.dispatchEvent(new Event('online')); }); await pass(settings.retrySeconds[0]); expect(sockets).toHaveLength(2);
  await opens(sockets[1]); expect(result.current).toBe('live');
  vi.setSystemTime(Date.now() + 3600_000); await pass(settings.watchSeconds + settings.retrySeconds[0]); expect(sockets).toHaveLength(3); expect(sockets[1].readyState).toBe(3);
  expect(result.current).toBe('connecting'); // after sleep nobody knows yet what was missed
  await opens(sockets[2]); await pass(settings.quietSeconds - settings.watchSeconds); expect(sockets).toHaveLength(3);
  await pass(settings.watchSeconds * 2 + settings.retrySeconds[0]); expect(sockets).toHaveLength(4);
});
it('ignores what it does not understand', async () => {
  await start(); await opens(sockets[0]);
  for (const data of ['not json', 'null', '{"type":"ping"}', '{"type":"message"}', '{"message":"Internal server error","connectionId":"x"}']) act(() => sockets[0].onmessage?.({ data }));
  expect(onMessage).not.toHaveBeenCalled();
  act(() => sockets[0].onmessage?.({ data: '{"type":"message","senderId":"a","timestamp":"2026-12-24T10:00:00Z"}' })); expect(onMessage).toHaveBeenCalledTimes(1);
});
it('closes with the page, does not come back, and opens nothing without a person', async () => {
  const { unmount } = await start(); await opens(sockets[0]); unmount(); expect(sockets[0].readyState).toBe(3);
  sockets[0].onclose?.(); window.dispatchEvent(new Event('online')); await pass(600); expect(sockets).toHaveLength(1);
  mocks.socket.mockClear(); renderHook(() => useChatConnection(undefined, { onOpen, onMessage })); await pass(600); expect(mocks.socket).not.toHaveBeenCalled();
});
