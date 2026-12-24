// Batch 2 K4: an administrator repeats the failed steps of a doctor's erasure; only the fresh list proves the result.
import type * as ApiModule from '@/lib/api';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErasureRetries } from '@/components/admin/ErasureRetries';
import { HttpResponseError, MutationOutcomeUnknownError } from '@/lib/api';
import { erasureContent as copy } from '@/lib/erasure-retry';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), toast: vi.fn(), authError: vi.fn() }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, post: mocks.post } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
const open = { erasures: [{ doctorId: 'erased-1', steps: ['Graph-data cleanup failed'], startedAt: null }] };
beforeEach(() => { mocks.get.mockResolvedValueOnce(open); mocks.post.mockResolvedValue({}); mocks.authError.mockReturnValue(false); });
afterEach(() => { cleanup(); vi.resetAllMocks(); });

async function run() {
  render(<ErasureRetries onAuthError={mocks.authError} />);
  fireEvent.click(await screen.findByRole('button', { name: copy.retryDoctor.replace('{id}', 'erased-1') }));
  expect(await screen.findByRole('alertdialog')).toHaveTextContent('erased-1');
  expect(mocks.post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: copy.retry }));
  await waitFor(() => expect(mocks.post).toHaveBeenCalledExactlyOnceWith('/doctors/erasures/erased-1/retry', {}));
}
const said = (title: string) => waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title })));

describe('unfinished erasures', () => {
  it('lists the failed steps and reports success only when the list no longer has the doctor', async () => {
    mocks.get.mockResolvedValue({ erasures: [] }); await run();
    await said(copy.finishedTitle); expect(await screen.findByText(copy.empty)).toBeInTheDocument();
  });
  it('says so when steps failed again', async () => {
    mocks.get.mockResolvedValue(open); await run(); await said(copy.stillFailingTitle);
    expect(screen.getByText('Graph-data cleanup failed')).toBeInTheDocument();
  });
  it('does not claim success when the result cannot be read', async () => {
    mocks.get.mockRejectedValue(new Error('down')); await run(); await said(copy.failedTitle);
    expect(await screen.findByText(copy.loadFailed)).toBeInTheDocument();
  });
  it('explains that nothing is left to run', async () => {
    mocks.get.mockResolvedValue({ erasures: [] }); mocks.post.mockRejectedValue(new HttpResponseError('NOTHING_TO_RETRY', 409, 'NOTHING_TO_RETRY')); await run();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: copy.nothingToRetry })));
    expect(await screen.findByText(copy.empty)).toBeInTheDocument();
  });
  it('calls an unanswered run not confirmed and reads the list again', async () => {
    mocks.get.mockResolvedValue(open); mocks.post.mockRejectedValue(new MutationOutcomeUnknownError()); await run(); await said(copy.failedTitle);
    expect(mocks.get).toHaveBeenCalledTimes(2);
  });
});
