// Review R4: looking at the admin and staff portal must not move this browser to another region: the region decides which
// services are called and which emergency number is shown.
import type * as EnvModule from '@/config/env';
import type * as AmplifyAuthModule from 'aws-amplify/auth';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import AdminStaffAuth from '@/pages/AdminStaffAuth';
import { emergencyFailure } from '@/lib/emergency';

vi.mock('@/config/env', async importOriginal => ({ ...await importOriginal<typeof EnvModule>(), isStaticShowcaseBuild: false,
  publicEnv: (name: string) => name.includes('USER_POOL_ID') ? (name.endsWith('EU') ? 'eu-central-1_Test' : 'us-east-1_Test') : name }));
vi.mock('aws-amplify/auth', async importOriginal => ({ ...await importOriginal<typeof AmplifyAuthModule>(),
  getCurrentUser: async () => { throw new Error('TEST_NO_SESSION'); }, fetchAuthSession: async () => ({}), signOut: vi.fn() }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
afterEach(() => { cleanup(); localStorage.clear(); });

it.each([['US', 'EU', '911'], ['EU', 'US', '112']])('a %s patient who picks %s there and leaves keeps region and emergency number', async (own, other, number) => {
  localStorage.setItem('userRegion', own);
  const view = render(<MemoryRouter><AdminStaffAuth /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: other }));
  expect(localStorage.getItem('userRegion')).toBe(own);
  view.unmount();
  expect(localStorage.getItem('userRegion')).toBe(own);
  expect(emergencyFailure(null).description).toContain(number);
});
