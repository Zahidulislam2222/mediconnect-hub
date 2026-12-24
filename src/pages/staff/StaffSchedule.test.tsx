// Batch 3 G5 (D-23): a shift time names one moment, not a clock reading without a zone.
import type * as ApiModule from '@/lib/api';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import StaffSchedule from '@/pages/staff/StaffSchedule';
import { labelFor } from '@/lib/control-labels';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), toast: vi.fn() }));
vi.mock('aws-amplify/auth', () => ({ fetchUserAttributes: async () => ({ sub: 'staff-1' }), signOut: vi.fn() }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, post: mocks.post, put: mocks.put } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const zoned = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

it('sends a new shift with its time zone', async () => {
  mocks.get.mockResolvedValue({ shifts: [] });
  mocks.post.mockResolvedValue({});
  render(<MemoryRouter><StaffSchedule /></MemoryRouter>);
  fireEvent.click((await screen.findAllByRole('button', { name: /Create Shift/ }))[0]);
  fireEvent.change(screen.getByLabelText('Start Time'), { target: { value: '2026-12-23T16:04' } });
  fireEvent.change(screen.getByLabelText('End Time'), { target: { value: '2026-12-23T20:04' } });
  fireEvent.change(screen.getByLabelText('Department'), { target: { value: 'Ward' } });
  fireEvent.click(screen.getAllByRole('button', { name: /Create Shift/ }).at(-1)!);
  await waitFor(() => expect(mocks.post).toHaveBeenCalled());
  const sent = mocks.post.mock.calls[0][1];
  expect(sent.startTime).toMatch(zoned);
  expect(sent.endTime).toMatch(zoned);
  expect(sent.startTime).toBe(new Date('2026-12-23T16:04').toISOString());
});
it('adds the zone to an older shift when it is saved again', async () => {
  const shift = { shiftId: 's1', staffId: 'staff-1', status: 'SCHEDULED', startTime: '2026-12-23T16:04', endTime: '2026-12-23T20:04', department: 'Ward', role: 'Nurse' };
  mocks.get.mockResolvedValue({ shifts: [shift] });
  mocks.put.mockResolvedValue({});
  render(<MemoryRouter><StaffSchedule /></MemoryRouter>);
  const start = new Date(shift.startTime);
  fireEvent.click(await screen.findByRole('button', { name: labelFor('editShift', `${start.toLocaleDateString()} ${start.toLocaleTimeString()}`) }));
  fireEvent.click(screen.getByRole('button', { name: 'Update Shift' }));
  await waitFor(() => expect(mocks.put).toHaveBeenCalledWith('/shifts', expect.objectContaining({ startTime: start.toISOString(), endTime: expect.stringMatching(zoned) })));
});
