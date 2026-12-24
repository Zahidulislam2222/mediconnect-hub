/**
 * DoctorEarnings — doctor tier, earnings and rate management (T3-11).
 *
 * Every answer is validated before it is shown. A failed or unrecognised answer shows an honest unavailable state
 * (never a raw status code); no recorded earnings show an empty state.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Loader2, TrendingUp, DollarSign, Star, AlertTriangle } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { isRejection, rejectionReason } from '@/lib/api';
import { doctorSubscriptionApi } from '@/lib/subscription';
import { bookingPolicy } from '@/lib/booking-content';
import copy from '@/content/membership';

const amount = z.number().finite();
const tierSchema = z.object({
    tier: z.enum(['new', 'established', 'top']),
    doctorPercentage: amount.min(0).max(100),
    consultationFee: amount.nonnegative(),
    upgradeEligibleTo: z.string().trim().min(1).nullable().optional(),
});
const payoutSchema = z.object({
    periodStart: z.string().min(1), periodEnd: z.string().min(1),
    totalVisits: z.number().int().nonnegative(), netPayout: amount,
    status: z.enum(['pending', 'paid', 'failed']),
});
const earningsSchema = z.object({
    payouts: z.array(payoutSchema),
    summary: z.object({
        totalEarnings: amount, totalVisits: z.number().int().nonnegative(), periodsCovered: z.number().int().nonnegative(),
        basis: z.string().optional(),
    }).nullable().optional(),
});
type Tier = z.infer<typeof tierSchema>;
type Earnings = z.infer<typeof earningsSchema>;

const TIER_LABELS: Record<Tier['tier'], { label: string; color: string }> = {
    new: { label: copy.tierNew, color: 'bg-muted text-muted-foreground' },
    established: { label: copy.tierEstablished, color: 'bg-primary/10 text-primary' },
    top: { label: copy.tierTop, color: 'bg-amber-100 text-amber-800' },
};
const PAYOUT_LABELS: Record<z.infer<typeof payoutSchema>['status'], string> = {
    pending: copy.payoutPending, paid: copy.payoutPaid, failed: copy.payoutFailed,
};
const formatMoney = (value: number) => new Intl.NumberFormat(bookingPolicy.displayLocale,
    { style: 'currency', currency: bookingPolicy.currency }).format(value);

/** Matches the fee range the profile accepts; whole cents only. */
const RATE_MIN = 1, RATE_MAX = 10_000;
const isValidRate = (rate: number) => Number.isFinite(rate) && rate >= RATE_MIN && rate <= RATE_MAX
    && Math.abs(rate * 100 - Math.round(rate * 100)) < 1e-6;

type Load = { state: 'loading' } | { state: 'unavailable' } | { state: 'not-approved' } | { state: 'ready'; tier: Tier; earnings: Earnings };

