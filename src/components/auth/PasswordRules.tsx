import { passwordRules, signUpContent } from '@/lib/sign-up-policy';

/** The password rules, from the same definition the forms check against. */
export const PasswordRules = ({ id }: { id: string }) => (
  <div id={id} className="mt-1 text-xs text-muted-foreground">
    <p>{signUpContent.passwordIntro}</p>
    <ul className="list-disc pl-4">{passwordRules.map(rule => <li key={rule}>{rule}</li>)}</ul>
  </div>
);
