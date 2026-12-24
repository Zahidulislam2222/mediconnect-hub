import { useState } from "react";
import { CheckCircle2, Loader2, QrCode } from "lucide-react";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import {
    AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
    AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import copy from "@/content/pickup-scan.json";
import { useSignOut } from "@/hooks/use-sign-out";
import { api, isRejection, rejectionReason } from "@/lib/api";
import { getUser } from "@/lib/secure-storage";

/** The code the prescription service issues; the id after it is case-sensitive, so the text is sent as entered. */
const PICKUP_CODE = /^PICKUP-\S+$/;

interface Dispensed { medication?: string; dosage?: string; patientName?: string; doctorName?: string; dispensedAt?: string; status?: string }

export default function PharmacyScanner() {
    const signOut = useSignOut();
    const user = getUser<{ name?: string; avatar?: string }>();
    const [code, setCode] = useState("");
    const [confirming, setConfirming] = useState(false);
    const [saving, setSaving] = useState(false);
    const [problem, setProblem] = useState("");
    const [recorded, setRecorded] = useState<Dispensed | null>(null);

    const review = (event: React.FormEvent) => {
        event.preventDefault();
        if (!PICKUP_CODE.test(code.trim())) { setProblem(copy.invalidCode); return; }
        setProblem("");
        setConfirming(true);
    };

    const record = async () => {
        setSaving(true);
        try {
            const answer: { prescription?: Dispensed } | null = await api.post('/pharmacy/fulfill', { token: code.trim() });
            if (answer?.prescription?.status !== 'DISPENSED') throw new Error('UNEXPECTED_ANSWER');
            setRecorded(answer.prescription);
            setCode("");
        } catch (error) {
            setProblem(isRejection(error) ? rejectionReason(error) ?? copy.rejected : copy.unconfirmed);
        } finally {
            setSaving(false);
        }
    };

    const recordedAt = recorded?.dispensedAt && !Number.isNaN(Date.parse(recorded.dispensedAt)) ? new Date(recorded.dispensedAt).toLocaleString() : undefined;
    return (
        <DashboardLayout title={copy.title} subtitle={copy.subtitle} userRole="doctor"
            userName={user?.name || copy.userFallback} userAvatar={user?.avatar ?? ""} onLogout={signOut}>
            <div className="max-w-2xl mx-auto space-y-8 animate-fade-in pt-10">
                {recorded ? (
                    <Card>
                        <CardHeader>
                            <CardTitle role="status" className="flex items-center gap-2">
                                <CheckCircle2 aria-hidden="true" className="h-6 w-6 text-success" /> {copy.recordedTitle}
                            </CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-6">
                            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                                {([[copy.medication, recorded.medication], [copy.dosage, recorded.dosage], [copy.patient, recorded.patientName],
                                    [copy.prescriber, recorded.doctorName], [copy.recordedAt, recordedAt]] as const).map(([label, value]) => (
                                    <div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="font-medium">{value || copy.notRecorded}</dd></div>
                                ))}
                            </dl>
                            <Button variant="outline" onClick={() => setRecorded(null)}>{copy.next}</Button>
                        </CardContent>
                    </Card>
                ) : (
                    <Card>
                        <CardHeader>
                            <CardTitle className="flex items-center gap-2"><QrCode aria-hidden="true" className="h-6 w-6 text-primary" /> {copy.formTitle}</CardTitle>
                            <CardDescription id="pickup-help">{copy.formDescription}</CardDescription>
                        </CardHeader>
                        <CardContent>
                            <form onSubmit={review} className="space-y-3" noValidate>
                                <Label htmlFor="pickup-code">{copy.inputLabel}</Label>
                                <div className="flex flex-col sm:flex-row gap-3">
                                    <Input id="pickup-code" value={code} placeholder={copy.placeholder} className="font-mono" autoComplete="off" spellCheck={false}
                                        aria-describedby={problem ? "pickup-help pickup-problem" : "pickup-help"} aria-invalid={problem === copy.invalidCode}
                                        onChange={event => { setCode(event.target.value); setProblem(""); }} />
                                    <Button type="submit" disabled={saving || !code.trim()}>
                                        {saving && <Loader2 aria-hidden="true" className="h-4 w-4 mr-2 animate-spin" />}{saving ? copy.submitting : copy.submit}
                                    </Button>
                                </div>
                                {problem && <p id="pickup-problem" role="alert" className="text-sm border-l-4 border-destructive pl-2">{problem}</p>}
                            </form>
                        </CardContent>
                    </Card>
                )}
                <AlertDialog open={confirming} onOpenChange={setConfirming}>
                    <AlertDialogContent>
                        <AlertDialogHeader>
                            <AlertDialogTitle>{copy.confirmTitle}</AlertDialogTitle>
                            <AlertDialogDescription>{copy.confirmDescription}</AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                            <AlertDialogCancel>{copy.dismiss}</AlertDialogCancel>
                            <AlertDialogAction onClick={() => void record()}>{copy.confirm}</AlertDialogAction>
                        </AlertDialogFooter>
                    </AlertDialogContent>
                </AlertDialog>
            </div>
        </DashboardLayout>
    );
}
