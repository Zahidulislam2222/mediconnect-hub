// A deployment whose user pools take no public registration must not offer a form that can only fail.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { LoginCard } from '@/components/auth/LoginCard';
import { signUpContent } from '@/lib/sign-up-policy';

const mocks = vi.hoisted(() => ({ signUp: vi.fn() }));
vi.mock('@/config/env', () => ({ signUpSetting: mocks.signUp }));
afterEach(cleanup);
const show = () => {
  const setAuthStep = vi.fn();
  render(<MemoryRouter><LoginCard userType="patient" setUserType={vi.fn()} selectedRegion="US" setSelectedRegion={vi.fn()} email="" setEmail={vi.fn()} password="" setPassword={vi.fn()} loading={false} handleLogin={vi.fn()} setAuthStep={setAuthStep} /></MemoryRouter>);
  return setAuthStep;
};
it('offers registration when it is open', () => {
  mocks.signUp.mockReturnValue('open'); const setAuthStep = show();
  fireEvent.click(screen.getByRole('button', { name: 'Create one now' })); expect(setAuthStep).toHaveBeenCalledWith('signup');
  expect(screen.queryByText(signUpContent.byInvitation)).toBeNull();
});
it('says that accounts are by invitation, with a way to ask, when it is closed', () => {
  mocks.signUp.mockReturnValue('closed'); show();
  expect(screen.queryByRole('button', { name: 'Create one now' })).toBeNull();
  expect(screen.getByText(signUpContent.byInvitation, { exact: false })).toBeVisible();
  expect(screen.getByRole('link', { name: signUpContent.askForInvitation })).toHaveAttribute('href', '/contact');
});
