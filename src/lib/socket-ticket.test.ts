import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authorizedSocket } from './socket-ticket';
import { api } from '@/lib/api';

vi.mock('@/lib/api', () => ({ api: { post: vi.fn() } }));
vi.mock('@/config/env', () => ({ publicEnv: (key: string) => key.endsWith('_EU') ? 'wss://eu.example.invalid/chat' : 'wss://us.example.invalid/chat' }));

describe('WebSocket connection tickets', () => {
  beforeEach(() => vi.clearAllMocks());
  it('uses the server-authenticated region and sends only the single-use ticket in the URL', async () => {
    const ticket = 'a'.repeat(43);
    vi.mocked(api.post).mockResolvedValue({ ticket, region: 'EU' });
    const url = new URL((await authorizedSocket()).url);
    expect(api.post).toHaveBeenCalledWith('/chat/socket-ticket', {}, { reads: true });
    expect(url.host).toBe('eu.example.invalid');
    expect([...url.searchParams.keys()]).toEqual(['ticket']);
    expect(url.searchParams.get('ticket')).toBe(ticket);
    expect(url.searchParams.has('token')).toBe(false);
  });
  it.each([[true, true], [false, false], [undefined, false], ['true', false]])('takes push %s from the service as %s', async (push, expected) => {
    vi.mocked(api.post).mockResolvedValue({ ticket: 'a'.repeat(43), region: 'US', push });
    expect((await authorizedSocket()).push).toBe(expected);
  });
  it.each([{ ticket: 'test.header.signature', region: 'EU' }, { ticket: 'a'.repeat(43), region: 'unknown' }])('rejects invalid server data', async response => {
    vi.mocked(api.post).mockResolvedValue(response);
    await expect(authorizedSocket()).rejects.toThrow('authorization unavailable');
  });
});
