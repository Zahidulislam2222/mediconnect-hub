import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { getCurrentUser, signOut, fetchAuthSession } from 'aws-amplify/auth';
import {
  Users,
  Clock,
  Calendar,
  MoreVertical,
  Video,
  Loader2,
  TrendingUp,
  Activity,
  Star,
  CreditCard,
  Stethoscope
} from "lucide-react";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { api } from "@/lib/api";
import { getUser, setUser as setStoredUser, clearAllSensitive } from "@/lib/secure-storage";
import { DoctorEarnings } from "@/components/subscription/DoctorEarnings";

// Helper: Smart Initials
const getInitials = (name: string) => {
  if (!name) return "PT";
  const cleanName = name.trim();
  const parts = cleanName.split(" ");
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return cleanName.substring(0, 2).toUpperCase();
};

export default function DoctorDashboard() {
  const navigate = useNavigate();
  const { toast } = useToast();

  const [appointments, setAppointments] = useState<any[]>([]);
  // 🟢 NEW: Store real patient profiles here (Secure S3 Links)
  const [patientDirectory, setPatientDirectory] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const [doctorProfile, setDoctorProfile] = useState(() => {
    // ─── SECURE STORAGE FIX: Read from encrypted storage ───
    // ORIGINAL: const saved = localStorage.getItem('user'); return saved ? JSON.parse(saved) : ...
    const saved = getUser();
    return saved || { name: "Doctor", role: "doctor" };
  });

  useEffect(() => {
    loadDashboardData();
  }, []);

  const loadDashboardData = async () => {
    try {
      setIsLoading(true);
      const session = await fetchAuthSession();
      const token = session.tokens?.idToken?.toString();
      const user = await getCurrentUser();
      const userId = user.userId;

      if (!token) return;

      // 🟢 REST FIX: Use correct /doctors/:id and /appointments routes
      const [profileData, scheduleData] = await Promise.all([
        api.get(`/doctors/${userId}`).catch(() => null),
        api.get(`/appointments?doctorId=${userId}`).catch(() => null)
      ]);

      // 1. Handle Doctor Profile
      if (profileData) {
        // DynamoDB return structure handling
        const data: any = profileData;
        let myProfile = data.Item || (data.doctors ? data.doctors.find((d: any) => d.doctorId === userId) : data);
        
        if (myProfile && myProfile.name) {
          setDoctorProfile(prev => ({ ...prev, ...myProfile }));
          // ─── SECURE STORAGE FIX ───
          // ORIGINAL: const currentLocal = JSON.parse(localStorage.getItem('user') || '{}');
          // ORIGINAL: localStorage.setItem('user', JSON.stringify({ ...currentLocal, ...myProfile }));
          const currentLocal = getUser() || {};
          setStoredUser({ ...currentLocal, ...myProfile });
        }
      }

      // 2. Handle Schedule
      if (scheduleData) {
        const data: any = scheduleData;
        let list = [];
        if (Array.isArray(data)) list = data;
        else if (data.existingBookings) list = data.existingBookings;

        // FILTER: Today's Appointments Only
        const startOfToday = new Date();
        startOfToday.setHours(0, 0, 0, 0);
        const endOfToday = new Date();
        endOfToday.setHours(23, 59, 59, 999);

        const sorted = list
          .filter((a: any) => {
            // HYBRID READ: Support FHIR resource.start AND Legacy timeSlot
            const timeSlot = a.resource?.start || a.timeSlot;
            const status = a.resource?.status || a.status;

            if (!timeSlot) return false;
            if (isNaN(new Date(timeSlot).getTime())) return false;
            if (['CANCELLED', 'COMPLETED', 'REJECTED', 'cancelled'].includes(status)) return false;

            const aptDate = new Date(timeSlot);
            return aptDate >= startOfToday && aptDate <= endOfToday;
          })
          .sort((a: any, b: any) => {
            // Prioritize arrived patients
            if (a.patientArrived && !b.patientArrived) return -1;
            if (!a.patientArrived && b.patientArrived) return 1;
            
            const tA = a.resource?.start || a.timeSlot;
            const tB = b.resource?.start || b.timeSlot;
            return new Date(tA).getTime() - new Date(tB).getTime();
          });

        setAppointments(sorted);

        // 🟢 3. REAL PATIENT LOOKUP (Source of Truth for Avatars)
        const uniquePatientIds = [...new Set(sorted.map((a: any) => a.patientId))];

        if (uniquePatientIds.length > 0) {
          // Parallel fetch to /patients/:id (which returns signed S3 URLs)
          const profilePromises = uniquePatientIds.map(pid =>
            api.get(`/patients/${pid}`).catch(() => null)
          );

          const profilesData = await Promise.all(profilePromises);

          const cleanProfiles = profilesData
            .filter(p => p !== null)
            .map((p: any) => p.Item || p);

          setPatientDirectory(cleanProfiles);
        }
      }

    } catch (error: any) {
        console.error("Load Error:", error);
        const msg = error?.message || String(error);
        
        // ONLY log out if the backend explicitly says you are unauthorized/deleted
        if (msg.includes('401')) {
    // ─── SECURE STORAGE FIX ───
    // ORIGINAL: localStorage.clear();
    clearAllSensitive();
    navigate("/auth");
} else {

    toast({ variant: "destructive", title: "Error", description: msg });
}
    } finally {
      setIsLoading(false);
    }
  };

  const handleJoinConsultation = (apt: any) => {
    // 🟢 PASS PATIENT NAME SAFELY
    const details = getPatientDetails(apt);
    navigate(`/consultation?appointmentId=${apt.appointmentId}&patientName=${encodeURIComponent(details.name)}`);
  };

  // SKELETON LOADING
  const SkeletonRow = () => (
    <div className="flex items-center justify-between p-4 rounded-xl border border-border bg-card animate-pulse">
      <div className="flex items-center gap-4">
        <div className="h-12 w-12 rounded-full bg-muted"></div>
        <div className="space-y-2">
          <div className="h-4 w-32 bg-muted rounded"></div>
          <div className="h-3 w-24 bg-muted rounded"></div>
        </div>
      </div>
      <div className="h-8 w-16 bg-muted rounded"></div>
    </div>
  );

  // 🟢 HELPER: Merge Appointment Data with Directory Data
  const getPatientDetails = (apt: any) => {
    const realProfile = patientDirectory.find((p: any) => p.patientId === apt.patientId);
    return {
      name: realProfile?.name || apt.patientName || "Unknown Patient",
      avatar: realProfile?.avatar, // Secure Signed URL from backend
      reason: apt.reason || apt.description || "General Checkup"
    };
  };

  return (
    <DashboardLayout
      title={`Welcome, ${doctorProfile.name}`}
      subtitle="Here is your daily practice overview"
      userRole="doctor"
      userName={doctorProfile.name}
      userAvatar={doctorProfile.avatar}
      onLogout={async () => {
        await signOut();
        // ─── SECURE STORAGE FIX ───
        // ORIGINAL: localStorage.clear();
        clearAllSensitive();
        window.location.href = "/";
      }}
    >
      <div className="space-y-6 animate-fade-in pb-10">

        {/* 1. METRICS */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
          <Card className="shadow-card border-border rounded-2xl">
            <CardContent className="p-6">
              <div className="flex justify-between items-start">
                <div>
                  <p className="text-sm font-medium text-muted-foreground">Today's Visits</p>
                  <h3 className="text-2xl font-display font-bold mt-2">{appointments.length}</h3>
                </div>
                <div className="p-2.5 bg-primary/10 rounded-xl">
                  <Users className="h-5 w-5 text-primary" />
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="shadow-card border-border rounded-2xl">
            <CardContent className="p-6">
              <div className="flex justify-between items-start">
                <div>
                  <p className="text-sm font-medium text-muted-foreground">Patient Satisfaction</p>
                  <h3 className="text-2xl font-display font-bold mt-2">4.9/5.0</h3>
                </div>
                <div className="p-2.5 bg-yellow-500/10 rounded-xl">
                  <Star className="h-5 w-5 text-yellow-600" />
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="shadow-card border-border rounded-2xl">
            <CardContent className="p-6">
              <div className="flex justify-between items-start">
                <div>
                  <p className="text-sm font-medium text-muted-foreground">Revenue (Est)</p>
                  <h3 className="text-2xl font-display font-bold mt-2">
                    ${(appointments.length * 50).toLocaleString()}
                  </h3>
                </div>
                <div className="p-2.5 bg-emerald-500/10 rounded-xl">
                  <TrendingUp className="h-5 w-5 text-emerald-600" />
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* 2. MAIN LAYOUT */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

          {/* LEFT: SCHEDULE */}
          <Card className="lg:col-span-2 shadow-card border-border rounded-2xl h-fit">
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <div className="space-y-1">
                <CardTitle className="font-display">Today's Schedule</CardTitle>
                <CardDescription>Your upcoming appointments for today</CardDescription>
              </div>
              <Button variant="outline" size="sm" className="rounded-xl" onClick={loadDashboardData} disabled={isLoading}>
                {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : "Refresh"}
              </Button>
            </CardHeader>
            <CardContent>
              {isLoading ? (
                <div className="space-y-4">
                  <SkeletonRow /><SkeletonRow /><SkeletonRow />
                </div>
              ) : appointments.length === 0 ? (
                <div className="text-center py-12 text-muted-foreground bg-muted/10 rounded-xl border border-dashed">
                  <Calendar className="h-12 w-12 mx-auto mb-3 opacity-20" />
                  <p>No appointments remaining for today.</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {appointments.map((apt: any) => {
                    const details = getPatientDetails(apt);
                    const timeSlot = apt.resource?.start || apt.timeSlot;

                    return (
                      <div
                        key={apt.appointmentId}
                        className={cn(
                          "flex flex-col sm:flex-row sm:items-center justify-between p-4 rounded-xl border transition-all bg-card group gap-3",
                          apt.patientArrived ? "border-green-500/50 bg-green-50/10" : "border-border hover:shadow-md"
                        )}
                      >
                        <div className="flex items-center gap-3 sm:gap-4 min-w-0">
                          <div className="relative flex-shrink-0">
                            <Avatar className="h-10 w-10 sm:h-12 sm:w-12 border-2 border-background shadow-sm">
                              <AvatarImage src={details.avatar} className="object-cover" />
                              <AvatarFallback className="bg-primary/10 text-primary font-bold">
                                {getInitials(details.name)}
                              </AvatarFallback>
                            </Avatar>

                            {/* Patient Ready Indicator */}
                            {apt.patientArrived && (
                              <span className="absolute -bottom-1 -right-1 h-4 w-4 bg-green-500 border-2 border-white rounded-full animate-pulse shadow-sm" title="Patient Online" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <h4 className="font-semibold text-base sm:text-lg group-hover:text-primary transition-colors truncate">{details.name}</h4>
                            <div className="flex flex-wrap items-center gap-2 sm:gap-3 text-sm text-muted-foreground mt-1">
                              <span className="flex items-center gap-1 bg-muted px-2 py-0.5 rounded text-xs font-medium">
                                <Clock className="h-3 w-3" />
                                {new Date(timeSlot).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                              </span>
                              <span className="flex items-center gap-1 text-xs truncate max-w-[120px] sm:max-w-none">
                                <Stethoscope className="h-3 w-3 flex-shrink-0" />
                                {details.reason}
                              </span>
                              {apt.paymentStatus === 'paid' && (
                                <span className="flex items-center gap-1 text-emerald-600 text-xs font-medium">
                                  <CreditCard className="h-3 w-3" /> Paid
                                </span>
                              )}
                              {apt.patientArrived && <span className="text-xs font-bold text-green-600">Online</span>}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 sm:flex-shrink-0">
                          <Button
                            size="sm"
                            onClick={() => handleJoinConsultation(apt)}
                            className={cn("shadow-sm flex-1 sm:flex-none", apt.patientArrived ? "bg-green-600 hover:bg-green-700 animate-pulse" : "bg-accent text-accent-foreground")}
                          >
                            <Video className="h-4 w-4 mr-2" /> {apt.patientArrived ? "Join Now" : "Join"}
                          </Button>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="ghost" size="icon" className="flex-shrink-0"><MoreVertical className="h-4 w-4" /></Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem onClick={() => navigate(`/patient-records`, { state: { patientId: apt.patientId } })}>
                                View Patient Record
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>

          {/* RIGHT: INSIGHTS */}
          <div className="space-y-6">
            <Card className="bg-foreground text-background border-none shadow-elevated overflow-hidden relative">
              <CardContent className="p-6 relative z-10">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="font-bold text-lg">Practice Health</h3>
                  <Activity className="h-5 w-5 opacity-80" />
                </div>
                <div className="space-y-4">
                  <div className="flex justify-between items-center text-sm border-b border-white/20 pb-2">
                    <span className="opacity-90">Today's Load</span>
                    <span className="font-bold text-xl">{appointments.length}</span>
                  </div>
                  <div className="flex justify-between items-center text-sm border-b border-white/20 pb-2">
                    <span className="opacity-90">Pending Reports</span>
                    <span className="font-bold text-xl">0</span>
                  </div>
                  <div className="flex justify-between items-center text-sm">
                    <span className="opacity-90">Compliance</span>
                    <Badge variant="secondary" className="bg-emerald-400/20 text-emerald-50 hover:bg-emerald-400/30 border-none">100%</Badge>
                  </div>
                </div>
              </CardContent>
              <div className="absolute -bottom-10 -right-10 w-32 h-32 bg-white/10 rounded-full blur-2xl"></div>
            </Card>

            {/* Tier, rate and earnings (T3-11); honest empty and unavailable states. */}
            <DoctorEarnings />
          </div>
        </div>
      </div>
    </DashboardLayout>
  );
}