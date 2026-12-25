/**
 * SubscriptionContext — Global subscription state
 *
 * Provides subscription status to all components.
 * Fetches from server on mount (never trusts JWT — loophole #10).
 * Caches through the in-memory profile storage boundary; cache state never establishes identity or compliance.
 */

import React, { createContext, useContext, useState, useEffect, useLayoutEffect, useRef, useCallback, ReactNode } from 'react';
import { subscriptionApi, PlanId, SubscriptionInfo } from '@/lib/subscription';
import activation from '@/config/membership-activation';
import { SESSION_CLEARED_EVENT } from '@/lib/secure-storage';
import { planConfirmed } from '@/lib/unconfirmed-payment';
import { useVerifiedSession } from '@/context/VerifiedSession';
import { Hub } from 'aws-amplify/utils';
import { endsSession } from '@/lib/end-identity-session';
import paymentCopy from '@/content/payment';
import { subscriptionPlanName } from '@/content/subscription-plans';

/** A plan that is paid, or a plan change that was accepted (`change`), while the service does not show it yet. `slow`: the checks ended without a result. */
export interface StartingPlan { planId: PlanId; slow: boolean; change: boolean }

interface SubscriptionContextType {
    subscription: SubscriptionInfo | null;
    isLoading: boolean;
    error: string | null;
    refresh: (signal?: AbortSignal) => Promise<SubscriptionInfo | false>;
    isSubscribed: boolean;
    discountPercent: number;
    planName: string;
    starting: StartingPlan | null;
    /** Call it as soon as the provider reports the payment as done, also when the window was left meanwhile. */
    paymentWentThrough: (planId: PlanId) => void;
    /** The same for a member's plan change that the service accepted. */
    changeAccepted: (planId: PlanId) => void;
    /** Checks again, at once, after the checks ended without a result. */
    checkAgain: () => void;
}

const SubscriptionContext = createContext<SubscriptionContextType>({
    subscription: null,
    isLoading: false,
    error: null,
    refresh: async () => false,
    isSubscribed: false,
    discountPercent: 0,
    planName: subscriptionPlanName('free'),
    starting: null,
    paymentWentThrough: () => undefined,
    changeAccepted: () => undefined,
    checkAgain: () => undefined,
});

export const useSubscription = () => useContext(SubscriptionContext);

export const SubscriptionProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const [subscription, setSubscription] = useState<SubscriptionInfo | null>(null);
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [starting, setStarting] = useState<StartingPlan | null>(null);

    const identity = useVerifiedSession();
    // A renewed sign-in brings a new identity object for the same person. Only another person or the end of the session clears what is known.
    const person = identity && `${identity.role}:${identity.id}`;
    const generation = useRef(0);
    const openRefreshes = useRef(0);
    const active = useRef(false);

    const refresh = useCallback(async (signal?: AbortSignal): Promise<SubscriptionInfo | false> => {
        if (!active.current || !identity || signal?.aborted) return false;
        const request = ++generation.current;
        const current = () => active.current && generation.current === request && !signal?.aborted;
        const abort = () => {
            if (generation.current === request) {
                generation.current++;
                if (active.current) setIsLoading(false);
            }
        };
        signal?.addEventListener('abort', abort, { once: true });
        openRefreshes.current++;
        setIsLoading(true);
        setError(null);
        try {
            const data = await subscriptionApi.getStatus();
            if (!current()) return false;
            if (!data) throw new Error('MISSING_SUBSCRIPTION_STATUS');
            if (data.status === 'active') planConfirmed(data.planId);
            setSubscription(data);
            return data;
        } catch {
            if (current()) {
                setError(paymentCopy.subscriptionStatusUnavailable);
                setSubscription(null);
            }
            return false;
        } finally {
            openRefreshes.current--;
            signal?.removeEventListener('abort', abort);
            if (current()) setIsLoading(false);
        }
    }, [identity]);

    // Paid a moment ago: the service learns it from the payment provider some seconds later. It lives here and not in the page, so
    // that leaving the page or the payment window cannot turn a paid plan into "not paid, pay again".
    const firstPause = useRef(activation.checkEveryMs);
    const wait = useCallback((planId: PlanId, change: boolean) => {
        if (!active.current) return;
        firstPause.current = activation.checkEveryMs;
        setStarting({ planId, slow: false, change });
    }, []);
    const paymentWentThrough = useCallback((planId: PlanId) => wait(planId, false), [wait]);
    const changeAccepted = useCallback((planId: PlanId) => wait(planId, true), [wait]);
    const checkAgain = useCallback(() => {
        firstPause.current = 0;
        setStarting(plan => plan && { ...plan, slow: false });
    }, []);
    const started = subscription?.status === 'active' && subscription.planId === starting?.planId;
    useEffect(() => { if (started) setStarting(null); }, [started]);
    const checking = starting && !starting.slow && !started ? starting.planId : null;
    useEffect(() => {
        if (!checking || !person) return;
        let ended = false;
        let timer: ReturnType<typeof setTimeout>;
        const until = Date.now() + activation.checkForMs;
        // One check after the other, however slow an answer is. A failed check is not shown: the next one may succeed.
        const check = async () => {
            const seen = generation.current;
            // An ordinary refresh is still open: it is the older question, so its answer must come first and not replace a newer one.
            const data = openRefreshes.current > 0 ? null : await subscriptionApi.getStatus().catch(() => null);
            if (ended) return;
            // An ordinary refresh that began meanwhile brings the newer answer.
            if (data && active.current && generation.current === seen) {
                if (data.status === 'active') planConfirmed(data.planId);
                setSubscription(data);
                setError(null);
                if (data.status === 'active' && data.planId === checking) return;
            }
            if (Date.now() >= until) setStarting(plan => plan && { ...plan, slow: true });
            else timer = setTimeout(() => void check(), activation.checkEveryMs);
        };
        timer = setTimeout(() => void check(), firstPause.current);
        return () => { ended = true; clearTimeout(timer); };
    }, [checking, person]);

    useLayoutEffect(() => {
        active.current = Boolean(person);
        const invalidate = () => {
            active.current = false;
            generation.current++;
            setSubscription(null);
            setIsLoading(false);
            setError(null);
            setStarting(null);
        };
        setSubscription(null);
        setIsLoading(false);
        setError(null);
        setStarting(null);
        const unsubscribe = Hub.listen('auth', ({ payload }) => {
            if (endsSession(payload) || payload.event === 'signedIn') invalidate();
        });
        window.addEventListener(SESSION_CLEARED_EVENT, invalidate);
        return () => {
            active.current = false;
            generation.current++;
            unsubscribe();
            window.removeEventListener(SESSION_CLEARED_EVENT, invalidate);
        };
    }, [person]);

    // Reads the status at the start, and again with each renewed sign-in.
    useLayoutEffect(() => {
        active.current = Boolean(identity);
        void refresh();
    }, [identity, refresh]);

    const isSubscribed = subscription?.status === 'active' && subscription?.planId !== 'free';
    const discountPercent = subscription?.discountPercent || 0;
    const planName = subscriptionPlanName(subscription ? subscription.planId : 'free');

    return (
        <SubscriptionContext.Provider value={{
            subscription,
            isLoading,
            error,
            refresh,
            isSubscribed,
            discountPercent,
            planName,
            starting,
            paymentWentThrough,
            changeAccepted,
            checkAgain,
        }}>
            {children}
        </SubscriptionContext.Provider>
    );
};
