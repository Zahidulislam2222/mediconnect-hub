/**
 * Subscription Page — Plan selection and checkout
 *
 * Shows 3 plan cards (Free/Plus/Premium) with Stripe checkout dialog.
 * Includes GDPR consent, auto-renewal disclosure, and subscription management.
 */

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useSignOut } from '@/hooks/use-sign-out';
import { Elements } from '@stripe/react-stripe-js';
import type { Stripe } from '@stripe/stripe-js';
import { getPaymentClient } from '@/lib/payment-client';
import paymentCopy from '@/content/payment';
import { usePaymentLifetime } from '@/hooks/use-payment-lifetime';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Loader2, ExternalLink, Crown, AlertTriangle } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { useSubscription } from '@/context/SubscriptionContext';
import { PlanCard } from '@/components/subscription/PlanCard';
import { PlanChangeDialog } from '@/components/subscription/PlanChangeDialog';
import { SubscriptionCheckout } from '@/components/subscription/SubscriptionCheckout';
import { PLAN_DISPLAY, PlanId, subscriptionApi } from '@/lib/subscription';
import { planChangeBlocked } from '@/lib/plan-change';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { getUser } from '@/lib/secure-storage';
import membershipCopy from '@/content/membership';


export default function Subscription() {
    const [stripe, setStripe] = useState<Stripe | null>(null);
    const { subscription, isLoading, error, refresh, isSubscribed, planName, starting, checkAgain } = useSubscription();
    const user = getUser<{ name?: string; avatar?: string }>();
    // Without a confirmed status a purchase could duplicate an existing subscription, so plan changes wait for it.
    const statusUnknown = Boolean(error);
    // Only a plan that runs, or ran until its last payment failed, is the person's plan. One whose first payment never
    // succeeded has not started, and an ended one is over: both can be bought.
    const status = subscription?.status;
    // Paid a moment ago and not confirmed yet: the plan is starting, not unpaid.
    const waitingFor = starting?.planId;
    const unpaid = status === 'incomplete' && !waitingFor;
    // While a first payment is awaited, a failed payment can be the old one. A member's plan change starts from a paid plan, so there it is new.
    const pastDue = status === 'past_due' && (!waitingFor || Boolean(starting?.change));
    const currentPlanId = !subscription ? undefined : status === 'incomplete' || status === 'cancelled' ? 'free' : subscription.planId;
    const changeBlocked = planChangeBlocked(subscription);
    const { toast } = useToast();
    // Decided when a plan is chosen: a member changes the running plan, anyone else buys one.
    const [changing, setChanging] = useState(false);
    const [selectedPlan, setSelectedPlan] = useState<PlanId | null>(null);
    const [cancelLoading, setCancelLoading] = useState(false);
    const [portalLoading, setPortalLoading] = useState(false);
    const [selectionLoading, setSelectionLoading] = useState(false);
    const selecting = useRef<AbortSignal | null>(null);
    const managing = useRef<AbortSignal | null>(null);
    const lifetime = usePaymentLifetime();
    // The plan started while the person was waiting on this page: say so. An open payment window says it itself.
    const notice = useRef<HTMLDivElement>(null);
    const waited = useRef(false);
    const running = isSubscribed && !waitingFor;
    useEffect(() => {
        if (waitingFor) waited.current = selectedPlan === null;
        else if (waited.current) {
            waited.current = false;
            if (running) toast({ title: paymentCopy.subscriptionActiveTitle, description: paymentCopy.subscriptionActiveDescription });
        }
    }, [waitingFor, selectedPlan, running, toast]);
    const { key } = useLocation();
    useLayoutEffect(() => {
        const signal = lifetime.current.signal;
        const reset = () => {
            selecting.current = null;
            managing.current = null;
            setCancelLoading(false);
            setPortalLoading(false);
            setSelectionLoading(false);
            setSelectedPlan(null);
            setStripe(null);
        };
        signal.addEventListener('abort', reset, { once: true });
        return () => signal.removeEventListener('abort', reset);
    }, [key, lifetime]);

    const handleSelectPlan = async (planId: string) => {
        const signal = lifetime.current.signal;
        if (statusUnknown || waitingFor || changeBlocked || selecting.current || managing.current || selectedPlan || signal.aborted) return;
        if (planId === 'free') { setSelectedPlan('free'); return; }
        selecting.current = signal;
        setSelectionLoading(true);
        try {
            const client = await getPaymentClient();
            if (signal.aborted) return;
            if (!client) throw new Error('PAYMENT_SERVICE_UNAVAILABLE');
            setStripe(client);
            setChanging(isSubscribed);
            setSelectedPlan(planId as PlanId);
        } catch {
            if (!signal.aborted) toast({ title: paymentCopy.unavailableTitle, variant: 'destructive' });
        } finally {
            if (selecting.current === signal) selecting.current = null;
            if (!signal.aborted) setSelectionLoading(false);
        }
    };

    const handleCancel = async () => {
        const signal = lifetime.current.signal;
        if (signal.aborted || managing.current || selecting.current || selectedPlan) return;
        if (!confirm(paymentCopy.cancellationConfirmation)) return;
        managing.current = signal;
        setCancelLoading(true);
        try {
            const result = await subscriptionApi.cancel(paymentCopy.cancellationReason);
            if (signal.aborted) return;
            const accessUntil = typeof result.accessUntil === 'string' ? new Date(result.accessUntil) : null;
            if (!accessUntil || !Number.isFinite(accessUntil.getTime())) throw new Error('INVALID_CANCELLATION_RESPONSE');
            const refreshed = await refresh(signal);
            if (!refreshed) throw new Error('SUBSCRIPTION_REFRESH_UNCONFIRMED');
            if (signal.aborted) return;
            toast({
                title: paymentCopy.cancellationScheduledTitle,
                description: paymentCopy.cancellationScheduledTemplate.replace('{date}', accessUntil.toLocaleDateString()),
            });
        } catch {
            if (!signal.aborted) toast({ title: paymentCopy.cancellationUnconfirmedTitle,
                description: paymentCopy.cancellationUnconfirmedDescription, variant: 'destructive' });
        } finally {
            if (managing.current === signal) managing.current = null;
            if (!signal.aborted) setCancelLoading(false);
        }
    };

    const handleManageBilling = async () => {
        const signal = lifetime.current.signal;
        if (signal.aborted || managing.current || selecting.current || selectedPlan) return;
        managing.current = signal;
        setPortalLoading(true);
        try {
            const { url } = await subscriptionApi.getPortalUrl();
            if (signal.aborted) return;
            const destination = new URL(url);
            if (destination.protocol !== 'https:' || destination.username || destination.password) throw new Error('INVALID_PORTAL_RESPONSE');
            window.open(destination.href, '_blank', 'noopener,noreferrer');
        } catch {
            if (!signal.aborted) toast({ title: paymentCopy.portalUnavailableTitle,
                description: paymentCopy.portalUnavailableDescription, variant: 'destructive' });
        } finally {
            if (managing.current === signal) managing.current = null;
            if (!signal.aborted) setPortalLoading(false);
        }
    };

    const signOutHere = useSignOut();
    const handleLogout = () => {
        lifetime.current.abort();
        return signOutHere();
    };

    return (
        <DashboardLayout
            title={membershipCopy.pageTitle}
            subtitle={membershipCopy.pageSubtitle}
            userRole="patient"
            userName={user?.name || ''}
            userAvatar={user?.avatar || ''}
            onLogout={handleLogout}
        >
        {/* An open payment window stays: opened afresh it would forget what was sent and offer to pay again. */}
        {isLoading && !selectedPlan && !waitingFor ? (
            <div className="flex items-center justify-center min-h-[60vh]">
                <Loader2 className="h-8 w-8 animate-spin text-primary" />
            </div>
        ) : (
        <div className="max-w-5xl mx-auto px-4 py-8 space-y-8">
            {/* Header */}
            <div className="text-center space-y-2">
                <h1 className="text-3xl font-display font-bold text-foreground">
                    Choose Your Plan
                </h1>
                <p className="text-muted-foreground max-w-lg mx-auto">
                    Save on every doctor visit with MediConnect subscription plans.
                    Cancel anytime. No hidden fees.
                </p>
            </div>

            {statusUnknown && !waitingFor && (
                <Card role="alert" className="rounded-2xl border-destructive/30 bg-destructive/5">
                    <CardContent className="p-4 sm:p-6 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                        <div className="flex items-start gap-3">
                            <AlertTriangle aria-hidden="true" className="h-5 w-5 text-destructive mt-0.5" />
                            <div>
                                <p className="font-display font-semibold text-foreground">{membershipCopy.statusUnavailableTitle}</p>
                                <p className="text-sm text-muted-foreground">{membershipCopy.statusUnavailableDescription}</p>
                            </div>
                        </div>
                        <Button variant="outline" size="sm" className="rounded-xl" onClick={() => { void refresh(); }}>
                            {membershipCopy.retry}
                        </Button>
                    </CardContent>
                </Card>
            )}

            {/* Current plan banner */}
            {isSubscribed && (
                <Card className="rounded-2xl border-primary/30 bg-primary/5">
                    <CardContent className="p-4 sm:p-6 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                        <div className="flex items-center gap-3">
                            <Crown className="h-5 w-5 text-primary" />
                            <div>
                                <p className="font-display font-semibold text-foreground">
                                    {planName}
                                    <Badge className="ml-2 bg-primary/10 text-primary rounded-lg text-xs">Active</Badge>
                                </p>
                                <p className="text-sm text-muted-foreground">
                                    {subscription?.discountPercent}% discount on all visits
                                    {subscription?.cancelAtPeriodEnd && (
                                        <span className="text-amber-700 ml-2">
                                            <AlertTriangle className="inline h-3.5 w-3.5 mr-1" />
                                            Cancels on {new Date(subscription.cycleEnd).toLocaleDateString()}
                                        </span>
                                    )}
                                </p>
                            </div>
                        </div>
                        <div className="flex gap-2 w-full sm:w-auto">
                            <Button
                                variant="outline"
                                size="sm"
                                className="rounded-xl flex-1 sm:flex-none"
                                onClick={handleManageBilling}
                                disabled={portalLoading || cancelLoading || selectionLoading || selectedPlan !== null}
                            >
                                {portalLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ExternalLink className="h-4 w-4 mr-1.5" />}
                                Manage Billing
                            </Button>
                            {!subscription?.cancelAtPeriodEnd && (
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    className="rounded-xl text-muted-foreground flex-1 sm:flex-none"
                                    onClick={handleCancel}
                                    disabled={cancelLoading || portalLoading || selectionLoading || selectedPlan !== null}
                                >
                                    {cancelLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Cancel Plan'}
                                </Button>
                            )}
                        </div>
                    </CardContent>
                </Card>
            )}

            {waitingFor && (
                <Card ref={notice} tabIndex={-1} role="status" className="rounded-2xl border-primary/30 bg-primary/5">
                    <CardContent className="p-4 sm:p-6 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                        <div>
                        <p className="font-display font-semibold text-foreground">{(starting?.change ? membershipCopy.changingTitle : membershipCopy.startingTitle).replace('{plan}', PLAN_DISPLAY.find(plan => plan.id === waitingFor)?.name ?? planName)}</p>
                        <p className="text-sm text-muted-foreground">{starting?.change ? (starting.slow ? membershipCopy.changingSlowDescription : membershipCopy.changingDescription)
                            : starting?.slow ? membershipCopy.startingSlowDescription : membershipCopy.startingDescription}</p>
                        </div>
                        {starting?.slow && <Button variant="outline" size="sm" className="rounded-xl" onClick={() => { notice.current?.focus(); checkAgain(); }}>{membershipCopy.checkAgain}</Button>}
                    </CardContent>
                </Card>
            )}

            {(unpaid || pastDue) && (
                <Card role="status" className="rounded-2xl border-destructive/30 bg-destructive/5">
                    <CardContent className="p-4 sm:p-6 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                        <div>
                            <p className="font-display font-semibold text-foreground">{(unpaid ? membershipCopy.unpaidTitle : membershipCopy.pastDueTitle).replace('{plan}', planName)}</p>
                            <p className="text-sm text-muted-foreground">{unpaid ? membershipCopy.unpaidDescription : membershipCopy.pastDueDescription}</p>
                        </div>
                        {pastDue && <Button variant="outline" size="sm" className="rounded-xl" onClick={handleManageBilling}
                            disabled={portalLoading || selectionLoading || selectedPlan !== null}>{membershipCopy.manageBilling}</Button>}
                    </CardContent>
                </Card>
            )}

            {/* Plan cards */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                {PLAN_DISPLAY.map((plan) => (
                    <PlanCard
                        key={plan.id}
                        plan={plan}
                        currentPlanId={currentPlanId}
                        unpaid={unpaid && plan.id === subscription?.planId}
                        changeBlocked={changeBlocked !== null}
                        onSelect={handleSelectPlan}
                        isLoading={statusUnknown || Boolean(waitingFor) || selectionLoading || cancelLoading || portalLoading || selectedPlan !== null}
                    />
                ))}
            </div>

            {changeBlocked && <p className="text-center text-sm text-muted-foreground">{changeBlocked}</p>}

            {selectionLoading && <p role="status" className="text-center text-muted-foreground">{paymentCopy.loadingTitle}</p>}

            {/* Bottom info */}
            <div className="text-center text-xs text-muted-foreground space-y-1 max-w-lg mx-auto">
                <p>{paymentCopy.readinessDisclosure}</p>
                <p>Subscription renews automatically. Cancel anytime from Settings or Manage Billing.</p>
                <p>Prices shown in USD. Actual charge may include applicable taxes.</p>
            </div>

            {/* Checkout dialog — wrapped in Stripe Elements */}
            {selectedPlan && selectedPlan !== 'free' && (
                <Elements stripe={stripe}>
                    {changing ? <PlanChangeDialog planId={selectedPlan} onClose={() => setSelectedPlan(null)} /> : (
                        <SubscriptionCheckout
                            planId={selectedPlan}
                            isOpen={true}
                            onClose={() => setSelectedPlan(null)}
                        />
                    )}
                </Elements>
            )}
        </div>
        )}
        </DashboardLayout>
    );
}
