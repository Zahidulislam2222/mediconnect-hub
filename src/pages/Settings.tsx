import { errorName } from "@/lib/error-name";
import { SensitiveOperationMfaDialog } from '@/components/settings/SensitiveOperationMfaDialog';
import { isMfaStepUpRequired, nativeMfaContent } from '@/lib/cognito-native-auth';
import privacyNotices from '@/content/privacy-notices.json';
import React, { useState, useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { getCurrentUser, fetchAuthSession, fetchUserAttributes } from 'aws-amplify/auth';
import { Save, Loader2, Download } from "lucide-react";

import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { Button } from "@/components/ui/button";
import { useSignOut } from "@/hooks/use-sign-out";
import { useToast } from "@/hooks/use-toast";
import { api, rejectionReason, serviceMessage } from "@/lib/api";
import { accountClosingState, isAccountClosing } from "@/lib/account-state";
import { getUser, clearAllSensitive } from "@/lib/secure-storage";
import { erasureAnswer, erasureFailure, storedErasure, type ErasureNotice } from "@/lib/erasure-status";
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { getRegionalResources } from "../aws-config";
// 🟢 NEW: Import our newly created modular components
import { ProfileInformationCard } from "@/components/settings/ProfileInformationCard";
import { DoctorProfessionalCard } from "@/components/settings/DoctorProfessionalCard";
import { DoctorScheduleCard } from "@/components/settings/DoctorScheduleCard";
import { CredentialStatusNotice } from "@/components/credentials/CredentialStatusNotice";
import { browserTimeZone } from "@/lib/time-zone";
import { birthDateContent, earliestBirthDate, isBirthDate, storedBirthDate } from "@/lib/birth-date";
import { IntegrationsAndAlertsCard } from "@/components/settings/IntegrationsAndAlertsCard";
import { ListLoadError } from "@/components/ListLoadError";
import listFailures from "@/content/list-failures.json";
import { SettingsSkeleton } from "@/components/settings/SettingsSkeleton";

// HELPER: Generate Time Options (08:00 - 22:00)
const generateTimeOptions = () => {
    const times = [];
    for (let i = 7; i <= 22; i++) {
        const hour = i < 10 ? `0${i}` : i;
        times.push(`${hour}:00`);
        times.push(`${hour}:30`);
    }
    return times;
};
const TIME_OPTIONS = generateTimeOptions();
const patientErased = { title: privacyNotices.patientErasedTitle, description: privacyNotices.retainedRecords };
const doctorErased = { title: privacyNotices.doctorErasedTitle, description: privacyNotices.doctorErased };
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** What is shown until a person chooses: reminders are sent unless they are switched off. */
const DEFAULT_PREFERENCES = { email: true, sms: true, promotional: false };

export default function Settings() {
    const navigate = useNavigate();
    const { toast } = useToast();
    const fileInputRef = useRef<HTMLInputElement>(null);
    const isMounted = useRef(true);
    
    const [rawAvatarKey, setRawAvatarKey] = useState("");

    const [localUser] = useState(() => {
        // ─── SECURE STORAGE FIX ───
        // ORIGINAL: const saved = localStorage.getItem('user'); return saved ? JSON.parse(saved) : ...
        const saved = getUser();
        return saved || { name: "", avatar: "", role: "patient" };
    });

    const [isLoading, setIsLoading] = useState(true);
    // Only a section that was read may be shown as the stored values and be sent back.
    const [loaded, setLoaded] = useState({ profile: false, schedule: false });
    const [isSaving, setIsSaving] = useState(false);
    const [isExporting, setIsExporting] = useState(false);
    const [mfaOpen, setMfaOpen] = useState(false);
    /** The confirmation needs a service that does not exist yet: say so instead of asking for a password in vain. */
    const requestStepUp = () => {
        if (nativeMfaContent.stepUpAvailable) setMfaOpen(true);
        else toast({ variant: "destructive", title: nativeMfaContent.unavailableTitle, description: nativeMfaContent.unavailableDescription });
    };
    const [userRole] = useState<"patient" | "doctor">(() =>
        (localUser.role === 'doctor' || localUser.role === 'provider') ? 'doctor' : 'patient'
    );
    const [userId, setUserId] = useState("");
    const [calendarConnected, setCalendarConnected] = useState(false);
    const [closureStatus, setClosureStatus] = useState<string | null>(null);

    const [formData, setFormData] = useState({
        name: localUser.name || "",
        email: "",
        phone: "",
        address: "",
        avatar: localUser.avatar || "",
        birthDate: "",
        specialization: "",
        licenseNumber: "",
        consultationFee: "",
        bio: ""
    });

    const [weeklySchedule, setWeeklySchedule] = useState<any>({});
    // The zone the stored hours are in; only known once hours were saved.
    const [savedTimeZone, setSavedTimeZone] = useState<string>();
    const [credentials, setCredentials] = useState<{ status?: unknown; note?: unknown }>({});
    // What the service holds; a value that was never stored or changed is not sent back.
    const [stored, setStored] = useState<Record<string, any>>({});
    const [erasure, setErasure] = useState<ErasureNotice | null>(null);
    const [isErasing, setIsErasing] = useState(false);
    const [isDisconnecting, setIsDisconnecting] = useState(false);
    const [changedPreferences, setChangedPreferences] = useState<Partial<typeof DEFAULT_PREFERENCES>>({});
    const preferences = { ...DEFAULT_PREFERENCES, ...stored.preferences, ...changedPreferences };
    const setPreferences = (next: typeof DEFAULT_PREFERENCES) => setChangedPreferences(before => ({ ...before,
        ...Object.fromEntries(Object.entries(next).filter(([key, value]) => preferences[key as keyof typeof next] !== value)) }));

    useEffect(() => {
        isMounted.current = true;
        loadProfile();
        return () => { isMounted.current = false; };
    }, [userRole]);

    /** Resolves to true when the stored profile was read. */
    async function loadProfile(): Promise<boolean> {
        let profileRead = false, scheduleRead = false;
        try {
            const [session, authUser, userAttrs] = await Promise.all([
                fetchAuthSession(),
                getCurrentUser(),
                fetchUserAttributes().catch(() => ({} as any))
            ]);

            if (!isMounted.current) return false;
            const cognitoPhone = userAttrs?.phone_number || "";
            setUserId(authUser.userId);

            const endpoint = userRole === 'doctor' 
    ? `/doctors/${authUser.userId}` 
    : `/patients/${authUser.userId}`;

            const data: any = await api.get(endpoint);
            if (data) {
                const profileData = data.Item || data;
                profileRead = true;
                if (isMounted.current) {
                    setFormData(prev => ({
                        ...prev,
                        name: profileData.name || prev.name,
                        email: profileData.email || authUser.signInDetails?.loginId || "",
                        phone: profileData.phone || cognitoPhone || "",
                        address: profileData.address || "",
                        avatar: profileData.avatar || prev.avatar,
                        birthDate: storedBirthDate(profileData.dob),
                        specialization: profileData.specialization || "",
                        licenseNumber: profileData.licenseNumber || "",
                        consultationFee: profileData.consultationFee || "",
                        bio: profileData.bio || ""
                    }));
                    setRawAvatarKey(profileData.avatar || "");
                    setStored(profileData);
                    if (userRole === 'patient') setErasure(storedErasure(profileData));
                    setChangedPreferences({});
                    if (profileData.closureStatus) setClosureStatus(profileData.closureStatus);
                    setCredentials({ status: profileData.verificationStatus, note: profileData.credentialReviewNote });
                }
            }

            if (userRole === 'doctor') {
                try {
                    const scheduleData: any = await api.get(`/doctors/${authUser.userId}/schedule`);
                    if (scheduleData && isMounted.current) {
                        const schedule = scheduleData.schedule || {};
                        setSavedTimeZone(Object.keys(schedule).length ? scheduleData.timezone : undefined);
                        const parsedSchedule: any = {};
                        DAYS.forEach(day => {
                            const val = schedule[day];
                            if (val && val !== "OFF") {
                                const [start, end] = val.split('-');
                                parsedSchedule[day] = { active: true, start, end };
                            } else {
                                parsedSchedule[day] = { active: false, start: "09:00", end: "17:00" };
                            }
                        });
                        setWeeklySchedule(parsedSchedule);
                        scheduleRead = true;
                    }
                } catch { console.error("Schedule load error"); }
                try {
                    const calStatus: any = await api.get(`/doctors/${authUser.userId}/calendar/status`);
                    if (isMounted.current) setCalendarConnected(calStatus.connected);
                } catch { console.error("Calendar load error"); }
            }
        } catch (error: any) {
        console.error("Operation failed:", errorName(error));
        const msg = error?.message || String(error);
        
        // 🟢 STANDARD AUTH RULE
        if (msg.includes('401')) {
    // ─── SECURE STORAGE FIX ───
    // ORIGINAL: localStorage.clear();
    clearAllSensitive();
    navigate("/auth");
}
        
        // If it's a 404 on the PROFILE, that's also a security issue
        if (msg.includes('404')) {
            // ─── SECURE STORAGE FIX ───
            // ORIGINAL: localStorage.clear();
            clearAllSensitive();
            navigate("/auth");
        }
        } finally {
            if (isMounted.current) {
                setLoaded({ profile: profileRead, schedule: scheduleRead });
                setIsLoading(false);
            }
        }
        return profileRead;
    }

    const [avatarFile, setAvatarFile] = useState<File | null>(null);

    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        if (file.size > 5000000) {
            toast({ variant: "destructive", title: "File too large", description: "Max size is 5MB." });
            return;
        }

        setAvatarFile(file);

        const reader = new FileReader();
        reader.onload = (ev) => {
            setFormData(prev => ({ ...prev, avatar: ev.target?.result as string }));
        };
        reader.readAsDataURL(file);
    };

    const updateSchedule = (day: string, field: string, value: any) => {
        setWeeklySchedule((prev: any) => ({
            ...prev, [day]: { ...prev[day], [field]: value }
        }));
    };

    const handleSave = async () => {
        if (!loaded.profile) return;
        if (userRole === 'patient' && formData.birthDate && !isBirthDate(formData.birthDate)) {
            toast({ variant: "destructive", title: birthDateContent.invalidTitle, description: birthDateContent.invalidDescription.replace('{earliest}', earliestBirthDate) });
            return;
        }
        setIsSaving(true);
        try {
            const session = await fetchAuthSession();
            let finalAvatarKey = avatarFile ? "" : rawAvatarKey;

            // 1. S3 UPLOAD (If new file exists)
            if (avatarFile) {
                const resources = getRegionalResources();
                const s3Client = new S3Client({ 
                    region: resources.region, 
                    credentials: session.credentials 
                });

                const fileExt = avatarFile.name.split('.').pop();
                const folder = userRole === 'doctor' ? 'doctor' : 'patient';
                const newKey = `${folder}/${userId}/profile_picture.${fileExt}`;
                
                await s3Client.send(new PutObjectCommand({
                    Bucket: userRole === 'doctor' ? resources.buckets.doctor : resources.buckets.patient,
                    Key: newKey,
                    Body: new Uint8Array(await avatarFile.arrayBuffer()),
                    ContentType: avatarFile.type,
                    Tagging: "DataType=Biometric" 
                }));
                finalAvatarKey = newKey; 
            }

            // 2. PREPARE PAYLOAD
            // An empty field is sent only to remove a stored value; otherwise it would store something nobody chose.
            const entered = (...fields: (keyof typeof formData)[]) => Object.fromEntries(fields.filter(field => formData[field] || stored[field]).map(field => [field, formData[field]]));
            const basePayload: any = {
                ...entered('name', 'phone', 'address'),
                ...(Object.keys(changedPreferences).length ? { preferences: { ...stored.preferences, ...changedPreferences } } : {}),
            };

            if (finalAvatarKey) basePayload.avatar = finalAvatarKey;

            let profileReq;
            if (userRole === 'doctor') {
                profileReq = api.put(`/doctors/${userId}`, {
                    ...basePayload, 
                    doctorId: userId,
                    ...entered('specialization', 'bio'),
                });
            } else {
                profileReq = api.put(`/patients/${userId}`, {
                    ...basePayload, userId: userId, ...(formData.birthDate ? { dob: formData.birthDate } : {}),
                });
            }

            const promises = [profileReq];

            if (userRole === 'doctor' && loaded.schedule) {
                const finalSchedule: any = {};
                DAYS.forEach(day => {
                    const dayData = weeklySchedule[day] || { active: false, start: "09:00", end: "17:00" };
                    finalSchedule[day] = dayData.active ? `${dayData.start}-${dayData.end}` : "OFF";
                });
                promises.push(api.put(`/doctors/${userId}/schedule`, {
                    schedule: finalSchedule,
                    // Without a zone the service stores UTC, and patients would be offered shifted times.
                    timezone: browserTimeZone() ?? savedTimeZone,
                }));
            }

            await Promise.all(promises);

            // 🟢 FIX 1: Don't save Base64 to localStorage. 
            // Instead, wait for the backend to give us a fresh signed URL.
            await loadProfile(); 

            // 🟢 FIX 2: Trigger a global refresh WITHOUT the heavy Base64 data
            window.dispatchEvent(new Event("user-updated"));
            
            toast({ title: "Settings Saved", description: "Your profile has been updated." });
            setAvatarFile(null); // Clear the file state
            
        } catch (error: any) {
            console.error("Save failed:", errorName(error));
            const msg = error?.message || String(error);
            if (msg.includes('401')) {
                // ─── SECURE STORAGE FIX ───
            // ORIGINAL: localStorage.clear();
            clearAllSensitive();
                navigate("/auth");
            } else {
                toast({ variant: "destructive", title: "Error", description: serviceMessage(error) ?? rejectionReason(error) ?? "Could not save settings." });
                if (isAccountClosing(error)) await leaveClosingAccount();
            }
        } finally {
            setIsSaving(false);
        }
    };

    const handleLogout = useSignOut();
    const leaveErased = useSignOut('/auth', undefined, patientErased);
    const leaveDeleted = useSignOut('/auth', undefined, doctorErased);
    const leaveClosingAccount = useSignOut('/auth', accountClosingState);

    const reload = () => { setIsLoading(true); return loadProfile(); };
    const handleDiscard = async () => {
        if (await reload()) toast({ title: "Changes Discarded", description: "Form reset to saved values." });
    };

    const handleConnectCalendar = async () => {
        try {
            const res: any = await api.get(`/doctors/auth/google?id=${userId}`);
            if (res.url) window.location.href = res.url;
        } catch (e) { toast({ variant: "destructive", title: "Connection Failed" }); }
    };

    const handleDisconnectCalendar = async () => {
        setIsDisconnecting(true);
        try {
            await api.delete(`/doctors/${userId}/calendar`);
            setCalendarConnected(false);
            toast({ title: "Disconnected", description: "Google Calendar sync stopped." });
        } catch (e) { toast({ variant: "destructive", title: "Error" }); }
        finally { setIsDisconnecting(false); }
    };

    const handleExportData = async () => {
        setIsExporting(true);
        try {
            const data = await api.get('/me/export');
            const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `mediconnect-data-export-${new Date().toISOString().split('T')[0]}.json`;
            a.click();
            URL.revokeObjectURL(url);
            toast({ title: "Export Complete", description: "Your data has been downloaded as a FHIR R4 JSON bundle." });
        } catch (error: any) {
            if (isMfaStepUpRequired(error)) requestStepUp();
            else toast({ variant: "destructive", title: "Export Failed", description: error?.message || "Could not export your data." });
        } finally {
            setIsExporting(false);
        }
    };

    const handleDeleteAccount = async () => {
        if (userRole === 'patient') {
            const confirm = window.confirm("Are you absolutely sure? This cannot be undone.");
            if (!confirm) return;
            setIsErasing(true);
            try {
                const result = await api.delete('/me');
                if (result?.status === 'ERASED_WITH_RETENTION') {
                    toast({ ...patientErased, keepAfterSignOut: true });
                    leaveErased();
                } else {
                    setErasure(erasureAnswer(result));
                }
            } catch (e) {
                if (isMfaStepUpRequired(e)) requestStepUp();
                else setErasure(earlier => erasureFailure(e, earlier));
            } finally {
                setIsErasing(false);
            }
        } else if (closureStatus === "APPROVED_FOR_DELETION") {
            const confirm = window.confirm(
                privacyNotices.doctorErasureConfirmation
            );
            if (!confirm) return;
            setIsErasing(true);
            try {
                await api.delete(`/doctors/${userId}`);
                toast({ ...doctorErased, keepAfterSignOut: true });
                leaveDeleted();
            } catch (e: any) {
                toast({ variant: "destructive", title: "Error", description: e?.message || "Could not complete deletion." });
            } finally {
                setIsErasing(false);
            }
        } else {
            const confirm = window.confirm("Request account closure? An admin will review before deletion is allowed.");
            if (!confirm) return;
            setIsErasing(true);
            try {
                await api.post(`/doctors/${userId}/request-closure`, {});
                setClosureStatus("PENDING_CLOSURE");
                toast({ title: "Request Sent", description: "Admin will review your closure request." });
            } catch (e) {
                toast({ variant: "destructive", title: "Error", description: "Could not submit closure request." });
            } finally {
                setIsErasing(false);
            }
        }
    };

    return (
        <DashboardLayout
            title="Account Settings"
            subtitle={`Manage your ${userRole} profile`}
            userRole={userRole}
            userName={formData.name || localUser.name}
            userAvatar={formData.avatar || localUser.avatar}
            onLogout={handleLogout}
        >
            <SensitiveOperationMfaDialog open={mfaOpen} onOpenChange={setMfaOpen} onVerified={() => toast({ title: nativeMfaContent.verifiedTitle, description: nativeMfaContent.verifiedDescription })} />
            {isLoading ? (
                <SettingsSkeleton userRole={userRole} />
            ) : (
                <div className="max-w-4xl mx-auto space-y-6 animate-fade-in pb-10">
                    {userRole === 'doctor' && <CredentialStatusNotice status={credentials.status} note={credentials.note} />}
                    {!loaded.profile && <ListLoadError message={listFailures.profile} retryLabel={listFailures.retry} busy={isLoading} onRetry={() => void reload()} />}
                    {loaded.profile && <><ProfileInformationCard 
                        formData={formData} 
                        setFormData={setFormData} 
                        userRole={userRole} 
                        fileInputRef={fileInputRef} 
                        handleFileChange={handleFileChange} 
                    />

                    <DoctorProfessionalCard 
                        formData={formData} 
                        setFormData={setFormData} 
                        userRole={userRole} 
                    />

                    {userRole === 'doctor' && !loaded.schedule && <ListLoadError message={listFailures.workingHours} retryLabel={listFailures.retry} busy={isLoading} onRetry={() => void reload()} />}
                    {(userRole !== 'doctor' || loaded.schedule) && <DoctorScheduleCard 
                        weeklySchedule={weeklySchedule} 
                        updateSchedule={updateSchedule} 
                        DAYS={DAYS} 
                        TIME_OPTIONS={TIME_OPTIONS} 
                        userRole={userRole} 
                        timeZone={browserTimeZone() ?? savedTimeZone}
                        savedTimeZone={savedTimeZone}
                    />}

                    <IntegrationsAndAlertsCard 
                        preferences={preferences} 
                        setPreferences={setPreferences} 
                        calendarConnected={calendarConnected} 
                        handleConnectCalendar={handleConnectCalendar} 
                        handleDisconnectCalendar={handleDisconnectCalendar} 
                        disconnecting={isDisconnecting}
                        userRole={userRole} 
                    /></>}

                    {userRole === 'patient' && (
                        <div className="p-6 border border-blue-200 rounded-xl bg-blue-50/30">
                            <h3 className="text-lg font-bold text-blue-700">GDPR Data Portability</h3>
                            <p className="text-sm text-gray-600 mb-4">
                                Under GDPR Art. 20, you have the right to receive your personal data in a structured,
                                machine-readable format (FHIR R4 JSON). This includes your profile, vitals, appointments, and records.
                            </p>
                            <Button
                                variant="outline"
                                onClick={handleExportData}
                                disabled={isExporting}
                                className="border-blue-300 text-blue-700 hover:bg-blue-100"
                            >
                                {isExporting ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Download className="h-4 w-4 mr-2" />}
                                Export My Data
                            </Button>
                        </div>
                    )}

                    <div className="mt-12 p-6 border border-red-200 rounded-xl bg-red-50/30">
                        <h3 className="text-lg font-bold text-red-700">Danger Zone</h3>

                        {userRole === 'doctor' && closureStatus === "PENDING_CLOSURE" && (
                            <div className="flex items-start gap-2 p-3 rounded-lg bg-amber-50 border border-amber-200 mb-4">
                                <Loader2 className="h-4 w-4 text-amber-700 mt-0.5 flex-shrink-0 animate-spin" />
                                <div>
                                    <p className="text-sm font-medium text-amber-800">Closure Request Pending</p>
                                    <p className="text-xs text-amber-700">
                                        Your account closure request is being reviewed by an administrator.
                                        You can still log in and manage existing appointments during this time.
                                    </p>
                                </div>
                            </div>
                        )}

                        {userRole === 'doctor' && closureStatus === "APPROVED_FOR_DELETION" && (
                            <div className="flex items-start gap-2 p-3 rounded-lg bg-green-50 border border-green-200 mb-4">
                                <Save className="h-4 w-4 text-green-700 mt-0.5 flex-shrink-0" />
                                <div>
                                    <p className="text-sm font-medium text-green-800">Closure Approved</p>
                                    <p className="text-xs text-green-700">
                                        An administrator has approved your closure request. You may now finalize
                                        your account deletion. This action is permanent and cannot be undone.
                                    </p>
                                </div>
                            </div>
                        )}

                        {userRole === 'doctor' && closureStatus === "REJECTED" && (
                            <div className="flex items-start gap-2 p-3 rounded-lg bg-blue-50 border border-blue-200 mb-4">
                                <Save className="h-4 w-4 text-blue-600 mt-0.5 flex-shrink-0" />
                                <div>
                                    <p className="text-sm font-medium text-blue-800">Closure Request Rejected</p>
                                    <p className="text-xs text-blue-700">
                                        An administrator has rejected your previous closure request and reactivated your account.
                                        You may submit a new request if needed.
                                    </p>
                                </div>
                            </div>
                        )}

                        <div role="status">
                            {erasure && <div className="mb-4 space-y-1 rounded-lg border border-border bg-muted p-3 text-sm">
                                <p className="font-medium">{erasure.title}</p>
                                <p>{erasure.text}</p>
                            </div>}
                        </div>
                        <p className="text-sm text-gray-600 mb-4">
                            {userRole === 'doctor' && closureStatus === "APPROVED_FOR_DELETION"
                                ? "Your closure has been approved. Click below to permanently erase your identity."
                                : privacyNotices.accountErasure
                            }
                        </p>
                        <Button
                            variant="destructive"
                            onClick={handleDeleteAccount}
                            disabled={isErasing || closureStatus === "PENDING_CLOSURE" || (userRole === 'doctor' && !loaded.profile)}
                            className="bg-red-600 hover:bg-red-800 shadow-sm"
                        >
                            {userRole === 'patient'
                                ? 'Delete My Account'
                                : closureStatus === "APPROVED_FOR_DELETION"
                                    ? 'Finalize Account Deletion'
                                    : closureStatus === "PENDING_CLOSURE"
                                        ? 'Awaiting Admin Review...'
                                        : 'Request Account Closure'
                            }
                        </Button>
                    </div>

                    <div className="flex justify-end gap-4 sticky bottom-6 z-10">
                        <div className="bg-background/80 backdrop-blur-sm p-2 rounded-xl shadow-lg border border-border/50 flex gap-4">
                            <Button variant="ghost" onClick={handleDiscard} disabled={isSaving}>
                                Discard
                            </Button>
                            <Button onClick={handleSave} disabled={isSaving || !loaded.profile} className="min-w-[140px] shadow-md bg-blue-600 hover:bg-blue-700">
                                {isSaving ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Save className="h-4 w-4 mr-2" />}
                                Save Changes
                            </Button>
                        </div>
                    </div>
                </div>
            )}
        </DashboardLayout>
    );
}
