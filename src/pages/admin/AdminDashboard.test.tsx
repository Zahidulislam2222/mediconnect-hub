// Batch 3 G7 (D-27, website side): refused and not yet reviewed doctors are named as such, and an older service that does
// not send the number still works.
import type * as ApiModule from '@/lib/api';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import AdminDashboard from '@/pages/admin/AdminDashboard';

const mocks = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('aws-amplify/auth', () => ({ signOut: vi.fn() }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get } }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const open = (doctors: object) => {
  mocks.get.mockImplementation(async (path: string) => path.endsWith('/overview')
    ? { patients: { total: 9, verified: 8, unverified: 1 }, doctors, appointments: { total: 4 } } : null);
  render(<MemoryRouter><AdminDashboard /></MemoryRouter>);
};
it('shows doctors that are not reviewed or refused beside the suspended ones', async () => {
  open({ total: 12, approved: 7, pending: 1, suspended: 1, notApproved: 3 });
  expect(await screen.findByText('1 suspended, 3 not reviewed or refused')).toBeInTheDocument();
});
it('works with a service that does not send that number', async () => {
  open({ total: 12, approved: 7, pending: 1, suspended: 1 });
  expect(await screen.findByText('1 suspended')).toBeInTheDocument();
});
