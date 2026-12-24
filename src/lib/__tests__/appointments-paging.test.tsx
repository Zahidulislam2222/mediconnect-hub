// Second review B1: older visits come page by page, with the service's own cursor; an expired cursor loads the list again.
import type * as ApiModule from '@/lib/api';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Appointments from '@/pages/Appointments';
import lists from '@/content/list-failures.json';
import { HttpResponseError } from '@/lib/api';

const mocks = vi.hoisted(() => ({ get: vi.fn(), toast: vi.fn() }));
vi.mock('aws-amplify/auth', () => ({ fetchUserAttributes: async () => ({ sub: 'patient-1', name: 'Test' }), signOut: vi.fn() }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

const past = (id: string) => ({ appointmentId: id, doctorId: id, doctorName: `Dr. ${id}`, status: 'COMPLETED', timeSlot: '2026-01-05T09:00:00.000Z' });
const cursor = { timeSlot: '2026-01-05T09:00:00.000Z', appointmentId: 'first' };
let older: () => unknown;
beforeEach(() => { mocks.get.mockImplementation(async (path: string) => path === '/doctors' ? { doctors: [] } : !path.startsWith('/appointments') ? { name: 'Test' }
  : path.includes('startKey') ? older() : { existingBookings: [past('first')], lastEvaluatedKey: cursor }); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const reads = () => mocks.get.mock.calls.map(([path]) => String(path)).filter(path => path.startsWith('/appointments?'));
async function more() {
  render(<MemoryRouter><Appointments /></MemoryRouter>);
  fireEvent.mouseDown(await screen.findByRole('tab', { name: /Past/ }), { button: 0 });
  await screen.findByText('Dr. first');
  fireEvent.click(screen.getByRole('button', { name: /Load/ }));
}
it('adds the next page after sending the cursor back unchanged, and shows no visit twice', async () => {
  older = () => ({ existingBookings: [past('first'), past('second')] });
  await more();
  expect(await screen.findByText('Dr. second')).toBeInTheDocument();
  expect(screen.getAllByText('Dr. first')).toHaveLength(1);
  expect(new URLSearchParams(reads().at(-1)!.split('?')[1]).get('startKey')).toBe(JSON.stringify(cursor));
});
it('loads the list again when the cursor is no longer valid', async () => {
  older = () => { throw new HttpResponseError('Reload.', 400, 'Reload.', 'INVALID_CURSOR'); };
  await more();
  await waitFor(() => expect(reads()).toHaveLength(3));
  expect(reads()[2]).not.toContain('startKey');
  expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({ title: lists.reloadedTitle, description: lists.reloaded });
  expect(await screen.findByText('Dr. first')).toBeInTheDocument();
});
