import { errorName } from "@/lib/error-name";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useSignOut } from "@/hooks/use-sign-out";
import { ScrollText, Search, Filter, RefreshCw } from "lucide-react";

import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { controlLabels } from "@/lib/control-labels";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { ListLoadError } from "@/components/ListLoadError";
import { api, HttpResponseError } from "@/lib/api";
import { auditContent, loadAuditPage, type AuditCursor, type AuditEntry } from "@/lib/audit-log";
import { getUser, clearAllSensitive } from "@/lib/secure-storage";

const getActionVariant = (action: string) => {
    if (action.includes('VIOLATION') || action.includes('HIJACK') || action.includes('FRAUD') || action.includes('SPOOF') || action.includes('UNAUTHORIZED') || action.includes('ILLEGAL')) return "destructive";
    if (action.startsWith('ADMIN_')) return "default";
    if (action.startsWith('CREATE') || action.startsWith('UPDATE')) return "secondary";
    return "outline";
};

export default function AdminAuditLogs() {
    const navigate = useNavigate();
    const { toast } = useToast();

    const [adminProfile] = useState(() => {
        const saved = getUser();
        return saved || { name: "Admin", avatar: null, role: "admin" };
    });

    const [isLoading, setIsLoading] = useState(true);
    const [logs, setLogs] = useState<AuditEntry[]>([]);
    const [lastEvaluatedKey, setLastEvaluatedKey] = useState<AuditCursor | null>(null);
    const [incomplete, setIncomplete] = useState(false);
    const [loadFailed, setLoadFailed] = useState(false);

    const [actionTypes, setActionTypes] = useState<string[]>([]);
    const [selectedAction, setSelectedAction] = useState("");
    const [actorId, setActorId] = useState("");

    // --- AUTH ERROR HANDLER ---
    const handleAuthError = (error: any) => {
        if (error?.message?.includes("401")) {
            clearAllSensitive();
            navigate("/auth");
            return true;
        }
        return false;
    };

    // --- FETCH ACTION TYPES ---
    const fetchActionTypes = async () => {
        try {
            const data = await api.get("/api/v1/admin/audit/logs/actions");
            setActionTypes(data.actions || []);
        } catch (error: any) {
            if (!handleAuthError(error)) {
                console.error("Failed to fetch action types:", errorName(error));
            }
        }
    };

    // --- FETCH AUDIT LOGS ---
    const fetchLogs = async (append = false, filter = { action: selectedAction, actorId }) => {
        try {
            setIsLoading(true);
            const page = await loadAuditPage(filter, append ? lastEvaluatedKey : null);
            setLogs((prev) => append ? [...prev, ...page.logs] : page.logs);
            setLastEvaluatedKey(page.lastEvaluatedKey ?? null);
            setIncomplete((prev) => page.complete === false || (append && prev));
            setLoadFailed(false);
        } catch (error: any) {
            if (!handleAuthError(error)) {
                // A failed first page leaves nothing to show; entries of another filter must not stay under this one.
                if (!append) { setLogs([]); setLastEvaluatedKey(null); setIncomplete(false); setLoadFailed(true); }
                const expired = append && error instanceof HttpResponseError && error.status === 400;
                toast({ title: "Error", description: expired ? auditContent.pageExpired : auditContent.loadFailed, variant: "destructive" });
            }
        } finally {
            setIsLoading(false);
        }
    };

    // --- INIT ---
    useEffect(() => {
        fetchActionTypes();
        fetchLogs();
    }, []);

    // --- SEARCH ---
    const handleSearch = () => {
        fetchLogs(false);
    };

    // --- CLEAR FILTERS ---
    const handleClearFilters = () => {
        setSelectedAction("");
        setActorId("");
        fetchLogs(false, { action: "", actorId: "" });
    };

    // --- LOAD MORE ---
    const handleLoadMore = () => {
        fetchLogs(true);
    };

    // --- LOGOUT ---
    const handleLogout = useSignOut("/auth");

    // --- SKELETON ROWS ---
    const SkeletonRow = () => (
        <TableRow>
            <TableCell><div className="animate-pulse h-4 w-32 bg-slate-200 rounded" /></TableCell>
            <TableCell><div className="animate-pulse h-4 w-20 bg-slate-200 rounded" /></TableCell>
            <TableCell><div className="animate-pulse h-5 w-24 bg-slate-200 rounded-full" /></TableCell>
            <TableCell><div className="animate-pulse h-4 w-20 bg-slate-200 rounded" /></TableCell>
            <TableCell><div className="animate-pulse h-4 w-48 bg-slate-200 rounded" /></TableCell>
            <TableCell><div className="animate-pulse h-4 w-16 bg-slate-200 rounded" /></TableCell>
        </TableRow>
    );

    return (
        <DashboardLayout
            title="HIPAA Audit Logs"
            subtitle="Review all system activity and compliance events"
            userRole="admin"
            userName={adminProfile.name}
            userAvatar={adminProfile.avatar}
            onLogout={handleLogout}
        >
            <div className="space-y-6 animate-fade-in pb-10">

                {/* HEADER */}
                <div className="flex items-center gap-2">
                    <ScrollText className="h-5 w-5 text-primary" />
                    <h2 className="text-lg font-semibold">Audit Trail</h2>
                    {!isLoading && !loadFailed && (
                        <span className="text-sm text-muted-foreground ml-2">
                            {auditContent.shown.replace("{count}", String(logs.length))}
                        </span>
                    )}
                </div>

                {loadFailed && <ListLoadError message={auditContent.loadFailed} retryLabel={auditContent.retry} busy={isLoading} onRetry={() => void fetchLogs()} />}
                {incomplete && <p role="status" className="rounded-xl border border-border bg-muted p-4 text-sm">{auditContent.logIncomplete}</p>}

                {/* FILTER CONTROLS */}
                <Card>
                    <CardHeader>
                        <CardTitle className="text-base flex items-center gap-2">
                            <Filter className="h-4 w-4" />
                            Filters
                        </CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="flex flex-col sm:flex-row gap-3 items-end">
                            <div className="flex-1 min-w-[200px]">
                                <label className="text-sm font-medium text-muted-foreground mb-1.5 block">
                                    Action Type
                                </label>
                                <Select value={selectedAction} onValueChange={setSelectedAction}>
                                    <SelectTrigger aria-label={controlLabels.actionType}>
                                        <SelectValue placeholder="All actions" />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {actionTypes.map((action) => (
                                            <SelectItem key={action} value={action}>
                                                {action}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </div>
                            <div className="flex-1 min-w-[200px]">
                                <label className="text-sm font-medium text-muted-foreground mb-1.5 block">
                                    Actor ID
                                </label>
                                <Input
                                    placeholder="Enter actor ID..."
                                    value={actorId}
                                    onChange={(e) => setActorId(e.target.value)}
                                    onKeyDown={(e) => e.key === "Enter" && handleSearch()}
                                />
                            </div>
                            <Button onClick={handleSearch} className="gap-2">
                                <Search className="h-4 w-4" />
                                Search
                            </Button>
                            <Button variant="outline" onClick={handleClearFilters} className="gap-2">
                                <RefreshCw className="h-4 w-4" />
                                Clear
                            </Button>
                        </div>
                    </CardContent>
                </Card>

                {/* AUDIT LOG TABLE */}
                <Card>
                    <CardContent className="p-0">
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead>Timestamp</TableHead>
                                    <TableHead>Actor ID</TableHead>
                                    <TableHead>Action</TableHead>
                                    <TableHead>{auditContent.person}</TableHead>
                                    <TableHead>Details</TableHead>
                                    <TableHead>Region</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {isLoading && logs.length === 0 ? (
                                    <>
                                        <SkeletonRow />
                                        <SkeletonRow />
                                        <SkeletonRow />
                                        <SkeletonRow />
                                        <SkeletonRow />
                                    </>
                                ) : loadFailed ? null : logs.length === 0 ? (
                                    <TableRow>
                                        <TableCell colSpan={6} className="text-center py-12 text-muted-foreground">
                                            No audit logs found matching the current filters.
                                        </TableCell>
                                    </TableRow>
                                ) : (
                                    logs.map((log, index) => (
                                        <TableRow key={`${log.timestamp}-${log.actorId}-${index}`}>
                                            <TableCell className="whitespace-nowrap text-sm">
                                                {new Date(log.timestamp).toLocaleString()}
                                            </TableCell>
                                            <TableCell className="font-mono text-sm" title={log.actorId}>
                                                {log.actorId?.substring(0, 8)}...
                                            </TableCell>
                                            <TableCell>
                                                <Badge variant={getActionVariant(log.action) as any}>
                                                    {log.action}
                                                </Badge>
                                            </TableCell>
                                            <TableCell className="font-mono text-sm" title={log.person}>
                                                {log.person.length > 8 ? `${log.person.substring(0, 8)}...` : log.person}
                                            </TableCell>
                                            <TableCell className="text-sm max-w-[300px] truncate" title={log.summary}>
                                                {log.summary}
                                            </TableCell>
                                            <TableCell className="text-sm">
                                                {log.region}
                                            </TableCell>
                                        </TableRow>
                                    ))
                                )}
                            </TableBody>
                        </Table>
                    </CardContent>
                </Card>

                {/* LOAD MORE */}
                {lastEvaluatedKey && (
                    <div className="flex justify-center">
                        <Button
                            variant="outline"
                            onClick={handleLoadMore}
                            disabled={isLoading}
                            className="gap-2"
                        >
                            {isLoading ? (
                                <RefreshCw className="h-4 w-4 animate-spin" />
                            ) : (
                                <RefreshCw className="h-4 w-4" />
                            )}
                            Load More
                        </Button>
                    </div>
                )}
            </div>
        </DashboardLayout>
    );
}
