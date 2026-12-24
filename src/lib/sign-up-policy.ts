import { z } from 'zod';
import { signUpSetting } from '@/config/env';
import policySource from '@/config/sign-up-policy.json';
import contentSource from '@/content/sign-up.json';

const text = z.string().trim().min(1);
/** The rules of the Cognito user pools (infrastructure repository, modules/aws/cognito). Keep both the same. */
export const signUpPolicy = z.object({
  password: z.object({ minLength: z.number().int().min(6).max(99), uppercase: z.boolean(), lowercase: z.boolean(), number: z.boolean(), symbol: z.boolean() }).strict(),
  resendCodeCooldownSeconds: z.number().int().positive(),
}).strict().parse(policySource);
export const signUpContent = z.object({
  byInvitation: text, askForInvitation: text,
  firstPasswordTitle: text, firstPasswordDescription: text, firstPasswordLabel: text, firstPasswordSubmit: text,
  firstPasswordFailedTitle: text, firstPasswordFailedDescription: text, unknownStepTitle: text, unknownStepDescription: text,
  passwordIntro: text, passwordRules: z.object({ minLength: text.includes('{count}'), uppercase: text, lowercase: text, number: text, symbol: text }).strict(),
  passwordRejectedTitle: text, passwordRejectedDescription: text.includes('{rules}'),
  codeLabel: text, resendCode: text, resendingCode: text, resendCodeWait: text.includes('{seconds}'), codeRequested: text, codeRequestFailed: text,
}).strict().parse(contentSource);

/** False when the user pools of this deployment take no public registrations, so no form is offered that must fail. */
export const signUpOpen = (): boolean => signUpSetting() === 'open';

type Rule = keyof typeof signUpPolicy.password;
/** The characters Cognito counts as symbols (service constant). */
const SYMBOL = /[\^$*.[\]{}()?\-"!@#%&/\\,><':;|_~`+=]/;
const passes: Record<Rule, (password: string) => boolean> = {
  minLength: password => password.length >= signUpPolicy.password.minLength,
  uppercase: password => /[A-Z]/.test(password),
  lowercase: password => /[a-z]/.test(password),
  number: password => /[0-9]/.test(password),
  symbol: password => SYMBOL.test(password),
};
const enforced = (Object.keys(passes) as Rule[]).filter(rule => signUpPolicy.password[rule]);
const describe = (rule: Rule) => signUpContent.passwordRules[rule].replace('{count}', String(signUpPolicy.password.minLength));

/** Every enforced rule in words, for the hint. */
export const passwordRules: readonly string[] = enforced.map(describe);
/** The rules a password still breaks, in words; empty when it is acceptable. */
export const missingPasswordRules = (password: string): string[] => enforced.filter(rule => !passes[rule](password)).map(describe);
