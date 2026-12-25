import { useEffect, useRef, useState } from 'react';
import { CardElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import paymentCopy from '@/content/payment';
import { useSubscription } from '@/context/SubscriptionContext';
import { usePaymentLifetime } from '@/hooks/use-payment-lifetime';
import { isRejection, refusalSentence } from '@/lib/api';
import { doubtPayment, hasUnconfirmedPayment, openPaymentIs, planConfirmed, type PaymentDoubt } from '@/lib/unconfirmed-payment';
import { cardInputProblem } from '@/lib/card-input-error';
import { describePlanChange, planChangeContent as copy, requestPlanChange } from '@/lib/plan-change';
import type { PlanId } from '@/lib/subscription';

/** review = nothing sent; card = the saved card failed and this change can be paid here; done = nothing more to do here. */
type Step = 'review' | 'card' | 'done';

/** Changes the plan of an active member. It never starts a second subscription and sends one request per confirmation. */
export function PlanChangeDialog({ planId, onClose }: { planId: PlanId; onClose: () => void }) {
  const stripe = useStripe();
  const elements = useElements();
  const lifetime = usePaymentLifetime();
  const { subscription, refresh, changeAccepted, starting } = useSubscription();
  // Fixed when opened: the texts must keep describing the change that was agreed to, also after the plan has changed.
  const [change] = useState(() => describePlanChange(subscription?.planId ?? 'free', planId, subscription?.cycleEnd));
  const [step, setStep] = useState<Step>('review');
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const sending = useRef(false);
  const secret = useRef<string>();
  // The doubt about the request that is running, until a definite answer.
  const doubt = useRef<PaymentDoubt>();
  // An earlier window's change was accepted meanwhile: this one must not ask for it again.
  const acceptedElsewhere = Boolean(starting);
  useEffect(() => { if (acceptedElsewhere && step !== 'done' && !sending.current) onClose(); }, [acceptedElsewhere, step, onClose]);
  // The new plan started while the last message was still open.
  const runs = Boolean(change) && subscription?.status === 'active' && subscription.planId === change?.planId;
  useEffect(() => { if (runs && step === 'done' && change) setMessage(change.say('changed')); }, [runs, step, change]);
  if (!change) return null;
  const { say } = change;

  const settle = async (signal: AbortSignal) => {
    const now = await refresh(signal);
    if (signal.aborted) return;
    const changed = Boolean(now && now.status === 'active' && now.planId === change.planId);
    if (changed) planConfirmed(change.planId);
    setMessage(say(changed ? 'changed' : 'requested'));
    setStep('done');
  };
  const run = async (action: (signal: AbortSignal) => Promise<void>) => {
    const signal = lifetime.current.signal;
    if (sending.current || signal.aborted) return;
    sending.current = true;
    setBusy(true);
    setMessage('');
    try {
      await action(signal);
    } catch (error) {
      const refused = step === 'review' && isRejection(error);
      if (refused) doubt.current?.notCharged();
      if (signal.aborted) return;
      if (refused) {
        const reason = refusalSentence(error);
        setMessage(hasUnconfirmedPayment() ? [reason, paymentCopy.earlierUnknown].filter(Boolean).join(' ') : reason ?? copy.refused);
        return;
      }
      // The provider may have charged: offer no second try, and read what the service knows now.
      setMessage(copy.unknown);
      setStep('done');
      await refresh(signal);
    } finally {
      sending.current = false;
      if (!signal.aborted) setBusy(false);
    }
  };
  const send = () => run(async signal => {
    if (!agreed) return;
    // The saved card is charged by this request.
    doubt.current = doubtPayment(change.planId);
    const answer = await requestPlanChange(change.planId);
    if (answer.status === 'payment_required') doubt.current.notCharged(); // The saved card was not charged.
    if (answer.clientSecret) openPaymentIs(change.planId, answer.clientSecret);
    // Also when the window was left meanwhile: the page waits for the new plan and offers no second change.
    if (answer.status === 'processing') changeAccepted(change.planId);
    if (signal.aborted) return;
    if (answer.status === 'processing') return settle(signal);
    secret.current = answer.clientSecret;
    // An earlier attempt may have been paid after all, so nothing may sound as if it had failed.
    if (hasUnconfirmedPayment()) setMessage(answer.clientSecret ? say('cardNeededUnconfirmed') : paymentCopy.earlierUnknown);
    else setMessage(say(answer.clientSecret ? 'cardNeeded' : 'payInBilling'));
    setStep(answer.clientSecret ? 'card' : 'done');
  });
  const pay = () => run(async signal => {
    const card = elements?.getElement(CardElement);
    if (!stripe || !card || !secret.current) return;
    doubt.current = doubtPayment(change.planId, secret.current);
    const { error, paymentIntent } = await stripe.confirmCardPayment(secret.current, { payment_method: { card } });
    const problem = cardInputProblem(error, copy.cardInvalidReason);
    const declined = error?.payment_intent?.status === 'requires_payment_method';
    if (declined) doubt.current.unpaid();
    else if (problem) doubt.current.notCharged();
    else if (!error && paymentIntent?.status === 'succeeded') changeAccepted(change.planId);
    if (signal.aborted) return;
    if (problem) {
      setMessage(hasUnconfirmedPayment() ? `${problem} ${paymentCopy.earlierUnknown}` : copy.cardInvalid.replace('{reason}', problem));
      return;
    }
    if (declined) {
      setMessage(hasUnconfirmedPayment() ? `${say('cardDeclined')} ${paymentCopy.earlierUnknown}` : say('cardDeclined'));
      return;
    }
    if (error || paymentIntent?.status !== 'succeeded') throw new Error('PLAN_CHANGE_PAYMENT_UNCONFIRMED');
    await settle(signal);
  });

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
      <DialogContent className="sm:max-w-md rounded-2xl">
        <DialogHeader>
          <DialogTitle className="font-display">{say('title')}</DialogTitle>
          <DialogDescription>{say('description')}</DialogDescription>
        </DialogHeader>
        <p role="status" className={message ? 'rounded-xl border border-border bg-muted p-3 text-sm' : 'sr-only'}>{message}</p>
        {step === 'review' && <>
          <section aria-labelledby="plan-change-charges" className="space-y-2 text-sm">
            <h3 id="plan-change-charges" className="font-semibold">{copy.whatHappens}</h3>
            <ul className="list-disc space-y-2 pl-5 text-muted-foreground">{change.charges.map(line => <li key={line}>{line}</li>)}</ul>
          </section>
          <label className="flex items-start gap-2 text-sm">
            <Checkbox checked={agreed} disabled={busy} onCheckedChange={value => setAgreed(value === true)} className="mt-0.5" />
            <span>{say('consent')}</span>
          </label>
          <a href={paymentCopy.termsPath} target="_blank" rel="noopener noreferrer" className="text-sm text-primary underline">{copy.termsLink}</a>
        </>}
        {step === 'card' && <div className="rounded-xl border border-border bg-card p-3"><CardElement options={{ hidePostalCode: true }} /></div>}
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" className="rounded-xl" disabled={busy} onClick={onClose}>{step === 'done' ? copy.close : say('keep')}</Button>
          {step !== 'done' && <Button className="rounded-xl" disabled={busy || (step === 'review' ? !agreed : !stripe)}
            onClick={step === 'review' ? send : pay}>
            {busy && <Loader2 aria-hidden="true" className="mr-2 h-4 w-4 animate-spin" />}
            {busy ? copy.working : step === 'review' ? say('confirm') : copy.payAndChange}
          </Button>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
