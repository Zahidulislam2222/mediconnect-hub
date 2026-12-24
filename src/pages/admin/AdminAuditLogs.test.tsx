// Batch 3 G16 (D-38): the next page is asked for with a real cursor, an incomplete log says so, and both entry formats are shown.
import type * as ApiModule from '@/lib/api';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AdminAuditLogs from '@/pages/admin/AdminAuditLogs';
import { HttpResponseError } from '@/lib/api';
import { auditContent as copy } from '@/lib/audit-log';

const mocks = vi.hoisted(() => ({ get: vi.fn(), toast: vi.fn() }));
vi.mock('aws-amplify/auth', () => ({ signOut: vi.fn() }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const CURSOR = { timestamp: '2026-12-22T10:00:00Z', logId: 'log-2' };
const node = { timestamp: '2026-12-23T10:00:00Z', actorId: 'actor-1', action: 'READ_BILLING', region: 'US', patientId: 'pat-1', details: 'Viewed billing history' };
const admin = { timestamp: '2026-12-22T10:00:00Z', actorId: 'actor-2', action: 'ADMIN_SUSPEND_PATIENT', region: 'US', targetId: 'tgt-1', description: 'Suspended by an administrator' };
let pages: unknown[] = [];
const requests = () => mocks.get.mock.calls.map(([path]) => new URL(path, 'https://site.example.test')).filter(url => url.pathname.endsWith('/audit/logs'));
beforeEach(() => mocks.get.mockImplementation(async (path: string) => {
  if (path.endsWith('/actions')) return { actions: [] };
  const next = pages.shift();
  if (next instanceof Error) throw next;
  return next;
}));
const open = (...answers: unknown[]) => { pages = answers; render(<MemoryRouter><AdminAuditLogs /></MemoryRouter>); };

it('shows the person and the text of entries from both kinds of service', async () => {
  open({ logs: [node, admin], count: 2, lastEvaluatedKey: null, complete: true });
  for (const text of ['Viewed billing history', 'pat-1', 'Suspended by an administrator', 'tgt-1']) expect(await screen.findByText(text)).toBeInTheDocument();
  expect(screen.queryByText(copy.logIncomplete)).toBeNull();
});
it('asks for the next page with the cursor as JSON and adds it below', async () => {
  open({ logs: [node], lastEvaluatedKey: CURSOR, complete: true }, { logs: [admin], lastEvaluatedKey: null, complete: true });
  fireEvent.click(await screen.findByRole('button', { name: 'Load More' }));
  expect(await screen.findByText('tgt-1')).toBeInTheDocument();
  expect(screen.getByText('pat-1')).toBeInTheDocument();
  expect(JSON.parse(requests()[1].searchParams.get('start_key')!)).toEqual(CURSOR);
  expect(screen.queryByRole('button', { name: 'Load More' })).toBeNull();
});
it('explains a page that is no longer available and keeps the entries', async () => {
  open({ logs: [node], lastEvaluatedKey: CURSOR }, new HttpResponseError('API Error: 400', 400));
  fireEvent.click(await screen.findByRole('button', { name: 'Load More' }));
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: copy.pageExpired })));
  expect(screen.getByText('pat-1')).toBeInTheDocument();
});
it('says when the log could not be read completely', async () => {
  open({ logs: [node], lastEvaluatedKey: null, complete: false });
  expect(await screen.findByText(copy.logIncomplete)).toBeInTheDocument();
});
it('does not call a failed read an empty log, and can load it again', async () => {
  open(new Error('TEST_DOWN'), { logs: [node], lastEvaluatedKey: null });
  expect(await screen.findByRole('alert')).toHaveTextContent(copy.loadFailed);
  expect(screen.queryByText(/No audit logs found/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: copy.retry }));
  expect(await screen.findByText('pat-1')).toBeInTheDocument();
});
it('clears the filter in the request, not only in the field', async () => {
  open({ logs: [node] }, { logs: [node] }, { logs: [node] });
  await screen.findByText('pat-1');
  fireEvent.change(screen.getByPlaceholderText('Enter actor ID...'), { target: { value: 'actor-1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await waitFor(() => expect(requests()[1]?.searchParams.get('actor_id')).toBe('actor-1'));
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
  await waitFor(() => expect(requests()).toHaveLength(3));
  expect(requests()[2].searchParams.has('actor_id')).toBe(false);
});
