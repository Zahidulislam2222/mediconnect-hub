// Batch 2 C and D: one definition of the password rules, and a new confirmation code that never reveals an account.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PasswordRules } from '@/components/auth/PasswordRules';
import { ResendSignUpCode } from '@/components/auth/ResendSignUpCode';
import { missingPasswordRules, passwordRules, signUpContent as copy, signUpPolicy } from '@/lib/sign-up-policy';

const mocks = vi.hoisted(() => ({ resend: vi.fn() }));
vi.mock('aws-amplify/auth', () => ({ resendSignUpCode: mocks.resend }));
const rule = copy.passwordRules;

describe('password rules', () => {
  it('lists every rule the sign-in pool enforces', () => {
    render(<PasswordRules id="rules" />);
    expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['at least 8 characters', rule.uppercase, rule.lowercase, rule.number, rule.symbol]);
    expect(passwordRules).toHaveLength(5);
  });
  it.each([['Abcdef1!', []], ['Abcde1!', ['at least 8 characters']], ['abcdef1!', [rule.uppercase]], ['ABCDEF1!', [rule.lowercase]],
    ['Abcdefg!', [rule.number]], ['Abcdefg1', [rule.symbol]], ['Abcdefg1é', [rule.symbol]], ['', ['at least 8 characters', rule.uppercase, rule.lowercase, rule.number, rule.symbol]],
  ])('%s misses %o', (password, missing) => { expect(missingPasswordRules(password)).toEqual(missing); });
});

describe('a new confirmation code', () => {
  beforeEach(() => { vi.useFakeTimers(); mocks.resend.mockReset(); mocks.resend.mockResolvedValue({}); });
  afterEach(() => { cleanup(); vi.useRealTimers(); });
  const press = async () => { await act(async () => { fireEvent.click(screen.getByRole('button')); }); };

  it('is sent once per cool-down', async () => {
    render(<ResendSignUpCode email="new@example.test" />);
    await press(); await press();
    expect(mocks.resend).toHaveBeenCalledExactlyOnceWith({ username: 'new@example.test' });
    expect(screen.getByRole('status')).toHaveTextContent(copy.codeRequested);
    expect(screen.getByRole('button')).toHaveAttribute('aria-disabled', 'true');
    for (let second = 0; second < signUpPolicy.resendCodeCooldownSeconds; second++) await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(screen.getByRole('button', { name: copy.resendCode })).toHaveAttribute('aria-disabled', 'false');
    await press(); expect(mocks.resend).toHaveBeenCalledTimes(2);
  });
  it.each(['UserNotFoundException', 'InvalidParameterException', 'NotAuthorizedException', 'LimitExceededException', 'CodeDeliveryFailureException'])(
    'gives the same answer when the service says %s', async name => {
      mocks.resend.mockRejectedValue(Object.assign(new Error('User does not exist.'), { name }));
      render(<ResendSignUpCode email="unknown@example.test" />); await press();
      expect(screen.getByRole('status')).toHaveTextContent(copy.codeRequested);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(document.body.textContent).not.toContain('does not exist');
    });
  it('reports a request that failed and allows another try at once', async () => {
    mocks.resend.mockRejectedValueOnce(Object.assign(new Error('A network error'), { name: 'NetworkError' }));
    render(<ResendSignUpCode email="new@example.test" />); await press();
    expect(screen.getByRole('alert')).toHaveTextContent(copy.codeRequestFailed);
    await press(); expect(screen.getByRole('status')).toHaveTextContent(copy.codeRequested);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
