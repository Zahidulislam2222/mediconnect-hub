import { errorName } from "@/lib/error-name";
import { useState, useEffect, useMemo, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { getCurrentUser, fetchAuthSession } from 'aws-amplify/auth';
import {
    Pill, FileSignature, AlertTriangle, CheckCircle2,
    Plus, RefreshCw, Loader2, ClipboardList,
    ShieldCheck, User, ArrowLeft, Search, Calendar
} from "lucide-react";

import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { ListLoadError } from "@/components/ListLoadError";
import listFailures from "@/content/list-failures.json";
import { Button } from "@/components/ui/button";
import { controlLabels, labelFor } from "@/lib/control-labels";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useSignOut } from "@/hooks/use-sign-out";
import { useToast } from "@/hooks/use-toast";

import { api, isRejection, rejectionReason } from "@/lib/api";
import copy from "@/content/pharmacy";
import { maxRefills, notSignedReason, refillsFrom } from "@/lib/prescribing";
import { pharmacyRoutes, refillApprovalFrom, refillDenialFrom, isRefillAwaitingPayment, prescriptionCancellationPath, prescriptionCancellationFrom } from "@/lib/pharmacy-contract";
import { clearAllSensitive } from "@/lib/secure-storage";

/** A name the doctor can read, or null: the service passes a stored value through when it cannot decrypt it. */
const readableName = (value: unknown): string | null =>
    typeof value === 'string' && value.trim() && !value.startsWith('phi:') ? value : null;
const patientLabel = (patient: { name?: string | null }): string => patient.name || copy.patientUnknown;

const EMPTY_FORM = { medication: "", dosage: "", instructions: "", refills: "0" };

