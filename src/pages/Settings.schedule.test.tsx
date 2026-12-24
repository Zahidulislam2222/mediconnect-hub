// Batch 2 S4: working hours are saved with the doctor's time zone; without one the service stores UTC and patients are offered shifted times.
import type * as ApiModule from '@/lib/api';
import type * as SecureStorageModule from '@/lib/secure-storage';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Settings from '@/pages/Settings';
import { bookingSlots } from '@/lib/booking-availability';
import { scheduleContent } from '@/lib/time-zone';

const mocks = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
vi.mock('aws-amplify/auth', () => ({ getCurrentUser: async () => ({ userId: 'doctor-1' }), fetchAuthSession: async () => ({}), fetchUserAttributes: async () => ({}) }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, put: mocks.put } }));
vi.mock('@/lib/secure-storage', async importOriginal => ({ ...await importOriginal<typeof SecureStorageModule>(), getUser: () => ({ role: 'doctor', name: 'Dr. Test' }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

const ZONE = 'Asia/Dhaka';
async function open(timezone: string) {
  const original = Intl.DateTimeFormat.prototype.resolvedOptions;
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (this: Intl.DateTimeFormat) { return { ...original.call(this), timeZone: ZONE }; });
  mocks.put.mockResolvedValue({});
  mocks.get.mockImplementation(async (path: string) => path.endsWith('/schedule') ? { schedule: { Monday: '09:00-10:00' }, timezone }
    : path.endsWith('/calendar/status') ? { connected: false } : { name: 'Dr. Test', verificationStatus: 'APPROVED' });
  render(<MemoryRouter><Settings /></MemoryRouter>);
  return screen.findByRole('button', { name: 'Save Changes' });
}
afterEach(() => { cleanup(); vi.restoreAllMocks(); mocks.get.mockReset(); mocks.put.mockReset(); });

describe('working hours', () => {
  it('are saved with the browser\'s time zone, which the page names', async () => {
    const save = await open(ZONE);
    expect(document.body).toHaveTextContent(scheduleContent.note.replace('{minutes}', '30').replace('{zone}', ZONE));
    expect(document.body).not.toHaveTextContent('Your saved hours are in');
    fireEvent.click(save);
    await waitFor(() => expect(mocks.put).toHaveBeenCalledWith('/doctors/doctor-1/schedule', { schedule: expect.objectContaining({ Monday: '09:00-10:00', Sunday: 'OFF' }), timezone: ZONE }));
  });
  it('say so when the stored hours are in another zone', async () => {
    await open('UTC');
    expect(document.body).toHaveTextContent(scheduleContent.zoneChange.replace('{saved}', 'UTC').replace('{zone}', ZONE));
  });
  it('become the right moment for a patient: 09:00 in Dhaka is 03:00 UTC', () => {
    expect(bookingSlots('2026-12-28', ZONE, '09:00-10:00', [], Date.parse('2026-12-27T00:00:00Z')).map(slot => slot.start))
      .toEqual(['2026-12-28T03:00:00.000Z', '2026-12-28T03:30:00.000Z']);
  });
});
