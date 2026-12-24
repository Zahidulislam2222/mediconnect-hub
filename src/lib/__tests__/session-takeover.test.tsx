// Third review N1: tab 1 still holds person A in memory, and the session now belongs to person B, who signed in in tab 2.
import type * as AmplifyAuthModule from 'aws-amplify/auth';
import type * as ApiModule from '@/lib/api';
import type * as EnvModule from '@/config/env';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { cleanup, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Auth from '@/pages/Auth';
import HealthRecords from '@/pages/HealthRecords';
import { clearAllSensitive, getUser, setUser } from '@/lib/secure-storage';
import { noteUnconfirmedBooking, unconfirmedBooking } from '@/lib/unconfirmed-booking';

const mocks = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('aws-amplify/auth', async importOriginal => ({ ...await importOriginal<typeof AmplifyAuthModule>(), signOut: vi.fn(),
  getCurrentUser: async () => ({ userId: 'patient-b' }),
  fetchAuthSession: async () => ({ tokens: { idToken: { toString: () => 'test-token', payload: { sub: 'patient-b', email: 'b@example.test', name: 'Person B', 'cognito:groups': ['patient'] } } } }) }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, post: vi.fn(async () => []) } }));
vi.mock('@/config/env', async importOriginal => ({ ...await importOriginal<typeof EnvModule>(), isStaticShowcaseBuild: false,
  publicEnv: (name: string) => name.includes('USER_POOL_ID') ? 'us-east-1_Test' : name }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

const inDoubt = (patientId: string) => noteUnconfirmedBooking({ patientId, doctorId: 'doctor-1', doctorName: 'Dr. Private', start: '2027-01-04T09:00:00Z' });
beforeEach(() => { mocks.get.mockImplementation(async (url: string) => url.startsWith('/patients/') ? { patientId: 'patient-b', name: 'Person B', role: 'patient', isIdentityVerified: true } : []); });
afterEach(() => { cleanup(); clearAllSensitive(); localStorage.clear(); vi.clearAllMocks(); });
const visit = (at: string, page: React.ReactNode) => render(<MemoryRouter initialEntries={[at]}>{page}</MemoryRouter>);

it('the sign-in page forgets person A before it takes over the session of person B', async () => {
  setUser({ id: 'patient-a', patientId: 'patient-a', role: 'patient', name: 'Person A', phone: 'private-a' }); inDoubt('patient-a');
  visit('/auth', <Auth />);
  await waitFor(() => expect(getUser()?.patientId).toBe('patient-b'));
  expect(getUser()).toMatchObject({ id: 'patient-b', name: 'Person B' });
  expect(unconfirmedBooking()).toBeNull();
});
it('the sign-in page keeps the data of the same person', async () => {
  setUser({ id: 'patient-b', role: 'patient', name: 'Old name' }); inDoubt('patient-b');
  visit('/auth', <Auth />);
  await waitFor(() => expect(getUser()?.name).toBe('Person B'));
  expect(unconfirmedBooking()).not.toBeNull();
});
it('a page that reads the profile of person B does not mix it into the data of person A', async () => {
  setUser({ id: 'patient-a', role: 'patient', name: 'Person A', phone: 'private-a' }); inDoubt('patient-a');
  visit('/healthRecords', <HealthRecords />);
  await waitFor(() => expect(unconfirmedBooking()).toBeNull());
  expect(JSON.stringify(getUser())).not.toContain('private-a');
});
it('only one place stores who is signed in', () => {
  const root = path.resolve('src');
  const storing = (readdirSync(root, { recursive: true }) as string[]).filter(file => /\.tsx?$/.test(file) && !/\.test\./.test(file))
    .filter(file => /import \{[^}]*\bsetUser\b[^}]*\} from ['"]@\/lib\/secure-storage['"]/.test(readFileSync(path.join(root, file), 'utf8')));
  expect(storing.map(file => file.replace(/\\/g, '/'))).toEqual(['lib/signed-in-person.ts']);
});
