/**
 * SubscriptionCheckout — Stripe payment + GDPR consent
 *
 * PCI-DSS: Card input is Stripe Elements iframe (never touches our DOM)
 * GDPR: Explicit consent checkboxes (not pre-checked)
 * Auto-renewal: Clear disclosure per FTC/EU/California requirements
 */

import React, { useEffect, useState, useRef } from 'react';
import { usePaymentLifetime } from '@/hooks/use-payment-lifetime';
import { Link } from 'react-router-dom';
import paymentCopy from '@/content/payment';
import membershipCopy from '@/content/membership';
import { isRejection, refusalSentence } from '@/lib/api';
import { doubtPayment, hasUnconfirmedPayment, planConfirmed } from '@/lib/unconfirmed-payment';
import { cardInputProblem } from '@/lib/card-input-error';
import { birthDateContent, birthDateSettingsLink } from '@/lib/birth-date';
import { CardElement, useStripe, useElements } from '@stripe/react-stripe-js';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Loader2, Lock, Shield } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { subscriptionApi, PLAN_DISPLAY, PlanId } from '@/lib/subscription';
import { useSubscription } from '@/context/SubscriptionContext';

interface SubscriptionCheckoutProps {
    planId: PlanId;
    isOpen: boolean;
    onClose: () => void;
}

const TERMS_VERSION = paymentCopy.termsVersion;
/** The service's code when the profile has no date of birth (protocol constant). */
const AGE_UNVERIFIED = 'AGE_UNVERIFIED';

