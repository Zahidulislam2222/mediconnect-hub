import type * as ApiModule from '../api';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import type { ReactNode } from 'react';
import SymptomChecker from '../../pages/SymptomChecker';
import safety from '../../content/symptom-safety.json';
import { HttpResponseError, MutationOutcomeUnknownError } from '../api';
import { sessionAccess } from '../session-identity';

const mocks = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn(), currentUser: vi.fn(), store: vi.fn(), signOut: vi.fn(), clear: vi.fn(), navigate: vi.fn(), toast: vi.fn() }));
vi.mock('react-router-dom', () => ({ useNavigate: () => mocks.navigate }));
vi.mock('aws-amplify/auth', () => ({ getCurrentUser: mocks.currentUser }));
// The sign-out itself is tested in sign-out.test.tsx with the real library.
vi.mock('@/lib/end-identity-session', () => ({ endIdentitySession: mocks.signOut }));
vi.mock('../api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { post: mocks.post, get: mocks.get } }));
vi.mock('../secure-storage', () => ({ getUser: () => ({ name: 'Synthetic Patient', role: 'patient' }), setUser: mocks.store, clearAllSensitive: mocks.clear }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children, onLogout }: { children: ReactNode; onLogout: () => void }) => <main><button onClick={onLogout}>Test sign out</button>{children}</main> }));

describe('Real symptom-checker component with isolated test dependencies', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    mocks.currentUser.mockRejectedValue(new Error('test no session'));
    Element.prototype.scrollIntoView = vi.fn();
  });

  it.each(['timeout', '401', '429', '500', 'malformed'])('shows no fabricated risk after %s', async (failure) => {
    if (failure === 'malformed') mocks.post.mockResolvedValue({ success: true, status: 'available', analysis: { risk: 'Low' } });
    else mocks.post.mockRejectedValue(new Error(`test ${failure}`));
    render(<SymptomChecker />);
    fireEvent.change(screen.getByRole('textbox', { name: safety.inputLabel }), { target: { value: 'Synthetic test: severe chest pain and difficulty breathing' } });
    fireEvent.click(screen.getByRole('button', { name: safety.sendLabel }));
    await screen.findByText(safety.unavailable);
    expect(screen.queryByText(/Risk Assessment: Low|Risk: Low|rest and hydration|AWS Daily Limit/)).not.toBeInTheDocument();
    expect(mocks.post).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole('textbox')).not.toBeDisabled());
  });

  it.each([
    ['a text it cannot assess', new HttpResponseError('No symptoms. Call 911.', 400, 'No symptoms. Call 911.')],
    ['a suspended account', new HttpResponseError('ACCOUNT_SUSPENDED', 403, 'ACCOUNT_SUSPENDED', undefined, 'No symptoms. Call 911.')],
    ['an outage', new MutationOutcomeUnknownError({ status: 503, code: 'AI_ASSESSMENT_UNAVAILABLE', message: 'No symptoms. Call 911.' })],
  ])('shows the emergency number the service sent after %s, and says the risk is unknown', async (_label, error) => {
    mocks.post.mockRejectedValue(error);
    render(<SymptomChecker />);
    fireEvent.change(screen.getByRole('textbox', { name: safety.inputLabel }), { target: { value: 'Synthetic test' } });
    fireEvent.click(screen.getByRole('button', { name: safety.sendLabel }));
    const shown = await screen.findByText(/No symptoms\. Call 911\./);
    expect(shown).toHaveTextContent(safety.noAssessment);
    // The conversation keeps the line, on its own line; the short notice does not repeat it.
    expect(shown).toHaveClass('whitespace-pre-line');
    expect(JSON.stringify(mocks.toast.mock.calls)).not.toContain('Call 911');
  });

  it.each([
    ['no answer', new MutationOutcomeUnknownError()],
    ['a plain text of a gateway', new HttpResponseError('Bad Request', 400, 'Bad Request', undefined, 'Bad Request')],
  ])('keeps its own emergency wording after %s, and shows it once', async (_label, error) => {
    mocks.post.mockRejectedValue(error);
    render(<SymptomChecker />);
    fireEvent.change(screen.getByRole('textbox', { name: safety.inputLabel }), { target: { value: 'Synthetic test' } });
    fireEvent.click(screen.getByRole('button', { name: safety.sendLabel }));
    expect(await screen.findByText(safety.unavailable)).toBeInTheDocument();
    expect(JSON.stringify(mocks.toast.mock.calls)).not.toMatch(/emergency/i);
    expect(screen.queryByText(/Bad Request/)).toBeNull();
  });

  it('clears the local session and confirms provider sign-out before navigating', async () => {
    mocks.signOut.mockResolvedValue('confirmed');
    render(<SymptomChecker />);
    fireEvent.click(screen.getByRole('button', { name: 'Test sign out' }));
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/auth', { replace: true }));
    expect(mocks.clear).toHaveBeenCalled();
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });

  it('does not claim sign-out succeeded when provider sign-out fails', async () => {
    mocks.signOut.mockResolvedValue('refused');
    render(<SymptomChecker />);
    fireEvent.click(screen.getByRole('button', { name: 'Test sign out' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: sessionAccess.signOutUnconfirmed })));
    // The stored session of this browser is removed in any case; staying here would offer a page that cannot work.
    expect(mocks.clear).toHaveBeenCalled();
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith('/auth', { replace: true });
    expect(screen.queryByText(safety.loadingLabel)).not.toBeInTheDocument();
    expect(screen.getByRole("textbox")).toBeDisabled();
  });

  it('ignores late profile and assessment results once logout starts', async () => {
    let finishProfile!: (value: unknown) => void;
    let finishAssessment!: (value: unknown) => void;
    mocks.currentUser.mockResolvedValue({ userId: 'test-patient' });
    mocks.get.mockReturnValue(new Promise(resolve => { finishProfile = resolve; }));
    mocks.post.mockReturnValue(new Promise(resolve => { finishAssessment = resolve; }));
    mocks.signOut.mockResolvedValue('refused');
    render(<SymptomChecker />);
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByRole('textbox', { name: safety.inputLabel }), { target: { value: 'Synthetic question' } });
    fireEvent.click(screen.getByRole('button', { name: safety.sendLabel }));
    fireEvent.click(screen.getByRole('button', { name: 'Test sign out' }));
    finishProfile({ name: 'Previous account profile' });
    finishAssessment({ success: true, status: 'available', analysis: { risk: 'Low', reason: 'Late response must not appear' } });
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: sessionAccess.signOutUnconfirmed })));
    expect(mocks.store).not.toHaveBeenCalled();
    expect(screen.queryByText(/Late response must not appear/)).not.toBeInTheDocument();
    expect(screen.getByRole('textbox')).toBeDisabled();
  });
});
