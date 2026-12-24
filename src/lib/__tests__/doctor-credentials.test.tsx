// Batch 2 S6 and E: a rejected or waiting doctor learns what it means, can upload again, and the check gets the profile's name.
import type * as ReactRouterDomModule from 'react-router-dom';
import type * as ApiModule from '@/lib/api';
import type * as EnvModule from '@/config/env';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialStatusNotice } from '@/components/credentials/CredentialStatusNotice';
import Auth from '@/pages/Auth';
import { MutationOutcomeUnknownError } from '@/lib/api';
import { signInContent } from '@/lib/sign-in-recovery';
import { credentialStatus as copy, uploadCredentialsState } from '@/lib/credential-status';
import { rememberSignedInClient } from '@/lib/signed-in-client';
import { SESSION_CLEARED_EVENT } from '@/lib/secure-storage';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), navigate: vi.fn(), toast: vi.fn(), stored: vi.fn(), production: true }));
vi.mock('react-router-dom', async importOriginal => ({ ...await importOriginal<typeof ReactRouterDomModule>(), useNavigate: () => mocks.navigate }));
vi.mock('aws-amplify/auth', () => ({
  getCurrentUser: async () => ({ userId: 'doctor-1' }), signOut: vi.fn(), signIn: vi.fn(),
  fetchAuthSession: async () => ({ credentials: {}, tokens: { idToken: { payload: { sub: 'doctor-1', email: 'mailbox@example.test', 'cognito:groups': ['doctor'] }, toString: () => 'token' } } }),
}));
vi.mock('@aws-sdk/client-s3', () => ({ S3Client: class { send = mocks.stored; }, PutObjectCommand: class {} }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, post: mocks.post } }));
vi.mock('@/config/env', async importOriginal => ({ ...await importOriginal<typeof EnvModule>(), publicEnv: () => 'test', isStaticShowcaseBuild: false, get isProductionBuild() { return mocks.production; } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/components/PublicHeader', () => ({ PublicHeader: () => null }));

const profile = { doctorId: 'doctor-1', name: 'Dr. Noor Sample', email: 'mailbox@example.test', isIdentityVerified: true,
  verificationStatus: 'REJECTED_AUTO', diplomaUrl: 's3://bucket/doctor/doctor-1/diploma.pdf', credentialReviewNote: 'The name was not readable.' };
const openAuth = (state?: object) => { rememberSignedInClient({ kind: 'doctor', region: 'US' }); render(<MemoryRouter initialEntries={[{ pathname: '/auth', state }]}><Auth /></MemoryRouter>); };
beforeEach(() => { localStorage.clear(); mocks.get.mockResolvedValue(profile); mocks.post.mockResolvedValue({ verified: true }); mocks.stored.mockResolvedValue({}); });
afterEach(() => { cleanup(); vi.clearAllMocks(); localStorage.clear(); });

describe('the status notice', () => {
  const show = (status: unknown, note?: unknown) => render(<MemoryRouter><CredentialStatusNotice status={status} note={note} /></MemoryRouter>);
  it('tells a rejected doctor why and offers a new upload', () => {
    show('REJECTED_AUTO', 'The name was not readable.');
    expect(screen.getByText(copy.statuses.REJECTED_AUTO.title)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('The name was not readable.');
    expect(screen.getByRole('link', { name: copy.upload })).toHaveAttribute('href', '/auth');
  });
  it('says that the automatic check refused the document when no reviewer left a note', () => {
    show('REJECTED_AUTO');
    expect(screen.getByRole('status')).toHaveTextContent(copy.automaticRefusal);
    expect(screen.queryByText(copy.noteLabel)).toBeNull();
    expect(screen.getByRole('link', { name: copy.upload })).toBeInTheDocument();
  });
  it('tells a waiting doctor to wait and offers no upload', () => {
    show('PENDING_OFFICER_APPROVAL');
    expect(screen.getByText(copy.statuses.PENDING_OFFICER_APPROVAL.title)).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByText(copy.noteLabel)).toBeNull();
  });
  it.each(['APPROVED', 'SUSPENDED', undefined, null, 'toString'])('says nothing for %s', status => { expect(show(status).container).toBeEmptyDOMElement(); });
});

describe('uploading again', () => {
  it('opens the upload step with the reviewer\'s note, although a rejected document is stored', async () => {
    openAuth(uploadCredentialsState);
    expect(await screen.findByLabelText(/Select Document/)).toBeInTheDocument();
    expect(screen.getByText('The name was not readable.', { exact: false })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: copy.backToDashboard }));
    expect(mocks.navigate).toHaveBeenCalledWith('/doctor-dashboard');
  });
  it('sends a rejected doctor who did not ask for it to the dashboard', async () => {
    openAuth();
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/doctor-dashboard'));
    expect(screen.queryByLabelText(/Select Document/)).toBeNull();
  });
  it('checks the document against the profile\'s name, not the start of the email address', async () => {
    openAuth(uploadCredentialsState);
    fireEvent.change(await screen.findByLabelText(/Select Document/), { target: { files: [new File(['synthetic'], 'diploma.pdf', { type: 'application/pdf' })] } });
    fireEvent.click(await screen.findByRole('button', { name: /Upload & Finish/ }));
    await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/doctors/doctor-1/verify-diploma', expect.objectContaining({ expectedName: 'Dr. Noor Sample' })));
  });
});

describe('another person signs in while a document is on its way', () => {
  const choose = async () => {
    openAuth(uploadCredentialsState);
    fireEvent.change(await screen.findByLabelText(/Select Document/), { target: { files: [new File(['synthetic'], 'diploma.pdf', { type: 'application/pdf' })] } });
    return screen.findByRole('button', { name: /Upload & Finish/ });
  };
  it('stores nothing when the change comes before the upload', async () => {
    const upload = await choose();
    let answer!: (value: unknown) => void;
    mocks.get.mockReturnValue(new Promise(resolve => { answer = resolve; }));
    const before = mocks.get.mock.calls.length;
    fireEvent.click(upload);
    await waitFor(() => expect(mocks.get.mock.calls.length).toBeGreaterThan(before));
    await act(async () => { window.dispatchEvent(new Event(SESSION_CLEARED_EVENT)); answer(profile); });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(mocks.stored).not.toHaveBeenCalled();
    expect(mocks.post).not.toHaveBeenCalled();
  });
  it('asks for no check when the change comes during the upload', async () => {
    const upload = await choose();
    let done!: (value: unknown) => void;
    mocks.stored.mockReturnValue(new Promise(resolve => { done = resolve; }));
    fireEvent.click(upload);
    await waitFor(() => expect(mocks.stored).toHaveBeenCalled());
    await act(async () => { window.dispatchEvent(new Event(SESSION_CLEARED_EVENT)); done({}); });
    expect(mocks.post).not.toHaveBeenCalled();
  });
});

describe('a check without an answer in time', () => {
  it('does not call the document refused, and says where the result will be', async () => {
    mocks.post.mockRejectedValue(new MutationOutcomeUnknownError());
    openAuth(uploadCredentialsState);
    fireEvent.change(await screen.findByLabelText(/Select Document/), { target: { files: [new File(['synthetic'], 'diploma.pdf', { type: 'application/pdf' })] } });
    fireEvent.click(await screen.findByRole('button', { name: /Upload & Finish/ }));
    expect(await screen.findByText(signInContent.diplomaUnknownDescription)).toBeInTheDocument();
    expect(JSON.stringify(mocks.toast.mock.calls)).not.toMatch(/could not be verified|Upload Blocked/);
    fireEvent.click(screen.getByRole('button', { name: signInContent.diplomaOpenDashboard }));
    expect(mocks.navigate).toHaveBeenCalledWith('/doctor-dashboard');
  });
});

describe('the demo way around the checks', () => {
  it.each([['production', true, 0], ['demo', false, 1]])('in a %s build', async (_label, production, buttons) => {
    mocks.production = production;
    try {
      openAuth(uploadCredentialsState);
      await screen.findByLabelText(/Select Document/);
      expect(screen.queryAllByRole('button', { name: /Skip Verification/ })).toHaveLength(buttons);
    } finally { mocks.production = true; }
  });
});