export default function Prescriptions() {
    const navigate = useNavigate();
    const { toast } = useToast();
    const endSession = useSignOut();

    // --- STATE ---
    const [user, setUser] = useState<any>({ name: "Doctor", id: "" });
    const [isLoading, setIsLoading] = useState(true);
    const [searchTerm, setSearchTerm] = useState("");

    // Data
    const [prescriptions, setPrescriptions] = useState<any[]>([]);
    const [patientList, setPatientList] = useState<any[]>([]);

    // A list that could not be read must not look empty.
    const [failed, setFailed] = useState({ patients: false, prescriptions: false });
    const reload = () => { setIsLoading(true); void loadData(); };

    // NAVIGATION STATE (The "Master-Detail" Logic)
    const [selectedPatient, setSelectedPatient] = useState<any | null>(null);

    // Modal State
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [approvingIds, setApprovingIds] = useState<ReadonlySet<string>>(new Set());
    const mutationLocks = useRef(new Set<string>());
    const [cancellationTarget, setCancellationTarget] = useState<string | null>(null);
    const [denialTarget, setDenialTarget] = useState<any | null>(null);
    // Why the open form was not signed; `final` when it may have been, so it must not be sent again.
    const [signProblem, setSignProblem] = useState<{ title: string; text: string; final: boolean } | null>(null);

    const [formData, setFormData] = useState(EMPTY_FORM);

    const commonDosages = ["250mg", "500mg", "1000mg", "5ml", "10ml"];

    // --- 1. INITIAL LOAD ---
    useEffect(() => {
        loadData();
    }, []);

    const loadData = async () => {
        try {
            const authUser = await getCurrentUser();
            const userId = authUser.userId;

            const [profileData, appointmentsData, rxData] = await Promise.all([
                api.get(`/register-doctor?id=${userId}`).catch(() => null),
                api.get(`/appointments?doctorId=${userId}`).catch(() => null),
                api.get(`/prescription?doctorId=${userId}`).catch(() => null)
            ]);

            // Set Profile
            if (profileData) {
                const data: any = profileData;
                const profile = data.doctors?.find((d: any) => d.doctorId === userId) || data;
                setUser({ name: profile.name, id: userId, avatar: profile.avatar });
            }

            setFailed({ patients: !appointmentsData || !rxData, prescriptions: !rxData });
            // Set Prescriptions
            const rxRows: any[] = Array.isArray((rxData as any)?.prescriptions) ? (rxData as any).prescriptions : [];
            if (rxData) setPrescriptions(rxRows);

            // Build Unique Patient List: from appointments, and from prescriptions (T3-12) so a patient with a refill
            // request is listed even without an appointment in the current list.
            if (appointmentsData || rxRows.length > 0) {
                const data: any = appointmentsData ?? {};
                const rawList = data.existingBookings || [];
                const uniqueMap = new Map();

                rawList.forEach((apt: any) => {
                    if (apt.patientId && apt.patientName) {
                        uniqueMap.set(apt.patientId, {
                            id: apt.patientId,
                            name: readableName(apt.patientName),
                            lastVisit: apt.date,
                            avatar: "" // Placeholder
                        });
                    }
                });
                rxRows.forEach((rx: any) => {
                    if (typeof rx?.patientId !== 'string' || !rx.patientId) return;
                    const listed = uniqueMap.get(rx.patientId);
                    const name = readableName(rx.patientName);
                    if (listed) { listed.name = listed.name ?? name; return; }
                    uniqueMap.set(rx.patientId, { id: rx.patientId, name, lastVisit: undefined, avatar: "" });
                });

                // 🟢 NEW: Fetch real profiles to get the photos
                const uniqueIds = Array.from(uniqueMap.keys());
                if (uniqueIds.length > 0) {
                    const profilePromises = uniqueIds.map(pid =>
                        api.get(`/patients/${encodeURIComponent(pid)}`).catch(() => null)
                    );
                    const profiles = await Promise.all(profilePromises);

                    profiles.forEach(p => {
                        if (p) {
                            const profileData = p.Item || p;
                            // Match by patientId or id depending on your DB structure
                            const pid = profileData.patientId || profileData.id;
                            if (uniqueMap.has(pid)) {
                                uniqueMap.get(pid).avatar = profileData.avatar;
                            }
                        }
                    });
                }
                setPatientList(Array.from(uniqueMap.values()));
            }

        } catch (e: any) {
            console.error("Load Error", errorName(e));
            const msg = e?.message || String(e);
            if (msg.includes('401') || msg.includes('403') || msg.includes('404')) {
                // ─── SECURE STORAGE FIX ───
                // ORIGINAL: localStorage.clear();
                clearAllSensitive();
                navigate("/auth");
            } else {
                toast({ variant: "destructive", title: "Error", description: "Failed to load clinic data." });
                setFailed({ patients: true, prescriptions: true });
            }
        } finally {
            setIsLoading(false);
        }
    };

    // --- 2. ISSUE RX ---
    const handleIssueRx = async () => {
        if (!selectedPatient || !formData.medication || !formData.dosage) {
            toast({ variant: "destructive", title: "Missing Fields", description: "Please fill out all fields." });
            return;
        }
        // A prescription is signed with the patient's name: never sign one with a placeholder or an unreadable name.
        if (!selectedPatient.name) {
            toast({ variant: "destructive", title: copy.patientUnknown, description: copy.patientUnknownPrescribe });
            return;
        }

        const refills = refillsFrom(formData.refills);
        if (refills === null) {
            toast({ variant: "destructive", title: copy.refillsInvalidTitle, description: copy.refillsHint.replace('{max}', String(maxRefills)) });
            return;
        }

        setIsSubmitting(true);
        setSignProblem(null);

        try {
            const payload = {
                doctorId: user.id,
                doctorName: user.name, // 🟢 ADD THIS
                patientId: selectedPatient.id,
                patientName: selectedPatient.name, // 🟢 ADD THIS
                medication: formData.medication,
                dosage: formData.dosage,
                instructions: formData.instructions,
                refills
            };

            const data: any = await api.post(`/prescription`, payload);

            /* Handle 409 handled by try/catch in api.ts? No, api.ts throws. Need to catch specific or check response? */
            /* api utility throws on error. */

            toast({
                title: "Prescription Issued",
                description: "Digitally signed and sent to patient."
            });

            const newRx = {
                prescriptionId: data.prescriptionId,
                patientId: selectedPatient.id,
                medication: formData.medication,
                dosage: formData.dosage,
                instructions: formData.instructions,
                status: "ISSUED",
                refillsRemaining: refills,
                timestamp: new Date().toISOString(),
                digitalSignature: data.digitalSignature
            };

            setPrescriptions([newRx, ...prescriptions]);
            setIsModalOpen(false);
            setFormData(EMPTY_FORM);
        } catch (err) {
            const refused = notSignedReason(err);
            const problem = refused
                ? { title: refused.safety ? "CRITICAL SAFETY ALERT" : copy.notSignedTitle, text: refused.text ?? copy.notSignedDescription, final: false }
                : { title: copy.signUnconfirmedTitle, text: copy.signUnconfirmedDescription, final: true };
            setSignProblem(problem);
            toast({ variant: "destructive", title: problem.title, description: problem.text });
        } finally {
            setIsSubmitting(false);
        }
    };

    /**
     * The form starts empty every time, so nothing typed for one patient is signed for another; it stays open while it is
     * being signed. Closing after an unconfirmed signature reads the list again, which shows whether it was signed.
     */
    const closePrescribing = () => {
        if (isSubmitting) return;
        setIsModalOpen(false);
        setFormData(EMPTY_FORM);
        if (signProblem?.final) void loadData();
        setSignProblem(null);
    };

    // --- 3. APPROVE REFILL ---
    // The pharmacy service decides the outcome: a billed refill (PENDING, awaiting the patient's payment) or, when the
    // previous fill was never collected, that fill restored (ISSUED). Nothing changes on screen until it has answered.
    // A rejection (4xx) was not applied. Any other failure may have committed, so the doctor is told to check the list
    // first rather than approve again.
    const lockPrescription = (id: string) => {
        if (mutationLocks.current.has(id)) return false;
        mutationLocks.current.add(id);
        setApprovingIds(current => new Set(current).add(id));
        return true;
    };
    const unlockPrescription = (id: string) => {
        mutationLocks.current.delete(id);
        setApprovingIds(current => { const next = new Set(current); next.delete(id); return next; });
    };
    const handleApproveRefill = async (rx: any) => {
        const id = rx.prescriptionId;
        if (!lockPrescription(id)) return;
        let uncertain = false;
        try {
            const approval = refillApprovalFrom(await api.post(pharmacyRoutes.refill, { prescriptionId: id }));
            const { status } = approval;
            setPrescriptions(current => current.map(item =>
                item.prescriptionId === id ? { ...item, status, updatedAt: new Date().toISOString() } : item
            ));
            const template = approval.status === "PENDING" ? copy.approvedTemplate
                : approval.paymentStatus === "PAID" ? copy.restoredTemplate : copy.restoredUnpaidTemplate;
            toast({ title: status === "PENDING" ? copy.approvedTitle : copy.restoredTitle, description: template.replace('{medication}', rx.medication) });
        } catch (e) {
            uncertain = !isRejection(e);
            toast(!isRejection(e)
                ? { variant: "destructive", title: copy.approveUnconfirmedTitle, description: copy.approveUnconfirmedDescription }
                : { variant: "destructive", title: copy.approveRejectedTitle, description: rejectionReason(e) ?? copy.approveRejectedDescription });
        } finally {
            if (!uncertain) unlockPrescription(id);
        }
    };

    const handleCancelPrescription = async () => {
        const id = cancellationTarget;
        if (!id || !lockPrescription(id)) return;
        let uncertain = false;
        try {
            prescriptionCancellationFrom(await api.put(prescriptionCancellationPath(id), {}), id);
            setPrescriptions(current => current.map(item => item.prescriptionId === id ? { ...item, status: 'CANCELLED' } : item));
            toast({ title: copy.cancelledTitle, description: copy.cancelledDescription });
        } catch (error) {
            uncertain = !isRejection(error);
            toast({ variant: 'destructive',
                title: uncertain ? copy.cancelUnconfirmedTitle : copy.cancelRejectedTitle,
                description: uncertain ? copy.cancelUnconfirmedDescription : rejectionReason(error) ?? copy.cancelRejectedDescription });
        } finally {
            setCancellationTarget(null);
            if (!uncertain) unlockPrescription(id);
        }
    };

    // --- 4. DENY A REFILL AWAITING PAYMENT (T3-12) ---
    // Only the service's confirmed answer changes the row. A refusal (for example payment already started) keeps the
    // request; an unconfirmed outcome keeps the row locked so the doctor refreshes before another action.
    const handleDenyRefill = async () => {
        const rx = denialTarget;
        const id = rx?.prescriptionId;
        if (!id || !lockPrescription(id)) return;
        let uncertain = false;
        try {
            const denial = refillDenialFrom(await api.post(pharmacyRoutes.denyRefill, { prescriptionId: id }), id);
            setPrescriptions(current => current.map(item =>
                item.prescriptionId === id ? { ...item, status: denial.status, updatedAt: new Date().toISOString() } : item
            ));
            toast({ title: copy.deniedTitle, description: copy.deniedTemplate.replace('{medication}', rx.medication) });
        } catch (error) {
            uncertain = !isRejection(error);
            toast({ variant: 'destructive',
                title: uncertain ? copy.denyUnconfirmedTitle : copy.denyRejectedTitle,
                description: uncertain ? copy.denyUnconfirmedDescription : rejectionReason(error) ?? copy.denyRejectedDescription });
        } finally {
            setDenialTarget(null);
            if (!uncertain) unlockPrescription(id);
        }
    };

    // --- HELPERS ---
    const getInitials = (name: string) => name ? name.substring(0, 2).toUpperCase() : "PT";

    const filteredPatients = patientList.filter(p =>
        patientLabel(p).toLowerCase().includes(searchTerm.toLowerCase())
    );

    // Filter prescriptions for the SELECTED patient
    const patientRx = useMemo(() => {
        if (!selectedPatient) return [];
        return prescriptions.filter(p => p.patientId === selectedPatient.id);
    }, [prescriptions, selectedPatient]);

    // A refill awaiting payment (PENDING) is a refill request for the doctor to deny or cancel, not an active medication.
    const isRefillRequest = (p: any) => p.status === "REFILL_REQUESTED" || isRefillAwaitingPayment(p.status);
    const activeRx = patientRx.filter(p =>
        p.status === "ISSUED" ||
        p.status === "READY_FOR_PICKUP"
    );
    const refillRx = patientRx.filter(isRefillRequest);
    const rowBusy = (id: string) => approvingIds.has(id) || cancellationTarget === id || denialTarget?.prescriptionId === id;

    // --- RENDER ---
    return (
        <DashboardLayout
            title="Prescriptions"
            subtitle="Manage medications & pharmacy orders"
            userRole="doctor"
            userName={user.name}
            userAvatar={user.avatar}
            onLogout={endSession}
        >
            <div className="space-y-6 animate-fade-in pb-10">

                {/* 🟢 VIEW 1: PATIENT DIRECTORY (When no patient selected) */}
                {!selectedPatient ? (
                    <div className="space-y-6">
                        {/* Search Bar */}
                        <div className="flex items-center gap-4">
                            <div className="relative flex-1 max-w-md">
                                <Search className="absolute left-3 top-3 h-4 w-4 text-slate-400" />
                                <Input
                                    placeholder="Search your patients..."
                                    className="pl-10"
                                    value={searchTerm}
                                    onChange={(e) => setSearchTerm(e.target.value)}
                                />
                            </div>
                        </div>

                        {failed.patients && <ListLoadError message={listFailures.prescriptionPatients} retryLabel={listFailures.retry} busy={isLoading} onRetry={reload} />}
                        {/* Patient Grid */}
                        {isLoading ? (
                            <div className="text-center py-10"><Loader2 className="h-8 w-8 animate-spin mx-auto text-slate-300" /></div>
                        ) : filteredPatients.length === 0 ? failed.patients ? null : (
                            <div className="text-center py-20 bg-slate-50 rounded-xl border border-dashed">
                                <User className="h-10 w-10 mx-auto text-slate-300 mb-2" />
                                <p className="text-slate-500">No patients found.</p>
                            </div>
                        ) : (
                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                                {filteredPatients.map(patient => {
                                    const rxCount = prescriptions.filter(p =>
                                        p.patientId === patient.id &&
                                        (p.status === "ISSUED" || p.status === "READY_FOR_PICKUP")
                                    ).length;
                                    const refillCount = prescriptions.filter(p => p.patientId === patient.id && isRefillRequest(p)).length;

                                    return (
                                        <Card
                                            key={patient.id}
                                            className="cursor-pointer hover:shadow-md transition-all border-slate-200"
                                            onClick={() => setSelectedPatient(patient)}
                                        >
                                            <CardContent className="p-4 flex items-center gap-4">
                                                <Avatar className="h-12 w-12 border-2 border-white shadow-sm">
                                                    {/* 🟢 NEW: Add AvatarImage here */}
                                                    <AvatarImage src={patient.avatar} className="object-cover" />
                                                    <AvatarFallback className="bg-primary/10 text-primary font-bold">
                                                        {getInitials(patientLabel(patient))}
                                                    </AvatarFallback>
                                                </Avatar>
                                                <div className="flex-1">
                                                    <h4 className="font-semibold text-slate-900">{patientLabel(patient)}</h4>
                                                    <div className="flex items-center gap-2 mt-1">
                                                        {refillCount > 0 && (
                                                            <Badge variant="destructive" className="text-[10px] h-5 px-1.5">
                                                                {refillCount} Refill Req
                                                            </Badge>
                                                        )}
                                                        <span className="text-xs text-slate-500">
                                                            {failed.prescriptions ? listFailures.medicinesUnknown : `${rxCount} Active Meds`}
                                                        </span>
                                                    </div>
                                                </div>
                                                <Button variant="ghost" size="icon" aria-label={labelFor('openPrescriptions', patientLabel(patient))}>
                                                    <ArrowLeft className="h-4 w-4 rotate-180 text-slate-400" />
                                                </Button>
                                            </CardContent>
                                        </Card>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                ) : (

                    // 🟢 VIEW 2: PRESCRIPTION MANAGER (Specific Patient)
                    <div className="space-y-6">
                        {/* Header with Back Button */}
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                            <div className="flex items-center gap-3">
                                <Button
                                    variant="outline"
                                    size="icon"
                                    onClick={() => setSelectedPatient(null)} // GO BACK TO LIST
                                    className="h-9 w-9"
                                    aria-label={controlLabels.backToPatients}
                                >
                                    <ArrowLeft className="h-4 w-4" />
                                </Button>

                                <div className="h-6 w-px bg-slate-200 mx-1"></div>

                                <div>
                                    <h2 className="text-xl font-bold text-slate-900 flex items-center gap-2">
                                        {patientLabel(selectedPatient)}
                                        <Badge variant="outline" className="ml-2 font-normal text-slate-500">
                                            KMS Secured
                                        </Badge>
                                    </h2>
                                </div>
                            </div>

                            <div className="flex flex-col items-end gap-1">
                                <Button onClick={() => setIsModalOpen(true)} disabled={!selectedPatient.name}
                                    aria-describedby={selectedPatient.name ? undefined : 'prescribe-name-unknown'}
                                    className="shadow-md bg-primary hover:bg-primary/90">
                                    <Plus className="h-4 w-4 mr-2" /> New Prescription
                                </Button>
                                {!selectedPatient.name && (
                                    <p id="prescribe-name-unknown" className="text-xs text-slate-600 max-w-xs text-right">{copy.patientUnknownPrescribe}</p>
                                )}
                            </div>
                        </div>

                        {failed.prescriptions && <ListLoadError message={listFailures.prescriptions} retryLabel={listFailures.retry} busy={isLoading} onRetry={reload} />}
                        {/* Tabs: Active vs Refills */}
                        <Tabs defaultValue="active" className="space-y-6">
                            <TabsList className="bg-slate-100 p-1 w-full md:w-auto">
                                <TabsTrigger value="active" className="gap-2 px-6">
                                    <ClipboardList className="h-4 w-4" /> Active {!failed.prescriptions && `(${activeRx.length})`}
                                </TabsTrigger>
                                <TabsTrigger value="refills" className="gap-2 px-6">
                                    <RefreshCw className="h-4 w-4" /> {copy.refillTab}
                                    {refillRx.length > 0 && (
                                        <span className="ml-1 bg-orange-500 text-white text-[10px] px-1.5 py-0.5 rounded-full">{refillRx.length}</span>
                                    )}
                                </TabsTrigger>
                            </TabsList>

                            {/* TAB: ACTIVE */}
                            <TabsContent value="active" className="space-y-4">
                                {activeRx.length === 0 ? failed.prescriptions ? null : (
                                    <div className="text-center py-16 bg-slate-50/50 rounded-xl border border-dashed">
                                        <Pill className="h-10 w-10 mx-auto text-slate-300 mb-2" />
                                        <p className="text-slate-500">No active prescriptions for this patient.</p>
                                    </div>
                                ) : (
                                    <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                                        {activeRx.map((rx) => (
                                            <Card key={rx.prescriptionId} className="shadow-sm hover:shadow-md transition-all">
                                                <CardHeader className="pb-2 flex flex-row items-start justify-between">
                                                    <div className="flex items-center gap-3">
                                                        <div className="bg-green-50 p-2 rounded-lg">
                                                            <Pill className="h-5 w-5 text-green-700" />
                                                        </div>
                                                        <div>
                                                            <CardTitle className="text-base">{rx.medication}</CardTitle>
                                                            <CardDescription className="text-xs">{new Date(rx.timestamp).toLocaleDateString()}</CardDescription>
                                                        </div>
                                                    </div>
                                                    <Badge className="bg-green-50 text-green-700 hover:bg-green-100 border-green-200">Active</Badge>
                                                </CardHeader>
                                                <CardContent className="pt-2">
                                                    <p className="font-semibold text-slate-800 mb-1">{rx.dosage}</p>
                                                    <div className="p-2 bg-slate-50 rounded text-xs text-slate-600 italic mb-2">
                                                        "{rx.instructions}"
                                                    </div>
                                                    <div className="text-[10px] text-slate-400 flex items-center gap-1">
                                                        <ShieldCheck className="h-3 w-3" /> Signed: {rx.digitalSignature?.substring(0, 8)}...
                                                    </div>
                                                </CardContent>
                                            </Card>
                                        ))}
                                    </div>
                                )}
                            </TabsContent>

                            {/* TAB: REFILLS */}
                            <TabsContent value="refills" className="space-y-4">
                                {refillRx.length === 0 ? failed.prescriptions ? null : (
                                    <div className="text-center py-16 bg-slate-50/50 rounded-xl border border-dashed">
                                        <CheckCircle2 className="h-10 w-10 mx-auto text-green-700 mb-2" />
                                        <p className="text-slate-500">{copy.refillEmpty}</p>
                                    </div>
                                ) : (
                                    <div className="space-y-3">
                                        {refillRx.map((rx) => {
                                            const awaitingPayment = isRefillAwaitingPayment(rx.status);
                                            return (
                                            <Card key={rx.prescriptionId} className="border-l-4 border-l-orange-500 shadow-sm flex flex-col md:flex-row items-center p-4 gap-4 bg-white">
                                                <div className="flex-1">
                                                    <div className="flex items-center gap-2 mb-1">
                                                        <Badge variant="outline" className="text-orange-700 bg-orange-50 border-orange-200">
                                                            {awaitingPayment ? copy.refillAwaitingPayment : copy.legacyRefillRequested}
                                                        </Badge>
                                                        <span className="text-xs text-slate-400">{new Date(rx.updatedAt || rx.timestamp).toLocaleDateString()}</span>
                                                    </div>
                                                    <h4 className="font-semibold text-lg">{rx.medication} <span className="text-sm font-normal text-slate-500">• {rx.dosage}</span></h4>
                                                    {awaitingPayment && <p className="text-xs text-slate-500 mt-1">{copy.refillAwaitingPaymentDescription}</p>}
                                                </div>
                                                {awaitingPayment ? (
                                                    <Button variant="destructive"
                                                        disabled={rowBusy(rx.prescriptionId)}
                                                        onClick={() => setDenialTarget(rx)}>
                                                        {copy.denyRefill}
                                                    </Button>
                                                ) : (
                                                    <Button
                                                        className="bg-green-700 hover:bg-green-800 text-white"
                                                        disabled={rowBusy(rx.prescriptionId)}
                                                        onClick={() => handleApproveRefill(rx)}
                                                    >
                                                        <CheckCircle2 className="w-4 h-4 mr-2" /> Approve
                                                    </Button>
                                                )}
                                                <Button variant="outline"
                                                    disabled={rowBusy(rx.prescriptionId)}
                                                    onClick={() => setCancellationTarget(rx.prescriptionId)}>
                                                    {copy.cancelPrescription}
                                                </Button>
                                            </Card>
                                            );
                                        })}
                                    </div>
                                )}
                            </TabsContent>
                        </Tabs>
                    </div>
                )}

                <Dialog open={cancellationTarget !== null} onOpenChange={open => {
                    if (!open && cancellationTarget && !approvingIds.has(cancellationTarget)) setCancellationTarget(null);
                }}>
                    <DialogContent>
                        <DialogHeader>
                            <DialogTitle>{copy.cancelConfirmTitle}</DialogTitle>
                            <DialogDescription>{copy.cancelConfirmDescription}</DialogDescription>
                        </DialogHeader>
                        <DialogFooter>
                            <Button variant="outline" disabled={cancellationTarget !== null && approvingIds.has(cancellationTarget)}
                                onClick={() => setCancellationTarget(null)}>{copy.cancelDismiss}</Button>
                            <Button variant="destructive" disabled={cancellationTarget === null || approvingIds.has(cancellationTarget)}
                                onClick={handleCancelPrescription}>{copy.cancelConfirm}</Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>

                <Dialog open={denialTarget !== null} onOpenChange={open => {
                    if (!open && denialTarget && !approvingIds.has(denialTarget.prescriptionId)) setDenialTarget(null);
                }}>
                    <DialogContent>
                        <DialogHeader>
                            <DialogTitle>{copy.denyConfirmTitle}</DialogTitle>
                            <DialogDescription>
                                {typeof denialTarget?.medication === 'string' && denialTarget.medication && (
                                    <strong className="block text-foreground">{denialTarget.medication}</strong>
                                )}
                                {copy.denyConfirmDescription}
                            </DialogDescription>
                        </DialogHeader>
                        <DialogFooter>
                            <Button variant="outline" disabled={denialTarget !== null && approvingIds.has(denialTarget.prescriptionId)}
                                onClick={() => setDenialTarget(null)}>{copy.denyDismiss}</Button>
                            <Button variant="destructive" disabled={denialTarget === null || approvingIds.has(denialTarget.prescriptionId)}
                                onClick={handleDenyRefill}>{copy.denyConfirm}</Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>

                {/* MODAL: NEW PRESCRIPTION */}
                <Dialog open={isModalOpen} onOpenChange={(open) => (open ? setIsModalOpen(true) : closePrescribing())}>
                    <DialogContent className="sm:max-w-[500px]">
                        <DialogHeader>
                            <DialogTitle>Prescribe to {selectedPatient && patientLabel(selectedPatient)}</DialogTitle>
                            <DialogDescription>
                                Securely sign and transmit an e-prescription.
                            </DialogDescription>
                        </DialogHeader>

                        {signProblem && (
                            <div role="alert" className="bg-red-50 border border-red-200 rounded-md p-3 flex items-start gap-3">
                                <AlertTriangle className="h-5 w-5 text-red-600 mt-0.5 shrink-0" />
                                <div>
                                    <h5 className="text-sm font-bold text-red-800">{signProblem.title}</h5>
                                    <p className="text-xs text-red-700 mt-1">{signProblem.text}</p>
                                </div>
                            </div>
                        )}

                        <div className="grid gap-4 py-2">
                            <div className="space-y-2">
                                <label className="text-sm font-medium">Patient</label>
                                <Input value={selectedPatient ? patientLabel(selectedPatient) : ''} disabled className="bg-slate-50" />
                            </div>

                            <div className="grid grid-cols-2 gap-4">
                                <div className="space-y-2">
                                    <label className="text-sm font-medium">Medication</label>
                                    <Input
                                        placeholder="e.g. Amoxicillin"
                                        value={formData.medication}
                                        onChange={(e) => setFormData({ ...formData, medication: e.target.value })}
                                    />
                                </div>
                                <div className="space-y-2">
                                    <label className="text-sm font-medium">Dosage</label>
                                    <Input
                                        placeholder="e.g. 500mg"
                                        value={formData.dosage}
                                        onChange={(e) => setFormData({ ...formData, dosage: e.target.value })}
                                    />
                                    <div className="flex flex-wrap gap-1 mt-1">
                                        {commonDosages.map(d => (
                                            <span
                                                key={d}
                                                onClick={() => setFormData({ ...formData, dosage: d })}
                                                className="text-[10px] bg-slate-100 hover:bg-slate-200 text-slate-600 px-1.5 py-0.5 rounded cursor-pointer"
                                            >
                                                {d}
                                            </span>
                                        ))}
                                    </div>
                                </div>
                            </div>

                            <div className="space-y-2">
                                <label className="text-sm font-medium">Instructions</label>
                                <Textarea
                                    placeholder="e.g. Take twice daily with food..."
                                    value={formData.instructions}
                                    onChange={(e) => setFormData({ ...formData, instructions: e.target.value })}
                                />
                            </div>

                            <div className="space-y-2">
                                <label htmlFor="rx-refills" className="text-sm font-medium">{copy.refillsAllowed}</label>
                                <Input id="rx-refills" type="number" inputMode="numeric" min={0} max={maxRefills} step={1} aria-describedby="rx-refills-hint"
                                    value={formData.refills} onChange={(e) => setFormData({ ...formData, refills: e.target.value })} />
                                <p id="rx-refills-hint" className="text-xs text-muted-foreground">{copy.refillsHint.replace('{max}', String(maxRefills))}</p>
                            </div>
                        </div>

                        <DialogFooter>
                            <Button variant="outline" onClick={closePrescribing} disabled={isSubmitting}>Cancel</Button>
                            <Button onClick={handleIssueRx} disabled={isSubmitting || signProblem?.final} className="bg-primary">
                                {isSubmitting ? (
                                    <>
                                        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Verifying...
                                    </>
                                ) : (
                                    <>
                                        <FileSignature className="mr-2 h-4 w-4" /> Sign &amp; Issue
                                    </>
                                )}
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>

            </div>
        </DashboardLayout>
    );
}