export function SubscriptionCheckout({ planId, isOpen, onClose }: SubscriptionCheckoutProps) {
    const stripe = useStripe();
    const elements = useElements();
    const { toast } = useToast();
    const { refresh, paymentWentThrough, starting } = useSubscription();

    const [loading, setLoading] = useState(false);
    const submitting = useRef(false);
    const attemptLocked = useRef(false);
    const paymentAttempt = useRef<{ planId: PlanId; clientSecret: string } | null>(null);
    const [pendingConfirmation, setPendingConfirmation] = useState(false);
    const [refusal, setRefusal] = useState<{ text: string; birthDateMissing: boolean } | null>(null);
    const lifetime = usePaymentLifetime();
    const [consentBilling, setConsentBilling] = useState(false);
    const [consentData, setConsentData] = useState(false);
    const [consentRetention, setConsentRetention] = useState(false);

    // A payment from an earlier window went through meanwhile: this window must not take a second one. The window that pays closes itself.
    const paidElsewhere = Boolean(starting);
    useEffect(() => { if (paidElsewhere && !submitting.current) onClose(); }, [paidElsewhere, onClose]);

    const plan = PLAN_DISPLAY.find(p => p.id === planId);
    if (!plan) return null;

    const allConsented = consentBilling && consentData;
    const userRegion = localStorage.getItem('userRegion') || 'US';
    const isEU = userRegion === 'EU';

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        const signal = lifetime.current.signal;
        if (paidElsewhere || !stripe || !elements || !allConsented || submitting.current || attemptLocked.current || signal.aborted || (isEU && !consentRetention)) return;
        if (paymentAttempt.current && paymentAttempt.current.planId !== planId) return;
        const cardElement = elements.getElement(CardElement);
        if (!cardElement) return;
        submitting.current = true;

        setLoading(true);
        setRefusal(null);
        try {
            // Once mutation starts, uncertainty must not permit a new subscription.
            attemptLocked.current = true;
            setPendingConfirmation(true);
            if (!paymentAttempt.current) {
                const result = await subscriptionApi.create(planId as 'plus' | 'premium', TERMS_VERSION);
                if (signal.aborted) return;
                if (typeof result?.clientSecret !== 'string' || !result.clientSecret.trim()) {
                    throw new Error('MISSING_PAYMENT_ATTEMPT');
                }
                paymentAttempt.current = { planId, clientSecret: result.clientSecret };
            }

            // Step 2: Confirm payment with Stripe Elements
            const doubt = doubtPayment(planId, paymentAttempt.current.clientSecret);
            const { error, paymentIntent } = await stripe.confirmCardPayment(paymentAttempt.current.clientSecret, {
                payment_method: { card: cardElement },
            });

            const problem = cardInputProblem(error, paymentCopy.cardInvalidReason);
            const declined = error?.payment_intent?.status === 'requires_payment_method';
            // Definite answers, also when the window was left meanwhile.
            if (declined) doubt.unpaid();
            else if (problem) doubt.notCharged();
            else if (!error && paymentIntent?.status === 'succeeded') paymentWentThrough(planId);
            if (signal.aborted) return;
            if (problem) {
                attemptLocked.current = false;
                setPendingConfirmation(false);
                const description = hasUnconfirmedPayment() ? `${problem} ${paymentCopy.earlierUnknown}` : paymentCopy.cardInvalidTemplate.replace('{reason}', problem);
                toast({ title: paymentCopy.cardInvalidTitle, description, variant: 'destructive' });
                return;
            }
            if (error) {
                // A confirmed decline permits card correction on this same intent only.
                if (declined) {
                    attemptLocked.current = false;
                    setPendingConfirmation(false);
                }
                toast({
                    title: attemptLocked.current ? paymentCopy.unknownTitle : paymentCopy.failedTitle,
                    description: attemptLocked.current ? paymentCopy.unknownDescription
                        : hasUnconfirmedPayment() ? `${paymentCopy.failedDescription} ${paymentCopy.earlierUnknown}` : paymentCopy.failedDescription,
                    variant: 'destructive',
                });
                return;
            }

            if (paymentIntent?.status !== 'succeeded') {
                toast({ title: paymentCopy.subscriptionPendingTitle, description: paymentCopy.subscriptionPendingDescription });
                return;
            }
            const refreshed = await refresh(signal);
            if (signal.aborted) return;
            if (!refreshed) {
                // The payment is done and the page says so and keeps checking: nothing is left to do in this window.
                toast({ title: membershipCopy.startingTitle.replace('{plan}', plan.name), description: membershipCopy.startingDescription });
                onClose();
                return;
            }
            const active = refreshed.status === 'active' && refreshed.planId === planId;
            if (active) planConfirmed(planId);
            toast({ title: active ? paymentCopy.subscriptionActiveTitle : membershipCopy.startingTitle.replace('{plan}', plan.name),
                description: active ? paymentCopy.subscriptionActiveDescription : membershipCopy.startingDescription });
            if (!signal.aborted) onClose();
        } catch (err: any) {
            const refused = isRejection(err) && !paymentAttempt.current;
            if (signal.aborted) return;
            // Refused before any payment existed: nothing was started or charged, so the person may correct it and retry.
            if (refused) {
                attemptLocked.current = false;
                setPendingConfirmation(false);
                const reason = refusalSentence(err);
                const text = hasUnconfirmedPayment() ? [reason, paymentCopy.earlierUnknown].filter(Boolean).join(' ') : reason ?? paymentCopy.subscriptionRefusedDescription;
                setRefusal({ text, birthDateMissing: err.code === AGE_UNVERIFIED || err.serverReason === AGE_UNVERIFIED });
                toast({ title: paymentCopy.subscriptionRefusedTitle, description: text, variant: 'destructive' });
                return;
            }
            // Without an open payment no card was sent: only the start of the subscription is unknown.
            const noCardSent = !paymentAttempt.current;
            toast({
                title: noCardSent ? paymentCopy.subscriptionUnknownTitle : paymentCopy.unknownTitle,
                description: !noCardSent ? paymentCopy.unknownDescription
                    : hasUnconfirmedPayment() ? paymentCopy.earlierUnknown : paymentCopy.subscriptionUnknownDescription,
                variant: 'destructive',
            });
        } finally {
            submitting.current = false;
            if (!signal.aborted) setLoading(false);
        }
    };

    return (
        <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="sm:max-w-md rounded-2xl">
                <DialogHeader>
                    <DialogTitle className="font-display">Subscribe to {plan.name}</DialogTitle>
                    <DialogDescription>
                        ${plan.price}/month - {plan.discountPercent}% off every visit
                    </DialogDescription>
                </DialogHeader>

                {refusal && <div role="alert" className="space-y-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm">
                    <p>{refusal.text}</p>
                    {refusal.birthDateMissing && <Link to={birthDateSettingsLink} className="text-primary underline">{birthDateContent.addLink}</Link>}
                </div>}

                <form onSubmit={handleSubmit} className="space-y-4 mt-2">
                    {/* Stripe Card Element — PCI-DSS compliant iframe */}
                    <div className="border border-border rounded-xl p-3 bg-card">
                        <CardElement options={{
                            style: {
                                base: {
                                    fontSize: '16px',
                                    color: '#1a1a1a',
                                    '::placeholder': { color: '#9ca3af' },
                                },
                            },
                            hidePostalCode: true,
                        }} />
                    </div>

                    {/* GDPR Consent — explicit, not pre-checked */}
                    <div className="space-y-3 text-sm">
                        <label className="flex items-start gap-2 cursor-pointer">
                            <Checkbox
                                checked={consentBilling}
                                onCheckedChange={(v) => setConsentBilling(v === true)}
                                className="mt-0.5"
                            />
                            <span className="text-muted-foreground leading-tight">
                                I agree to the <a href={paymentCopy.termsPath} className="text-primary underline" target="_blank">Subscription Terms</a> and
                                authorize MediConnect to charge <strong>${plan.price}/month</strong> to my payment method.
                                This is a recurring charge that renews automatically until cancelled.
                                I can cancel at any time from Settings.
                            </span>
                        </label>

                        <label className="flex items-start gap-2 cursor-pointer">
                            <Checkbox
                                checked={consentData}
                                onCheckedChange={(v) => setConsentData(v === true)}
                                className="mt-0.5"
                            />
                            <span className="text-muted-foreground leading-tight">
                                I consent to MediConnect processing my billing data for subscription management,
                                as described in the <a href={paymentCopy.privacyPath} className="text-primary underline" target="_blank">Privacy Policy</a>.
                            </span>
                        </label>

                        {isEU && (
                            <label className="flex items-start gap-2 cursor-pointer">
                                <Checkbox
                                    checked={consentRetention}
                                    onCheckedChange={(v) => setConsentRetention(v === true)}
                                    className="mt-0.5"
                                />
                                <span className="text-muted-foreground leading-tight">
                                    {paymentCopy.retentionDisclosure}
                                </span>
                            </label>
                        )}
                    </div>

                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <Shield className="h-3.5 w-3.5" />
                        <span>{paymentCopy.cardPrivacy}</span>
                    </div>

                    <Button
                        type="submit"
                        className="w-full rounded-xl bg-accent text-accent-foreground"
                        disabled={loading || pendingConfirmation || !stripe || !allConsented || (isEU && !consentRetention)}
                    >
                        {pendingConfirmation && !loading ? (paymentAttempt.current ? paymentCopy.subscriptionPendingTitle : paymentCopy.subscriptionUnknownTitle) : loading ? (
                            <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Processing...</>
                        ) : (
                            <><Lock className="mr-2 h-4 w-4" /> Subscribe - ${plan.price}/month</>
                        )}
                    </Button>
                </form>
            </DialogContent>
        </Dialog>
    );
}
