// T7-22: the Messages page sends the payload the chat API validates, never shows a failed send as sent, never moves
// a failed message into another conversation, and never shows the encrypted FHIR copy of a message.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Messages from '@/pages/Messages';
import { messagesContent } from '@/lib/messages-content';
import { CHAT_MESSAGE_MAX_LENGTH } from '@/lib/chat-contract';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), toast: vi.fn(), navigate: vi.fn() }));
vi.mock('aws-amplify/auth', () => ({ getCurrentUser: async () => ({ userId: 'patient-1' }) }));
vi.mock('@/lib/api', () => ({ api: { get: mocks.get, post: mocks.post } }));
vi.mock('@/lib/socket-ticket', () => ({ authorizedSocketUrl: () => Promise.reject(new Error('TEST_NO_SOCKET')) }));
vi.mock('@/lib/secure-storage', () => ({
  getUser: () => ({ role: 'patient', name: 'Test Patient' }), setUser: vi.fn(), clearAllSensitive: vi.fn(),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/config/env', () => ({ publicEnv: () => '' }));
vi.mock('@/components/layout/DashboardLayout', () => ({
  DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('react-router-dom', async importOriginal => ({
  ...await importOriginal<typeof import('react-router-dom')>(), useNavigate: () => mocks.navigate,
}));

const bookings = { existingBookings: [
  { appointmentId: 'apt-a', doctorId: 'doctor-a', doctorName: 'Doctor Alpha' },
  { appointmentId: 'apt-b', doctorId: 'doctor-b', doctorName: 'Doctor Beta' },
] };

function deferred<T>() {
  let resolve!: (value: T) => void; let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function openConversationWithAlpha(history: unknown[] = []) {
  mocks.get.mockImplementation(async (path: string) => {
    if (path.startsWith('/appointments')) return bookings;
    if (path.startsWith('/chat/history')) return history;
    throw new Error('TEST_NO_PROFILE');
  });
  render(<MemoryRouter initialEntries={['/messages?appointmentId=apt-a']}><Messages /></MemoryRouter>);
  return screen.findByPlaceholderText('Message Doctor Alpha...');
}

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => undefined); });
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.restoreAllMocks(); });

describe('Messages page send', () => {
  it('posts exactly the validated payload', async () => {
    mocks.post.mockResolvedValue({});
    const input = await openConversationWithAlpha();
    fireEvent.change(input, { target: { value: '  Hello doctor  ' } });
    fireEvent.click(screen.getByRole('button', { name: messagesContent.sendLabel }));
    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(1));
    expect(mocks.post).toHaveBeenCalledWith('/chat/ws-event', { type: 'message', recipientId: 'doctor-a', content: 'Hello doctor' });
    expect(await screen.findByText('Hello doctor')).toBeTruthy();
  });

  it('removes a failed message, puts the text back and says it was not sent', async () => {
    mocks.post.mockRejectedValue(new Error('TEST_SEND_FAILED'));
    const input = await openConversationWithAlpha() as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Please call me' } });
    fireEvent.click(screen.getByRole('button', { name: messagesContent.sendLabel }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({
      title: messagesContent.sendFailedTitle, description: messagesContent.sendFailedDescription })));
    expect(input.value).toBe('Please call me');
    expect(screen.queryByText('Please call me', { selector: 'p' })).toBeNull();
  });

  it('never moves a failed message into the conversation opened while it was sending', async () => {
    const send = deferred<unknown>();
    mocks.post.mockReturnValue(send.promise);
    const input = await openConversationWithAlpha() as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'For Doctor Alpha only' } });
    fireEvent.click(screen.getByRole('button', { name: messagesContent.sendLabel }));
    fireEvent.click(screen.getByRole('button', { name: /Doctor Beta/ }));
    const betaInput = await screen.findByPlaceholderText('Message Doctor Beta...') as HTMLInputElement;
    send.reject(new Error('TEST_SEND_FAILED'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({
      description: messagesContent.sendFailedOtherContact.replace('{name}', 'Doctor Alpha') })));
    expect(betaInput.value).toBe('');
  });

  it('keeps text typed during a failed send and says the failed message was not put back', async () => {
    const send = deferred<unknown>();
    mocks.post.mockReturnValue(send.promise);
    const input = await openConversationWithAlpha() as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'First message' } });
    fireEvent.click(screen.getByRole('button', { name: messagesContent.sendLabel }));
    fireEvent.change(input, { target: { value: 'Second thought' } });
    send.reject(new Error('TEST_SEND_FAILED'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({
      description: messagesContent.sendFailedKeptDraft })));
    expect(input.value).toBe('Second thought');
  });

  it('clears the draft and the previous history when another conversation opens', async () => {
    const betaHistory = deferred<unknown[]>();
    mocks.get.mockImplementation(async (path: string) => {
      if (path.startsWith('/appointments')) return bookings;
      if (path === '/chat/history?recipientId=doctor-a') return [{ senderId: 'doctor-a', text: 'Alpha history', timestamp: '2026-12-05T09:00:00Z' }];
      if (path === '/chat/history?recipientId=doctor-b') return betaHistory.promise;
      throw new Error('TEST_NO_PROFILE');
    });
    render(<MemoryRouter initialEntries={['/messages?appointmentId=apt-a']}><Messages /></MemoryRouter>);
    const alphaInput = await screen.findByPlaceholderText('Message Doctor Alpha...');
    expect(await screen.findByText('Alpha history')).toBeTruthy();
    fireEvent.change(alphaInput, { target: { value: 'Draft for Alpha' } });
    fireEvent.click(screen.getByRole('button', { name: /Doctor Beta/ }));
    const betaInput = await screen.findByPlaceholderText('Message Doctor Beta...') as HTMLInputElement;
    expect(betaInput.value).toBe('');
    expect(screen.queryByText('Alpha history')).toBeNull();
    betaHistory.resolve([]);
    await waitFor(() => expect(screen.getByText(/Encrypted history with Doctor Beta/)).toBeTruthy());
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('clears the draft and the history when going back to the conversation list', async () => {
    const input = await openConversationWithAlpha([{ senderId: 'doctor-a', text: 'Alpha history', timestamp: '2026-12-05T09:00:00Z' }]);
    expect(await screen.findByText('Alpha history')).toBeTruthy();
    fireEvent.change(input, { target: { value: 'Unsent draft' } });
    fireEvent.click(screen.getByRole('button', { name: messagesContent.backToContacts }));
    await waitFor(() => expect(screen.queryByPlaceholderText('Message Doctor Alpha...')).toBeNull());
    expect(screen.queryByText('Alpha history')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Doctor Alpha/ }));
    const reopened = await screen.findByPlaceholderText('Message Doctor Alpha...') as HTMLInputElement;
    expect(reopened.value).toBe('');
  });

  it('puts the failed text back when only spaces were typed during the send', async () => {
    const send = deferred<unknown>();
    mocks.post.mockReturnValue(send.promise);
    const input = await openConversationWithAlpha() as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Original message' } });
    fireEvent.click(screen.getByRole('button', { name: messagesContent.sendLabel }));
    fireEvent.change(input, { target: { value: '   ' } });
    send.reject(new Error('TEST_SEND_FAILED'));
    await waitFor(() => expect(input.value).toBe('Original message'));
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: messagesContent.sendFailedDescription }));
  });

  it('does not offer to send text over the API limit', async () => {
    const input = await openConversationWithAlpha() as HTMLInputElement;
    expect(input.maxLength).toBe(CHAT_MESSAGE_MAX_LENGTH);
    fireEvent.change(input, { target: { value: '   ' } });
    expect((screen.getByRole('button', { name: messagesContent.sendLabel }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: 'x'.repeat(CHAT_MESSAGE_MAX_LENGTH + 1) } });
    expect((screen.getByRole('button', { name: messagesContent.sendLabel }) as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.post).not.toHaveBeenCalled();
  });
});

describe('Messages page history', () => {
  it('shows the decrypted text and never the encrypted FHIR copy', async () => {
    await openConversationWithAlpha([
      { senderId: 'doctor-a', text: 'Your results are ready', timestamp: '2026-12-05T10:00:00Z',
        resource: { payload: [{ contentString: 'phi:aes1:test-key:TESTCIPHERTEXT' }] } },
      { senderId: 'doctor-a', text: 'phi:aes1:test-key:UNDECRYPTED', timestamp: '2026-12-05T10:01:00Z' },
    ]);
    const log = (await screen.findByText('Your results are ready')).closest('div.space-y-4') as HTMLElement;
    expect(within(log).getByText(messagesContent.unreadableMessage)).toBeTruthy();
    expect(within(log).queryByText(/phi:/)).toBeNull();
  });
});
