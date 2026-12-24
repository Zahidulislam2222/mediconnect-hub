import { errorName } from "@/lib/error-name";
import { useState, useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { fetchUserAttributes } from 'aws-amplify/auth';
import { Plus } from "lucide-react";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { ListLoadError } from "@/components/ListLoadError";
import listFailures from "@/content/list-failures.json";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useSignOut } from "@/hooks/use-sign-out";
import { useToast } from "@/hooks/use-toast";
import { api, isExpiredCursor, rejectionReason } from "@/lib/api";
import { appointmentRouting } from "@/config/env";
import { appointmentActionContent as actionContent } from "@/lib/appointment-content";
import { getUser, clearAllSensitive } from "@/lib/secure-storage";

// Extracted Components
import { AppointmentBookingForm } from "@/components/appointments/AppointmentBookingForm";
import { UpcomingAppointments } from "@/components/appointments/UpcomingAppointments";
import { PastAppointments } from "@/components/appointments/PastAppointments";
import { UnconfirmedBookingNotice } from "@/components/appointments/UnconfirmedBookingNotice";
import { bookingConfirmed, isInList, unconfirmedBookings } from "@/lib/unconfirmed-booking";
import { AppointmentPolicyNotice } from "@/components/appointments/AppointmentPolicyNotice";

