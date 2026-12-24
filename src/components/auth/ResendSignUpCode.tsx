import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { requestNewSignUpCode } from '@/lib/resend-sign-up-code';
import { signUpContent as copy, signUpPolicy } from '@/lib/sign-up-policy';

/** Sends another confirmation code, at most once per cool-down. The answer never tells whether the account exists. */
export function ResendSignUpCode({ email }: { email: string }) {
  const [sending, setSending] = useState(false);
  const [wait, setWait] = useState(0);
  const [result, setResult] = useState<'requested' | 'failed' | null>(null);
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait(seconds => seconds - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  const send = async () => {
    if (busy.current || wait > 0) return;
    busy.current = true; setSending(true); setResult(null);
    try {
      await requestNewSignUpCode(email);
      if (mounted.current) { setResult('requested'); setWait(signUpPolicy.resendCodeCooldownSeconds); }
    } catch { if (mounted.current) setResult('failed'); }
    finally { busy.current = false; if (mounted.current) setSending(false); }
  };

  return (
    <div className="space-y-2 text-center text-sm">
      {/* aria-disabled, not disabled: the keyboard focus stays on the button while it waits. */}
      <Button type="button" variant="link" onClick={() => void send()} aria-disabled={sending || wait > 0}
        className={sending || wait > 0 ? 'cursor-not-allowed whitespace-normal text-muted-foreground no-underline hover:no-underline' : 'whitespace-normal'}>
        {sending ? copy.resendingCode : wait > 0 ? copy.resendCodeWait.replace('{seconds}', String(wait)) : copy.resendCode}
      </Button>
      <p role="status" className="text-muted-foreground">{result === 'requested' ? copy.codeRequested : ''}</p>
      {result === 'failed' && <p role="alert" className="text-destructive">{copy.codeRequestFailed}</p>}
    </div>
  );
}
