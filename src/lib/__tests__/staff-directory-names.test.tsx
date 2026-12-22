import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import copy from '@/content/staff-directory.json';

const mocks = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: { get: mocks.get } }));
vi.mock('aws-amplify/auth', () => ({ signOut: vi.fn() }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
import StaffDirectory from '@/pages/staff/StaffDirectory';

it('lists a colleague whose name cannot be read with a label instead of a blank or missing row', async () => {
  mocks.get.mockResolvedValue({ staff: [
    { id: '1', name: null, department: null, status: 'APPROVED' },
    { id: '2', name: 'Test Doctor', department: 'Cardiology', status: 'APPROVED' },
  ] });
  render(<MemoryRouter><StaffDirectory /></MemoryRouter>);
  expect(await screen.findByText('Test Doctor')).toBeInTheDocument();
  expect(screen.getByText(copy.nameUnavailable)).toBeInTheDocument();
});