export default function Appointments() {
    const navigate = useNavigate();
    const { toast } = useToast();
    const endSession = useSignOut();
    const lifecycle = useRef({ active: true, generation: 0 });
    const pendingActions = useRef(new Map<string, AbortController>());
    const submittedCancellations = useRef(new Set<string>());
    useEffect(() => {
        const current = lifecycle.current;
        const pending = pendingActions.current;
        current.active = true;
        return () => {
            current.active = false;
            current.generation++;
            pending.forEach(controller => controller.abort());
            pending.clear();
        };
    }, []);

    const [user, setUser] = useState<any>(() => {
        // ─── SECURE STORAGE FIX ───
        // ORIGINAL: const saved = localStorage.getItem('user'); return saved ? JSON.parse(saved) : null;
        try {
            return getUser() || null;
        } catch (e) { return null; }
    });

    const [doctors, setDoctors] = useState<any[]>([]); 
    const [appointments, setAppointments] = useState<any[]>([]);
    const [loadingAppointments, setLoadingAppointments] = useState(true);
    // A list that could not be read must not look empty.
    const [appointmentsFailed, setAppointmentsFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const [isBooking, setIsBooking] = useState(false);
    // A booking without a definite answer, until the visit is in the list.
    const [unconfirmed, setUnconfirmed] = useState(unconfirmedBookings);
    const [askFirst, setAskFirst] = useState(false);
    const latestRead = useRef(0);
    const [lastEvaluatedKey, setLastEvaluatedKey] = useState<any>(null);
    const [isLoadingMore, setIsLoadingMore] = useState(false);

    const fetchAppointments = async (patientId: string, isLoadMore = false, signal?: AbortSignal) => {
        // Two reads can overlap; only the answer of the newest one is shown.
        const read = ++latestRead.current;
        const stale = () => signal?.aborted || read !== latestRead.current;
        try {
            signal?.throwIfAborted();
            if (isLoadMore) setIsLoadingMore(true);
            else setLoadingAppointments(true);

            let url = `/appointments?patientId=${patientId}`;
            if (isLoadMore && lastEvaluatedKey) url += `&startKey=${encodeURIComponent(JSON.stringify(lastEvaluatedKey))}`;

            const data: any = await api.get(url, { signal });
            if (stale()) return;
            const newList = Array.isArray(data) ? data : (data.existingBookings ||[]);

            setAppointmentsFailed(false);
            // A visit that moved between two pages must not appear twice.
            setAppointments(prev => isLoadMore ? [...prev, ...newList.filter((item: any) => !prev.some(known => known.appointmentId === item.appointmentId))] : newList);
            setLastEvaluatedKey(data.lastEvaluatedKey || null);
        } catch (error: any) {
            if (stale()) return;
            if (isLoadMore && isExpiredCursor(error)) {
                toast({ title: listFailures.reloadedTitle, description: listFailures.reloaded });
                await fetchAppointments(patientId, false, signal);
                return;
            }
            // 🟢 FIX: ONLY kick the user out if it is specifically a 401 Unauthorized (Expired Token)
            if (error?.message?.includes('401')) {
                // ─── SECURE STORAGE FIX ───
                // ORIGINAL: localStorage.clear();
                clearAllSensitive();
                navigate("/auth");
            } else {
                toast({ variant: "destructive", title: "Appointments Error", description: error?.message || "Failed to load appointments" });
                if (!isLoadMore) setAppointmentsFailed(true);
            }
        } finally {
            if (!stale()) {
                setLoadingAppointments(false);
                setIsLoadingMore(false);
            }
        }
    };

    useEffect(() => {
        async function init() {
            try {
                const [docsRes, attr] = await Promise.all([
                    api.get('/doctors'),
                    fetchUserAttributes()
                ]);

                if ((docsRes as any).doctors) setDoctors((docsRes as any).doctors);
                else if (Array.isArray(docsRes)) setDoctors(docsRes);

                let u = { id: attr.sub, name: attr.name || attr.email, avatar: "" };

                // 🟢 FIX: Fetch the Patient's profile so their Avatar appears in the Sidebar!
                try {
                    const profileRes: any = await api.get(`/patients/${attr.sub}`);
                    const profileData = profileRes.Item || profileRes;
                    if (profileData.avatar) u.avatar = profileData.avatar;
                    if (profileData.name) u.name = profileData.name;
                } catch (err) {
                    // No custom profile found — using Cognito defaults
                }

                setUser(u);
                await fetchAppointments(u.id);
            } catch (error: any) {
                console.error("Session Error", errorName(error));
                if (error?.message?.includes('401')) {
                    // ─── SECURE STORAGE FIX ───
                    // ORIGINAL: localStorage.clear();
                    clearAllSensitive();
                    navigate("/auth");
                } else {
                    toast({ variant: "destructive", title: "API Error", description: error?.message || "Failed to load data." });
                    setAppointmentsFailed(true);
                    setLoadingAppointments(false);
                }
            }
        }
        init();
    }, [navigate, attempt]);

    const handleCancel = async (appointmentId: string) => {
        const key = appointmentId;
        if (!lifecycle.current.active || pendingActions.current.has(key)) return;
        if (submittedCancellations.current.has(appointmentId)) {
            toast({ variant: "destructive", title: actionContent.errorTitle, description: actionContent.cancelFailed });
            return;
        }
        if (!confirm(actionContent.cancelConfirmation)) return;
        const generation = lifecycle.current.generation;
        const controller = new AbortController();
        pendingActions.current.set(key, controller);
        // A lost acknowledgement can conceal a completed refund request. Never replay it here.
        submittedCancellations.current.add(appointmentId);
        try {
            await api.post(appointmentRouting.cancel, { appointmentId }, { signal: controller.signal });
            if (!lifecycle.current.active || generation !== lifecycle.current.generation) return;
            toast({ title: actionContent.cancelledTitle, description: actionContent.cancelledDescription });
            await fetchAppointments(user.id, false, controller.signal);
        } catch {
            if (lifecycle.current.active && generation === lifecycle.current.generation) {
                toast({ variant: "destructive", title: actionContent.errorTitle, description: actionContent.cancelFailed });
                // The cancellation may have gone through after the time limit: show what the service has now (D-20).
                await fetchAppointments(user.id, false, controller.signal);
            }
        } finally {
            if (generation === lifecycle.current.generation) pendingActions.current.delete(key);
        }
    };

    const handleJoin = async (apt: { appointmentId: string }) => {
        const key = apt.appointmentId;
        if (!lifecycle.current.active || pendingActions.current.has(key)) return;
        if (submittedCancellations.current.has(apt.appointmentId)) {
            toast({ variant: "destructive", title: actionContent.errorTitle, description: actionContent.cancelFailed });
            return;
        }
        const generation = lifecycle.current.generation;
        const controller = new AbortController();
        pendingActions.current.set(key, controller);
        try {
            await api.put(appointmentRouting.checkIn, { appointmentId: apt.appointmentId, patientArrived: true }, { signal: controller.signal });
            if (!lifecycle.current.active || generation !== lifecycle.current.generation) return;
            const query = new URLSearchParams({ appointmentId: apt.appointmentId });
            navigate(`${appointmentRouting.consultation}?${query}`);
        } catch (error) {
            if (lifecycle.current.active && generation === lifecycle.current.generation)
                toast({ variant: "destructive", title: actionContent.errorTitle, description: rejectionReason(error) ?? actionContent.checkInFailed });
        } finally {
            if (generation === lifecycle.current.generation) pendingActions.current.delete(key);
        }
    };

    const handleReceipt = async (appointmentId: string) => {
        try {
            const res: any = await api.get(`/billing/receipt/${appointmentId}`);
            if (res.downloadUrl) window.open(res.downloadUrl, '_blank');
        } catch (e) { toast({ variant: "destructive", title: "Error", description: "Receipt not ready." }); }
    };

    const own = unconfirmed.filter(booking => booking.patientId === user?.id);
    const pendingBooking = own.find(booking => !isInList(booking, appointments));
    const seen = own.filter(booking => isInList(booking, appointments));
    // Once the visit was seen it is no longer in doubt, also when it is cancelled later.
    useEffect(() => {
        if (seen.length === 0) return;
        seen.forEach(bookingConfirmed);
        setUnconfirmed(unconfirmedBookings());
    }, [seen.length]);
    const openForm = () => { setAskFirst(false); setIsBooking(true); };
    const closeForm = () => {
        setIsBooking(false);
        setUnconfirmed(unconfirmedBookings());
        if (unconfirmedBookings().length > 0) void fetchAppointments(user.id);
    };

    return (
        <DashboardLayout
            title="Appointments"
            subtitle="Manage your scheduled visits"
            userRole="patient"
            userName={user?.name || "User"}
            userAvatar={user?.avatar || ""}
            onLogout={endSession}
        >
            <div className="space-y-6 animate-fade-in">
                <div className="flex justify-between items-center">
                    <h2 className="text-xl font-semibold">My Appointments</h2>
                    {!isBooking && (
                        <Button onClick={() => pendingBooking ? setAskFirst(true) : openForm()}>
                            <Plus className="h-4 w-4 mr-2" /> Book New
                        </Button>
                    )}
                </div>

                {askFirst && !isBooking && pendingBooking && <UnconfirmedBookingNotice booking={pendingBooking} checking={loadingAppointments}
                    onCheck={() => void fetchAppointments(user.id)} onBookAnyway={openForm} />}

                {isBooking && (
                    <AppointmentBookingForm 
                        doctors={doctors}
                        onCancel={closeForm}
                        patientId={user.id}
                        onUnknownOutcome={() => {
                            setUnconfirmed(unconfirmedBookings());
                            void fetchAppointments(user.id);
                        }}
                        onSuccess={() => {
                            setIsBooking(false);
                            fetchAppointments(user.id);
                        }}
                    />
                )}

                {appointmentsFailed && <ListLoadError message={listFailures.appointments} retryLabel={listFailures.retry} busy={loadingAppointments} onRetry={() => { setLoadingAppointments(true); setAttempt(count => count + 1); }} />}
                {!(appointmentsFailed && appointments.length === 0) && <Tabs defaultValue="upcoming" className="w-full">
                    <TabsList className="grid w-full max-w-md grid-cols-2">
                        <TabsTrigger value="upcoming">Upcoming</TabsTrigger>
                        <TabsTrigger value="past">Past History</TabsTrigger>
                    </TabsList>

                    <TabsContent value="upcoming" className="mt-6">
                        <UpcomingAppointments 
                            appointments={appointments} 
                            doctors={doctors} 
                            loading={loadingAppointments}
                            onJoin={handleJoin}
                            onCancel={handleCancel}
                            onReceipt={handleReceipt}
                        />
                    </TabsContent>

                    <TabsContent value="past" className="mt-6">
                        <PastAppointments 
                            appointments={appointments} 
                            doctors={doctors}
                            loading={loadingAppointments}
                            lastEvaluatedKey={lastEvaluatedKey}
                            isLoadingMore={isLoadingMore}
                            onLoadMore={() => fetchAppointments(user.id, true)}
                            onReceipt={handleReceipt}
                        />
                    </TabsContent>
                </Tabs>}

                <AppointmentPolicyNotice />
            </div>
        </DashboardLayout>
    );
}
