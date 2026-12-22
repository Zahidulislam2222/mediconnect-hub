// The confirmation step behind export and erasure calls a service route that does not exist yet (Phase 7 route check):
// the page must say so and must not ask for a password that can lead nowhere.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Settings from '@/pages/Settings';
import { HttpResponseError } from '@/lib/api';
import { nativeMfaContent } from '@/lib/cognito-native-auth';

const mocks = vi.hoisted(() => ({ get: vi.fn(), remove: vi.fn(), toast: vi.fn(), signOut: vi.fn() }));
vi.mock('aws-amplify/auth', () => ({ getCurrentUser: async () => ({ userId: 'user-1' }), fetchAuthSession: async () => ({}), fetchUserAttributes: async () => ({}) }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/api')>(), api: { get: mocks.get, delete: mocks.remove } }));
vi.mock('@/lib/secure-storage', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/secure-storage')>(), getUser: () => ({ role: 'patient', name: 'Test Person' }) }));
vi.mock('@/hooks/use-sign-out', () => ({ useSignOut: () => mocks.signOut }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

const stepUp = () => new HttpResponseError(nativeMfaContent.stepUpCode, 403, nativeMfaContent.stepUpCode, nativeMfaContent.stepUpCode);
async function open() {
  mocks.get.mockImplementation(async (path: string) => {
    if (path === '/me/export') throw stepUp();
    return { name: 'Test Person' };
  });
  mocks.remove.mockRejectedValue(stepUp());
  render(<MemoryRouter><Settings /></MemoryRouter>);
  return screen.findByRole('button', { name: /export/i });
}
const expectHonestAnswer = async () => {
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ variant: 'destructive', title: nativeMfaContent.unavailableTitle, description: nativeMfaContent.unavailableDescription }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByLabelText(nativeMfaContent.passwordLabel)).toBeNull();
  expect(mocks.signOut).not.toHaveBeenCalled();
};

beforeEach(() => { vi.stubGlobal('confirm', () => true); });
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe('an action that needs the missing confirmation step', () => {
  it('says so for an export', async () => {
    fireEvent.click(await open());
    await expectHonestAnswer();
  });
  it('says so for a patient erasure', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: /delete/i }));
    await expectHonestAnswer();
  });
});
