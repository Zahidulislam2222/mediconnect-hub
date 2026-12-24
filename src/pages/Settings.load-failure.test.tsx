// Review R2: a section that could not be loaded is never shown as empty and never sent back.
import type * as ApiModule from '@/lib/api';
import type * as SecureStorageModule from '@/lib/secure-storage';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Settings from '@/pages/Settings';
import { controlLabels } from '@/lib/control-labels';
import lists from '@/content/list-failures.json';

const mocks = vi.hoisted(() => ({ role: 'doctor', down: [] as string[], get: vi.fn(), put: vi.fn(), toast: vi.fn() }));
vi.mock('aws-amplify/auth', () => ({ getCurrentUser: async () => ({ userId: 'user-1' }), fetchAuthSession: async () => ({}), fetchUserAttributes: async () => ({}), signOut: vi.fn() }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, put: mocks.put } }));
vi.mock('@/lib/secure-storage', async importOriginal => ({ ...await importOriginal<typeof SecureStorageModule>(), getUser: () => ({ role: mocks.role, name: 'Test Person' }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

const PROFILE = { name: 'Test Person', phone: '+15550100', address: '1 Test Street', bio: 'Test bio' };
beforeEach(() => {
  mocks.role = 'doctor'; mocks.down = []; vi.spyOn(console, 'error').mockImplementation(() => undefined);
  mocks.put.mockResolvedValue({});
  mocks.get.mockImplementation(async (path: string) => {
    if (mocks.down.some(end => path.endsWith(end))) throw new Error('API Error: 503');
    return path.endsWith('/schedule') ? { schedule: { Monday: '09:00-10:00' }, timezone: 'UTC' } : path.endsWith('/status') ? { connected: false } : PROFILE;
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); mocks.get.mockReset(); mocks.put.mockReset(); mocks.toast.mockReset(); });
const open = () => render(<MemoryRouter><Settings /></MemoryRouter>);
const save = () => screen.findByRole('button', { name: 'Save Changes' });
const paths = () => mocks.put.mock.calls.map(([path]) => path);

it('does not send working hours that were not loaded, and can load them again', async () => {
  mocks.down = ['/schedule']; open();
  fireEvent.click(await save());
  await waitFor(() => expect(paths()).toEqual(['/doctors/user-1']));
  expect(await screen.findByRole('alert')).toHaveTextContent(lists.workingHours);
  mocks.down = []; mocks.put.mockClear();
  await waitFor(() => expect(screen.getByRole('button', { name: lists.retry })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: lists.retry }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  fireEvent.click(await save());
  await waitFor(() => expect(mocks.put).toHaveBeenCalledWith('/doctors/user-1/schedule', expect.objectContaining({ schedule: expect.objectContaining({ Monday: '09:00-10:00' }) })));
});
it('keeps the hours usable when only the calendar status fails', async () => {
  mocks.down = ['/calendar/status']; open();
  fireEvent.click(await save());
  await waitFor(() => expect(paths()).toContain('/doctors/user-1/schedule'));
});
it.each([['doctor', '/doctors/user-1'], ['patient', '/patients/user-1']])('never sends an empty phone and address of a %s whose profile was not loaded', async (role, path) => {
  mocks.role = role; mocks.down = [path]; open();
  expect(await screen.findByRole('alert')).toHaveTextContent(lists.profile);
  const button = await save();
  expect(button).toBeDisabled(); fireEvent.click(button);
  expect(mocks.put).not.toHaveBeenCalled();
  mocks.down = []; fireEvent.click(screen.getByRole('button', { name: lists.retry }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  fireEvent.click(await save());
  await waitFor(() => expect(mocks.put).toHaveBeenCalledWith(path, expect.objectContaining({ phone: PROFILE.phone, address: PROFILE.address })));
});
const sent = async (path: string) => { await waitFor(() => expect(paths()).toContain(path)); return mocks.put.mock.calls.find(([called]) => called === path)![1]; };
it('does not save choices a patient never made', async () => {
  mocks.role = 'patient'; open();
  fireEvent.click(await save());
  expect(await sent('/patients/user-1')).not.toHaveProperty('preferences');
});
it.each([['nothing was chosen before', undefined, { sms: false }], ['with earlier choices', { email: false, sms: true, promotional: true }, { email: false, sms: false, promotional: true }]])(
  'saves only the choice that was changed, when %s', async (_name, stored, expected) => {
  mocks.role = 'patient';
  const normal = mocks.get.getMockImplementation()!;
  mocks.get.mockImplementation(async (path: string) => path === '/patients/user-1' ? { ...PROFILE, preferences: stored } : normal(path));
  open(); await save();
  fireEvent.click(screen.getByRole('switch', { name: controlLabels.smsAlerts }));
  fireEvent.click(await save());
  expect((await sent('/patients/user-1')).preferences).toEqual(expected);
});
it('does not turn a missing specialization into General Practice', async () => {
  open(); fireEvent.click(await save());
  expect(await sent('/doctors/user-1')).not.toHaveProperty('specialization');
  expect(screen.queryByDisplayValue('General Practice')).toBeNull();
});
it('keeps a stored specialization and can clear a stored text', async () => {
  const normal = mocks.get.getMockImplementation()!;
  mocks.get.mockImplementation(async (path: string) => path === '/doctors/user-1' ? { ...PROFILE, specialization: 'Cardiology' } : normal(path));
  open(); await save();
  fireEvent.change(screen.getByDisplayValue('Test bio'), { target: { value: '' } });
  fireEvent.click(await save());
  expect(await sent('/doctors/user-1')).toMatchObject({ specialization: 'Cardiology', bio: '' });
});
it('does not say that changes were discarded when the saved values could not be read', async () => {
  mocks.role = 'patient'; open(); await save();
  mocks.down = ['/patients/user-1'];
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(lists.profile);
  expect(mocks.toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: 'Changes Discarded' }));
});
