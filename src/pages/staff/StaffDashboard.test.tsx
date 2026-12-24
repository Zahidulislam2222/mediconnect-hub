// Batch 2 F-d: announcements use the priorities the staff service accepts; tasks keep their own list.
import type * as ApiModule from '@/lib/api';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import StaffDashboard from '@/pages/staff/StaffDashboard';
import tasksSource from '@/pages/staff/StaffTasks.tsx?raw';
import copy from '@/content/staff-dashboard.json';
import { controlLabels } from '@/lib/control-labels';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), toast: vi.fn() }));
vi.mock('aws-amplify/auth', () => ({ fetchUserAttributes: async () => ({ sub: 'staff-1' }), signOut: vi.fn() }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, post: mocks.post } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('offers and sends only priorities the service accepts, Normal by default', async () => {
  mocks.get.mockResolvedValue({ announcements: [{ announcementId: 'a', title: 'Fire drill', content: 'Now', priority: 'Critical', createdAt: '2026-12-23T00:00:00Z' }] });
  mocks.post.mockResolvedValue({});
  render(<MemoryRouter><StaffDashboard /></MemoryRouter>);
  expect(await screen.findByText('Critical')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /new|announcement/i }));
  const priority = screen.getByLabelText<HTMLSelectElement>(controlLabels.announcementPriority);
  expect([...priority.options].map(option => option.value)).toEqual(['Low', 'Normal', 'High', 'Critical']);
  fireEvent.change(screen.getByLabelText(controlLabels.announcementTitle), { target: { value: 'Title' } });
  fireEvent.change(screen.getByLabelText(controlLabels.announcementContent), { target: { value: 'Text' } });
  fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
  await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/announcements', { title: 'Title', content: 'Text', priority: 'Normal' }));
});
it('keeps the task priorities', () => { for (const value of ['Low', 'Medium', 'High', 'Urgent']) expect(tasksSource).toContain(`<SelectItem value="${value}">`); });
it('says that a list could not be loaded instead of showing it as empty, and loads it again', async () => {
  let down = true;
  mocks.get.mockImplementation(async (path: string) => {
    if (path.startsWith('/tasks')) { if (down) throw new Error('TEST_DOWN'); return { tasks: [{ taskId: 't', title: 'Restock room 2', status: 'OPEN', priority: 'High', dueDate: '2026-12-24' }] }; }
    return path.startsWith('/shifts') ? { shifts: [] } : { announcements: [] };
  });
  render(<MemoryRouter><StaffDashboard /></MemoryRouter>);
  expect(await screen.findByRole('alert')).toHaveTextContent(copy.tasksFailed);
  expect(screen.queryByText('No open tasks assigned to you.')).toBeNull();
  expect(screen.getAllByText(copy.unknown)).toHaveLength(2);
  // The lists that did load are really empty and say so.
  expect(screen.getByText('No shifts scheduled for today.')).toBeInTheDocument();
  expect(screen.getByText('No announcements at this time.')).toBeInTheDocument();
  down = false;
  fireEvent.click(screen.getByRole('button', { name: copy.retry }));
  expect(await screen.findByText('Restock room 2')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
});
