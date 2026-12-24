import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it } from 'vitest';
import { IdentityCheckNotice } from '@/components/layout/IdentityCheckNotice';
import copy from '@/content/identity-check.json';
import { clearUser, setUser } from '@/lib/secure-storage';

afterEach(() => { cleanup(); clearUser(); });
const show = (role: string, user: object) => { setUser({ id: 'u', role, ...user }); render(<MemoryRouter><IdentityCheckNotice userRole={role} /></MemoryRouter>); };
it.each(['patient', 'doctor'] as const)('names the reason to a %s without the check and leads to it', role => {
  show(role, { isIdentityVerified: false });
  expect(screen.getByRole('region', { name: copy.title })).toHaveTextContent(copy[role]);
  expect(screen.getByRole('link', { name: copy.action })).toHaveAttribute('href', '/auth');
});
it.each([
  ['patient', { isIdentityVerified: true }], ['patient', { isIdentityVerified: false, identityStatus: 'VERIFIED' }], ['patient', {}],
  ['doctor', { isIdentityVerified: false, verificationStatus: 'APPROVED' }], ['staff', { isIdentityVerified: false }],
])('says nothing to a %s with %o', (role, user) => { show(role, user); expect(screen.queryByRole('region')).toBeNull(); });