export function DoctorEarnings() {
    const { toast } = useToast();
    const [load, setLoad] = useState<Load>({ state: 'loading' });
    const [newRate, setNewRate] = useState('');
    const [rateLoading, setRateLoading] = useState(false);
    const mounted = useRef(true);

    /** `keep`: the card is known to be right, so a failed read leaves it. */
    const loadData = useCallback(async ({ keep = false } = {}) => {
        try {
            const [tierAnswer, earningsAnswer] = await Promise.all([
                doctorSubscriptionApi.getTier(),
                doctorSubscriptionApi.getEarnings(),
            ]);
            const tier = tierSchema.parse(tierAnswer);
            const earnings = earningsSchema.parse(earningsAnswer);
            if (!mounted.current) return;
            setLoad({ state: 'ready', tier, earnings });
            setNewRate(String(tier.consultationFee));
        } catch (error) {
            // Includes a 404 from a service that does not offer these routes yet: no toast, an honest card instead.
            // A 403 is the service's answer to a doctor who is not verified yet; trying again would not help.
            if (mounted.current && !keep) setLoad({ state: isRejection(error) && error.status === 403 ? 'not-approved' : 'unavailable' });
        }
    }, []);

    useEffect(() => {
        mounted.current = true;
        void loadData();
        return () => { mounted.current = false; };
    }, [loadData]);

    const handleRateUpdate = async () => {
        const rate = Number(newRate);
        if (!isValidRate(rate)) {
            toast({ title: copy.rateInvalidTitle, description: copy.rateInvalidDescription, variant: 'destructive' });
            return;
        }
        setRateLoading(true);
        try {
            const answer = z.object({ newRate: amount }).parse(await doctorSubscriptionApi.updateRate(rate));
            if (answer.newRate !== rate) throw new Error('RATE_RESPONSE_MISMATCH');
            toast({ title: copy.rateUpdatedTitle, description: copy.rateUpdatedTemplate.replace('{amount}', formatMoney(rate)) });
            if (!mounted.current) return;
            setLoad(card => card.state === 'ready' ? { ...card, tier: { ...card.tier, consultationFee: answer.newRate } } : card);
            await loadData({ keep: true });
        } catch (error) {
            toast(isRejection(error)
                ? { title: copy.rateRejectedTitle, description: rejectionReason(error) ?? copy.rateRejectedDescription, variant: 'destructive' }
                : { title: copy.rateUnconfirmedTitle, description: copy.rateUnconfirmedDescription, variant: 'destructive' });
            // The change may have been saved all the same, so the card shows what is stored.
            if (!isRejection(error)) await loadData();
        } finally {
            if (mounted.current) setRateLoading(false);
        }
    };

    if (load.state === 'loading') {
        return (
            <Card className="rounded-2xl">
                <CardContent className="p-6 flex justify-center">
                    <Loader2 aria-hidden="true" className="h-6 w-6 animate-spin text-primary" />
                    <span className="sr-only" role="status">{copy.earningsLoading}</span>
                </CardContent>
            </Card>
        );
    }

    if (load.state === 'unavailable' || load.state === 'not-approved') {
        const notApproved = load.state === 'not-approved';
        return (
            <Card className="rounded-2xl" role="status">
                <CardHeader className="pb-2">
                    <CardTitle className="font-display text-lg flex items-center gap-2">
                        <AlertTriangle aria-hidden="true" className="h-5 w-5 text-muted-foreground" />
                        {notApproved ? copy.earningsNotApprovedTitle : copy.earningsUnavailableTitle}
                    </CardTitle>
                </CardHeader>
                <CardContent>
                    <p className="text-sm text-muted-foreground">{notApproved ? copy.earningsNotApprovedDescription : copy.earningsUnavailableDescription}</p>
                    {!notApproved && <Button variant="outline" size="sm" className="mt-3 rounded-xl" onClick={() => { setLoad({ state: 'loading' }); void loadData(); }}>{copy.retry}</Button>}
                </CardContent>
            </Card>
        );
    }

    const { tier: tierInfo, earnings } = load;
    const tierStyle = TIER_LABELS[tierInfo.tier];
    const summary = earnings.summary ?? null;
    const hasEarnings = earnings.payouts.length > 0 || (summary !== null && (summary.totalVisits > 0 || summary.totalEarnings !== 0));
    const rateId = 'doctor-earnings-rate';

    return (
        <div className="space-y-4">
            <Card className="rounded-2xl">
                <CardHeader className="pb-2">
                    <CardTitle className="font-display text-lg flex items-center gap-2">
                        <Star aria-hidden="true" className="h-5 w-5 text-primary" />
                        {copy.tierTitle}
                    </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                    <div className="flex items-center justify-between">
                        <div>
                            <Badge className={`${tierStyle.color} rounded-lg`}>{tierStyle.label}</Badge>
                            <p className="text-sm text-muted-foreground mt-1">
                                {copy.keepTemplate.replace('{percent}', String(tierInfo.doctorPercentage))}
                            </p>
                        </div>
                        <div className="text-right">
                            <p className="text-2xl font-display font-bold">{formatMoney(tierInfo.consultationFee)}</p>
                            <p className="text-xs text-muted-foreground">{copy.perVisit}</p>
                        </div>
                    </div>

                    {tierInfo.upgradeEligibleTo && (
                        <div className="p-3 rounded-xl bg-primary/5 border border-primary/20 text-sm">
                            <TrendingUp aria-hidden="true" className="h-4 w-4 text-primary inline mr-1.5" />
                            {copy.upgradeTemplate.replace('{tier}', tierInfo.upgradeEligibleTo)}
                        </div>
                    )}

                    <div className="flex gap-2 items-end">
                        <div className="flex-1">
                            <label htmlFor={rateId} className="text-xs text-muted-foreground mb-1 block">{copy.rateLabel}</label>
                            <Input
                                id={rateId}
                                type="number"
                                value={newRate}
                                onChange={(e) => setNewRate(e.target.value)}
                                className="rounded-xl"
                                min={RATE_MIN}
                                max={RATE_MAX}
                                step="0.01"
                            />
                        </div>
                        <Button
                            onClick={handleRateUpdate}
                            disabled={rateLoading || newRate === String(tierInfo.consultationFee)}
                            className="rounded-xl"
                            size="sm"
                        >
                            {rateLoading ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : copy.rateSubmit}
                        </Button>
                    </div>
                    <p className="text-xs text-muted-foreground flex items-center gap-1">
                        <AlertTriangle aria-hidden="true" className="h-3 w-3" />
                        {copy.rateRules}
                    </p>
                </CardContent>
            </Card>

            <Card className="rounded-2xl">
                <CardHeader className="pb-2">
                    <CardTitle className="font-display text-lg flex items-center gap-2">
                        <DollarSign aria-hidden="true" className="h-5 w-5 text-primary" />
                        {copy.summaryTitle}
                    </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                    {!hasEarnings ? (
                        <p className="text-sm text-muted-foreground">{copy.earningsEmpty}</p>
                    ) : summary && (
                        <>
                            <div className="grid grid-cols-3 gap-4 text-center">
                                <div>
                                    <p className="text-2xl font-display font-bold text-foreground">{formatMoney(summary.totalEarnings)}</p>
                                    <p className="text-xs text-muted-foreground">{copy.totalEarnings}</p>
                                </div>
                                <div>
                                    <p className="text-2xl font-display font-bold text-foreground">{summary.totalVisits}</p>
                                    <p className="text-xs text-muted-foreground">{copy.totalVisits}</p>
                                </div>
                                <div>
                                    <p className="text-2xl font-display font-bold text-foreground">{summary.periodsCovered}</p>
                                    <p className="text-xs text-muted-foreground">{copy.payPeriods}</p>
                                </div>
                            </div>
                            {earnings.payouts.length === 0 && <p className="text-xs text-muted-foreground">{copy.estimateNote}</p>}
                        </>
                    )}
                </CardContent>
            </Card>

            {earnings.payouts.length > 0 && (
                <Card className="rounded-2xl">
                    <CardHeader className="pb-2">
                        <CardTitle className="font-display text-base">{copy.payoutsTitle}</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-2">
                        {earnings.payouts.slice(0, 6).map(payout => (
                            <div key={`${payout.periodStart}-${payout.periodEnd}`} className="flex justify-between items-center p-3 rounded-xl bg-muted/50 text-sm">
                                <div>
                                    <p className="font-medium">{payout.periodStart} - {payout.periodEnd}</p>
                                    <p className="text-xs text-muted-foreground">{copy.visitsTemplate.replace('{count}', String(payout.totalVisits))}</p>
                                </div>
                                <div className="text-right">
                                    <p className="font-semibold">{formatMoney(payout.netPayout)}</p>
                                    <Badge className={`text-xs rounded-lg ${
                                        payout.status === 'paid' ? 'bg-emerald-100 text-emerald-700' :
                                        payout.status === 'failed' ? 'bg-red-100 text-red-700' :
                                        'bg-amber-100 text-amber-700'
                                    }`}>
                                        {PAYOUT_LABELS[payout.status]}
                                    </Badge>
                                </div>
                            </div>
                        ))}
                    </CardContent>
                </Card>
            )}
        </div>
    );
}
