import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useSignOut } from '@/hooks/use-sign-out';
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { CredentialReviews } from "@/components/admin/CredentialReviews";
import { ListLoadError } from "@/components/ListLoadError";
import { auditContent, loadAuditTrail, type AuditEntry } from "@/lib/audit-log";
import listCopy from "@/content/admin-users.json";
import { api, serviceMessage } from "@/lib/api";
import { reviewContent, shown } from "@/lib/credential-review";
import { getUser, clearAllSensitive } from "@/lib/secure-storage";
import { Users, UserX, UserCheck, Search, Shield, Eye, FileText } from "lucide-react";

/** Names an account in a dialog or message; its id when the name itself cannot be shown. */
const accountLabel = (name: unknown, id: string): string => {
    const readable = shown(name);
    return readable === reviewContent.protected || readable === reviewContent.notProvided ? `${readable} (${id})` : readable;
};

/** The service counts one page at a time: "50+" while more pages exist, and no number at all when a list is not known. */
const countText = (loading: boolean, failed: boolean, loaded: number, nextKey: unknown): string =>
    loading ? listCopy.countLoading : failed ? listCopy.countUnknown : `${loaded}${nextKey ? "+" : ""}`;

export default function AdminUsers() {
    const navigate = useNavigate();
    const { toast } = useToast();

    // --- User session ---
    const [profile] = useState<any>(() => {
        try {
            return getUser() || null;
        } catch (e) { return null; }
    });

    // --- Patients state ---
    const [patients, setPatients] = useState<any[]>([]);
    const [patientsFailed, setPatientsFailed] = useState(false);
    const [patientsLastKey, setPatientsLastKey] = useState<any>(null);
    const [loadingPatients, setLoadingPatients] = useState(true);
    const [loadingMorePatients, setLoadingMorePatients] = useState(false);

    // --- Doctors state ---
    const [doctors, setDoctors] = useState<any[]>([]);
    const [doctorsFailed, setDoctorsFailed] = useState(false);
    const [doctorsLastKey, setDoctorsLastKey] = useState<any>(null);
    const [loadingDoctors, setLoadingDoctors] = useState(true);
    const [loadingMoreDoctors, setLoadingMoreDoctors] = useState(false);

    // --- Suspend dialog state ---
    const [suspendDialogOpen, setSuspendDialogOpen] = useState(false);
    const [suspendTarget, setSuspendTarget] = useState<{ id: string; type: "patients" | "doctors"; name: string } | null>(null);
    const [suspendReason, setSuspendReason] = useState("");
    const [suspending, setSuspending] = useState(false);
    const [reactivating, setReactivating] = useState<string | null>(null);

    // --- Detail dialog state ---
    const [detailDialogOpen, setDetailDialogOpen] = useState(false);
    const [detailData, setDetailData] = useState<any>(null);
    const [detailType, setDetailType] = useState<"patient" | "doctor">("patient");
    const [loadingDetail, setLoadingDetail] = useState(false);
    const [auditTrail, setAuditTrail] = useState<AuditEntry[]>([]);
    const [trailNotice, setTrailNotice] = useState("");
    const [loadingAudit, setLoadingAudit] = useState(false);

    // --- Active tab ---
    const [activeTab, setActiveTab] = useState("patients");

    // --- View user detail ---
    // An answer counts only for the person whose details are open: a late one must not appear under somebody else.
    const detailRequest = useRef(0);
    const closeDetail = () => { detailRequest.current++; setDetailDialogOpen(false); };
    const viewUserDetail = async (id: string, type: "patient" | "doctor") => {
        const request = ++detailRequest.current;
        const current = () => detailRequest.current === request;
        try {
            setDetailData(null);
            setLoadingAudit(false);
            setLoadingDetail(true);
            setDetailType(type);
            setDetailDialogOpen(true);
            setAuditTrail([]);
            setTrailNotice("");

            const endpoint = type === "patient"
                ? `/api/v1/admin/users/patients/${id}`
                : `/api/v1/admin/users/doctors/${id}`;

            const data: any = await api.get(endpoint);
            if (!current()) return;
            setDetailData(data);

            // Also fetch audit trail
            setLoadingAudit(true);
            try {
                const trail = await loadAuditTrail(id);
                if (!current()) return;
                setAuditTrail(trail.logs);
                if (trail.complete === false) setTrailNotice(auditContent.trailIncomplete);
            } catch {
                if (current()) setTrailNotice(auditContent.trailFailed);
            } finally {
                if (current()) setLoadingAudit(false);
            }
        } catch (error: any) {
            if (!current()) return;
            if (!handleAuthError(error)) {
                toast({ variant: "destructive", title: "Error", description: error?.message || "Failed to load user details" });
            }
            setDetailDialogOpen(false);
        } finally {
            if (current()) setLoadingDetail(false);
        }
    };

    // --- Auth error handler ---
    const handleAuthError = (error: any) => {
        if (error?.message?.includes('401')) {
            clearAllSensitive();
            navigate("/auth");
            return true;
        }
        return false;
    };

    // --- Fetch patients ---
    const fetchPatients = async (isLoadMore = false) => {
        try {
            if (isLoadMore) setLoadingMorePatients(true);
            else setLoadingPatients(true);

            let url = `/api/v1/admin/users/patients`;
            if (isLoadMore && patientsLastKey) {
                url += `?start_key=${encodeURIComponent(JSON.stringify(patientsLastKey))}`;
            }

            const data: any = await api.get(url);
            if (!Array.isArray(data?.patients)) throw new Error('INVALID_USER_LIST');
            const newPatients = data.patients;

            setPatients(prev => isLoadMore ? [...prev, ...newPatients] : newPatients);
            setPatientsFailed(false);
            setPatientsLastKey(data.lastEvaluatedKey || null);
        } catch (error: any) {
            if (!handleAuthError(error)) {
                if (!isLoadMore) setPatientsFailed(true);
                toast({ variant: "destructive", title: "Error", description: serviceMessage(error) ?? listCopy.patientsFailed });
            }
        } finally {
            setLoadingPatients(false);
            setLoadingMorePatients(false);
        }
    };

    // --- Fetch doctors ---
    const fetchDoctors = async (isLoadMore = false) => {
        try {
            if (isLoadMore) setLoadingMoreDoctors(true);
            else setLoadingDoctors(true);

            let url = `/api/v1/admin/users/doctors`;
            if (isLoadMore && doctorsLastKey) {
                url += `?start_key=${encodeURIComponent(JSON.stringify(doctorsLastKey))}`;
            }

            const data: any = await api.get(url);
            if (!Array.isArray(data?.doctors)) throw new Error('INVALID_USER_LIST');
            const newDoctors = data.doctors;

            setDoctors(prev => isLoadMore ? [...prev, ...newDoctors] : newDoctors);
            setDoctorsFailed(false);
            setDoctorsLastKey(data.lastEvaluatedKey || null);
        } catch (error: any) {
            if (!handleAuthError(error)) {
                if (!isLoadMore) setDoctorsFailed(true);
                toast({ variant: "destructive", title: "Error", description: serviceMessage(error) ?? listCopy.doctorsFailed });
            }
        } finally {
            setLoadingDoctors(false);
            setLoadingMoreDoctors(false);
        }
    };

    // --- Initial load ---
    useEffect(() => {
        fetchPatients();
        fetchDoctors();
    }, []);

    // --- Suspend user ---
    const openSuspendDialog = (id: string, type: "patients" | "doctors", name: string) => {
        setSuspendTarget({ id, type, name });
        setSuspendReason("");
        setSuspendDialogOpen(true);
    };

    const handleSuspend = async () => {
        if (!suspendTarget || suspendReason.length < 10) return;

        try {
            setSuspending(true);
            await api.post(`/api/v1/admin/users/${suspendTarget.type}/${suspendTarget.id}/suspend`, { reason: suspendReason });

            toast({ title: "User Suspended", description: `${suspendTarget.name} has been suspended.` });
            setSuspendDialogOpen(false);

            // Refresh the relevant list
            if (suspendTarget.type === "patients") await fetchPatients();
            else await fetchDoctors();
        } catch (error: any) {
            if (!handleAuthError(error)) {
                toast({ variant: "destructive", title: "Suspend Failed", description: error?.message || "Failed to suspend user" });
            }
        } finally {
            setSuspending(false);
        }
    };

    // --- Reactivate user ---
    const handleReactivate = async (id: string, type: "patients" | "doctors", name: string) => {
        setReactivating(id);
        try {
            await api.post(`/api/v1/admin/users/${type}/${id}/reactivate`, { reason: "Reactivated by admin" });

            toast({ title: "User Reactivated", description: `${name} has been reactivated.` });

            if (type === "patients") await fetchPatients();
            else await fetchDoctors();
        } catch (error: any) {
            if (!handleAuthError(error)) {
                toast({ variant: "destructive", title: "Reactivate Failed", description: error?.message || "Failed to reactivate user" });
            }
        } finally {
            setReactivating(null);
        }
    };

    // --- Logout ---
    const handleLogout = useSignOut();

    // --- Status badge ---
    const renderStatusBadge = (status: string) => (
        <Badge
            variant={
                status === "ACTIVE" || status === "APPROVED"
                    ? "default"
                    : status === "SUSPENDED"
                        ? "destructive"
                        : "secondary"
            }
            className="text-xs"
        >
            {status}
        </Badge>
    );

    // --- Skeleton rows ---
    const renderSkeletonRows = (columns: number) => (
        Array.from({ length: 5 }).map((_, i) => (
            <TableRow key={`skeleton-${i}`}>
                {Array.from({ length: columns }).map((_, j) => (
                    <TableCell key={`skeleton-${i}-${j}`}>
                        <div className="h-4 w-24 animate-pulse rounded bg-muted" />
                    </TableCell>
                ))}
            </TableRow>
        ))
    );

    return (
        <DashboardLayout
            title="User Management"
            subtitle="Manage patients and doctors"
            userRole="admin"
            userName={profile?.name || "Admin"}
            userAvatar={profile?.avatar || ""}
            onLogout={handleLogout}
        >
            <div className="space-y-6">
                {/* Summary Cards */}
                <div className="grid gap-4 md:grid-cols-3">
                    <Card>
                        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                            <CardTitle className="text-sm font-medium">Total Patients</CardTitle>
                            <Users className="h-4 w-4 text-muted-foreground" />
                        </CardHeader>
                        <CardContent>
                            <div className="text-2xl font-bold">{countText(loadingPatients, patientsFailed, patients.length, patientsLastKey)}</div>
                        </CardContent>
                    </Card>
                    <Card>
                        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                            <CardTitle className="text-sm font-medium">Total Doctors</CardTitle>
                            <Shield className="h-4 w-4 text-muted-foreground" />
                        </CardHeader>
                        <CardContent>
                            <div className="text-2xl font-bold">{countText(loadingDoctors, doctorsFailed, doctors.length, doctorsLastKey)}</div>
                        </CardContent>
                    </Card>
                    <Card>
                        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                            <CardTitle className="text-sm font-medium">Total Users</CardTitle>
                            <Search className="h-4 w-4 text-muted-foreground" />
                        </CardHeader>
                        <CardContent>
                            <div className="text-2xl font-bold">{countText(loadingPatients || loadingDoctors, patientsFailed || doctorsFailed, patients.length + doctors.length, patientsLastKey || doctorsLastKey)}</div>
                        </CardContent>
                    </Card>
                </div>

                {/* Tabs */}
                <Tabs value={activeTab} onValueChange={setActiveTab}>
                    <TabsList>
                        <TabsTrigger value="patients">
                            <Users className="mr-2 h-4 w-4" />
                            Patients
                        </TabsTrigger>
                        <TabsTrigger value="doctors">
                            <Shield className="mr-2 h-4 w-4" />
                            Doctors
                        </TabsTrigger>
                    </TabsList>

                    {/* Patients Tab */}
                    <TabsContent value="patients">
                        <Card>
                            <CardHeader>
                                <CardTitle>Patients</CardTitle>
                            </CardHeader>
                            <CardContent>
                                {patientsFailed && <ListLoadError message={listCopy.patientsFailed} retryLabel={listCopy.retryPatients} busy={loadingPatients} onRetry={() => void fetchPatients()} />}
                                <Table>
                                    <TableHeader>
                                        <TableRow>
                                            <TableHead>Name</TableHead>
                                            <TableHead>Email</TableHead>
                                            <TableHead>Status</TableHead>
                                            <TableHead>Verified</TableHead>
                                            <TableHead>Created At</TableHead>
                                            <TableHead>Actions</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {loadingPatients ? (
                                            renderSkeletonRows(6)
                                        ) : patientsFailed && patients.length === 0 ? null : patients.length === 0 ? (
                                            <TableRow>
                                                <TableCell colSpan={6} className="text-center text-muted-foreground py-8">
                                                    No patients found
                                                </TableCell>
                                            </TableRow>
                                        ) : (
                                            patients.map((patient) => (
                                                <TableRow key={patient.id || patient.patientId}>
                                                    <TableCell className="font-medium">{shown(patient.name)}</TableCell>
                                                    <TableCell>{shown(patient.email)}</TableCell>
                                                    <TableCell>{renderStatusBadge(patient.status || "ACTIVE")}</TableCell>
                                                    <TableCell>
                                                        <Badge variant={patient.isIdentityVerified ? "default" : "secondary"} className="text-xs">
                                                            {patient.isIdentityVerified ? "Yes" : "No"}
                                                        </Badge>
                                                    </TableCell>
                                                    <TableCell>
                                                        {patient.createdAt
                                                            ? new Date(patient.createdAt).toLocaleDateString()
                                                            : "N/A"}
                                                    </TableCell>
                                                    <TableCell>
                                                        <div className="flex gap-2">
                                                            <Button
                                                                size="sm"
                                                                variant="outline"
                                                                onClick={() => viewUserDetail(patient.id || patient.patientId, "patient")}
                                                            >
                                                                <Eye className="mr-1 h-3 w-3" />
                                                                View
                                                            </Button>
                                                            {patient.status === "SUSPENDED" ? (
                                                                <Button
                                                                    size="sm"
                                                                    variant="outline"
                                                                    disabled={reactivating !== null}
                                                                    onClick={() =>
                                                                        handleReactivate(
                                                                            patient.id || patient.patientId,
                                                                            "patients",
                                                                            accountLabel(patient.name, patient.id || patient.patientId)
                                                                        )
                                                                    }
                                                                >
                                                                    <UserCheck className="mr-1 h-3 w-3" />
                                                                    Reactivate
                                                                </Button>
                                                            ) : (
                                                                <Button
                                                                    size="sm"
                                                                    variant="destructive"
                                                                    onClick={() =>
                                                                        openSuspendDialog(
                                                                            patient.id || patient.patientId,
                                                                            "patients",
                                                                            accountLabel(patient.name, patient.id || patient.patientId)
                                                                        )
                                                                    }
                                                                >
                                                                    <UserX className="mr-1 h-3 w-3" />
                                                                    Suspend
                                                                </Button>
                                                            )}
                                                        </div>
                                                    </TableCell>
                                                </TableRow>
                                            ))
                                        )}
                                    </TableBody>
                                </Table>

                                {patientsLastKey && (
                                    <div className="mt-4 flex justify-center">
                                        <Button
                                            variant="outline"
                                            onClick={() => fetchPatients(true)}
                                            disabled={loadingMorePatients}
                                        >
                                            {loadingMorePatients ? "Loading..." : "Load More"}
                                        </Button>
                                    </div>
                                )}
                            </CardContent>
                        </Card>
                    </TabsContent>

                    {/* Doctors Tab */}
                    <TabsContent value="doctors">
                        <CredentialReviews onAuthError={handleAuthError} onDecided={() => void fetchDoctors()} />
                        <Card>
                            <CardHeader>
                                <CardTitle>Doctors</CardTitle>
                            </CardHeader>
                            <CardContent>
                                {doctorsFailed && <ListLoadError message={listCopy.doctorsFailed} retryLabel={listCopy.retryDoctors} busy={loadingDoctors} onRetry={() => void fetchDoctors()} />}
                                <Table>
                                    <TableHeader>
                                        <TableRow>
                                            <TableHead>Name</TableHead>
                                            <TableHead>Specialization</TableHead>
                                            <TableHead>Verification Status</TableHead>
                                            <TableHead>Identity Verified</TableHead>
                                            <TableHead>Actions</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {loadingDoctors ? (
                                            renderSkeletonRows(5)
                                        ) : doctorsFailed && doctors.length === 0 ? null : doctors.length === 0 ? (
                                            <TableRow>
                                                <TableCell colSpan={5} className="text-center text-muted-foreground py-8">
                                                    No doctors found
                                                </TableCell>
                                            </TableRow>
                                        ) : (
                                            doctors.map((doctor) => (
                                                <TableRow key={doctor.id || doctor.doctorId}>
                                                    <TableCell className="font-medium">{shown(doctor.name)}</TableCell>
                                                    <TableCell>{doctor.specialization || "N/A"}</TableCell>
                                                    <TableCell>
                                                        {renderStatusBadge(doctor.verificationStatus || doctor.status || "PENDING")}
                                                    </TableCell>
                                                    <TableCell>
                                                        <Badge
                                                            variant={doctor.isIdentityVerified ? "default" : "secondary"}
                                                            className="text-xs"
                                                        >
                                                            {doctor.isIdentityVerified ? "Yes" : "No"}
                                                        </Badge>
                                                    </TableCell>
                                                    <TableCell>
                                                        <div className="flex gap-2">
                                                            <Button
                                                                size="sm"
                                                                variant="outline"
                                                                onClick={() => viewUserDetail(doctor.id || doctor.doctorId, "doctor")}
                                                            >
                                                                <Eye className="mr-1 h-3 w-3" />
                                                                View
                                                            </Button>
                                                            {(doctor.verificationStatus || doctor.status) === "SUSPENDED" ? (
                                                                <Button
                                                                    size="sm"
                                                                    variant="outline"
                                                                    disabled={reactivating !== null}
                                                                    onClick={() =>
                                                                        handleReactivate(
                                                                            doctor.id || doctor.doctorId,
                                                                            "doctors",
                                                                            accountLabel(doctor.name, doctor.id || doctor.doctorId)
                                                                        )
                                                                    }
                                                                >
                                                                    <UserCheck className="mr-1 h-3 w-3" />
                                                                    Reactivate
                                                                </Button>
                                                            ) : (
                                                                <Button
                                                                    size="sm"
                                                                    variant="destructive"
                                                                    onClick={() =>
                                                                        openSuspendDialog(
                                                                            doctor.id || doctor.doctorId,
                                                                            "doctors",
                                                                            accountLabel(doctor.name, doctor.id || doctor.doctorId)
                                                                        )
                                                                    }
                                                                >
                                                                    <UserX className="mr-1 h-3 w-3" />
                                                                    Suspend
                                                                </Button>
                                                            )}
                                                        </div>
                                                    </TableCell>
                                                </TableRow>
                                            ))
                                        )}
                                    </TableBody>
                                </Table>

                                {doctorsLastKey && (
                                    <div className="mt-4 flex justify-center">
                                        <Button
                                            variant="outline"
                                            onClick={() => fetchDoctors(true)}
                                            disabled={loadingMoreDoctors}
                                        >
                                            {loadingMoreDoctors ? "Loading..." : "Load More"}
                                        </Button>
                                    </div>
                                )}
                            </CardContent>
                        </Card>
                    </TabsContent>
                </Tabs>
            </div>

            {/* Suspend Dialog */}
            <Dialog open={suspendDialogOpen} onOpenChange={open => { if (!suspending) setSuspendDialogOpen(open); }}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Suspend User</DialogTitle>
                    </DialogHeader>
                    <div className="space-y-4 py-4">
                        <p className="text-sm text-muted-foreground">
                            You are about to suspend <span className="font-semibold">{suspendTarget?.name}</span>.
                            Please provide a reason for this action.
                        </p>
                        <Textarea
                            placeholder="Enter reason for suspension (minimum 10 characters)..."
                            value={suspendReason}
                            onChange={(e) => setSuspendReason(e.target.value)}
                            rows={4}
                        />
                        {suspendReason.length > 0 && suspendReason.length < 10 && (
                            <p className="text-xs text-destructive">
                                Reason must be at least 10 characters ({suspendReason.length}/10)
                            </p>
                        )}
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setSuspendDialogOpen(false)} disabled={suspending}>
                            Cancel
                        </Button>
                        <Button
                            variant="destructive"
                            onClick={handleSuspend}
                            disabled={suspendReason.length < 10 || suspending}
                        >
                            {suspending ? "Suspending..." : "Confirm Suspend"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* User Detail Dialog */}
            <Dialog open={detailDialogOpen} onOpenChange={open => { if (!open) closeDetail(); }}>
                <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
                    <DialogHeader>
                        <DialogTitle>
                            {detailType === "patient" ? "Patient" : "Doctor"} Details
                        </DialogTitle>
                    </DialogHeader>
                    {loadingDetail ? (
                        <div className="space-y-3 py-4">
                            {Array.from({ length: 4 }).map((_, i) => (
                                <div key={i} className="h-4 w-full animate-pulse rounded bg-muted" />
                            ))}
                        </div>
                    ) : detailData ? (
                        <div className="space-y-4 py-4">
                            <div className="grid grid-cols-2 gap-3 text-sm">
                                <div>
                                    <span className="text-muted-foreground">Name:</span>
                                    <p className="font-medium">{shown(detailData.name)}</p>
                                </div>
                                <div>
                                    <span className="text-muted-foreground">Email:</span>
                                    <p className="font-medium">{shown(detailData.email)}</p>
                                </div>
                                <div>
                                    <span className="text-muted-foreground">Status:</span>
                                    <p>{renderStatusBadge(detailData.status || detailData.verificationStatus || "ACTIVE")}</p>
                                </div>
                                <div>
                                    <span className="text-muted-foreground">Created:</span>
                                    <p className="font-medium">
                                        {detailData.createdAt ? new Date(detailData.createdAt).toLocaleString() : "N/A"}
                                    </p>
                                </div>
                                {detailType === "doctor" && (
                                    <>
                                        <div>
                                            <span className="text-muted-foreground">Specialization:</span>
                                            <p className="font-medium">{detailData.specialization || "N/A"}</p>
                                        </div>
                                        <div>
                                            <span className="text-muted-foreground">License:</span>
                                            <p className="font-medium">{detailData.licenseNumber || "N/A"}</p>
                                        </div>
                                    </>
                                )}
                                {detailType === "patient" && (
                                    <>
                                        <div>
                                            <span className="text-muted-foreground">Verified:</span>
                                            <p className="font-medium">{detailData.isIdentityVerified ? "Yes" : "No"}</p>
                                        </div>
                                        <div>
                                            <span className="text-muted-foreground">Region:</span>
                                            <p className="font-medium">{detailData.region || "N/A"}</p>
                                        </div>
                                    </>
                                )}
                            </div>

                            {/* Audit Trail Section */}
                            <div className="border-t pt-4">
                                <h4 className="text-sm font-semibold flex items-center gap-2 mb-3">
                                    <FileText className="h-4 w-4" />
                                    Audit Trail (HIPAA)
                                </h4>
                                {trailNotice && <p role="status" className="mb-2 text-sm">{trailNotice}</p>}
                                {loadingAudit ? (
                                    <div className="space-y-2">
                                        {Array.from({ length: 3 }).map((_, i) => (
                                            <div key={i} className="h-3 w-full animate-pulse rounded bg-muted" />
                                        ))}
                                    </div>
                                ) : auditTrail.length === 0 ? (
                                    !trailNotice && <p className="text-sm text-muted-foreground">{auditContent.trailEmpty}</p>
                                ) : (
                                    <div tabIndex={0} role="region" aria-label={auditContent.trailLabel} className="max-h-48 overflow-y-auto space-y-1">
                                        {auditTrail.map((log, idx) => (
                                            <div key={idx} className="flex justify-between items-center text-xs border-b pb-1">
                                                <Badge variant="secondary" className="text-[10px]">{log.action}</Badge>
                                                <span className="text-muted-foreground truncate mx-2 flex-1">{log.summary}</span>
                                                <span className="text-muted-foreground whitespace-nowrap">
                                                    {log.timestamp ? new Date(log.timestamp).toLocaleString() : ""}
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>
                    ) : null}
                    <DialogFooter>
                        <Button variant="outline" onClick={closeDetail}>Close</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </DashboardLayout>
    );
}
