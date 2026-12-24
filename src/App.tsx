import privacyNotices from '@/content/privacy-notices.json';
import { idleSignOutMs } from '@/lib/session-policy';
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, HashRouter, Routes, Route, Outlet, Navigate, useLocation } from "react-router-dom";
import { Capacitor } from "@capacitor/core";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import shellContent from "./content/application-shell.json";
import { getGdprConsent, type GdprConsent } from "./lib/consent";
import { PushInitializer } from './components/app/PushInitializer';
import { useReservedBottomSpace } from './hooks/use-reserved-bottom-space';
import { useSignOut } from './hooks/use-sign-out';
import { SigningOutGate } from './components/app/SigningOutGate';
import { sessionAccess } from './lib/session-identity';
import { noteSessionActivity } from "./lib/signed-in-client";

// Page Imports
import { isJourneyApplicationPath } from './config/journey-routing';
import { journey } from './content/journey';
const JourneyApp = lazy(() => import('./components/journey/JourneyApp'));
import './styles/journey.css';
import Auth from "./pages/Auth";
import PatientDashboard from "./pages/PatientDashboard";
import DoctorDashboard from "./pages/DoctorDashboard";
import ConsultationRoom from "./pages/ConsultationRoom";
import SymptomChecker from "./pages/SymptomChecker";
import HealthRecords from "./pages/HealthRecords";
import Pharmacy from "./pages/Pharmacy";
import PharmacyScanner from "./pages/pharmacy/PharmacyScanner";
import KnowledgeBase from "./pages/KnowledgeBase";
import KnowledgeBasePost from "./pages/KnowledgeBasePost";
import Appointments from "./pages/Appointments";
import Messages from "./pages/Messages";
import Settings from "./pages/Settings";
import PatientQueue from "./pages/PatientQueue";
import Analytics from "./pages/Analytics";
import PrivacyPolicy from "./pages/PrivacyPolicy";
import TermsOfService from "./pages/TermsOfService";
import HipaaCompliance from "./pages/HipaaCompliance";
import AdminStaffAuth from "./pages/AdminStaffAuth";
import NotFound from "./pages/NotFound";
import Billing from "./pages/Billing";
import Subscription from "./pages/Subscription";
import PatientRecords from "./pages/PatientRecords";
import Prescriptions from "./pages/Prescriptions";
import LiveMonitoring from "./pages/LiveMonitoring";
import ClinicalTools from "./pages/ClinicalTools";

// Admin Pages
import AdminDashboard from "./pages/admin/AdminDashboard";
import AdminUsers from "./pages/admin/AdminUsers";
import AdminAuditLogs from "./pages/admin/AdminAuditLogs";
import AdminSystemHealth from "./pages/admin/AdminSystemHealth";
import AdminClosures from "./pages/admin/AdminClosures";

// Staff Pages
import StaffDashboard from "./pages/staff/StaffDashboard";
import StaffSchedule from "./pages/staff/StaffSchedule";
import StaffTasks from "./pages/staff/StaffTasks";
import StaffDirectory from "./pages/staff/StaffDirectory";

// Context Provider
import { CheckoutProvider } from "./context/CheckoutContext";
import { SubscriptionProvider } from "./context/SubscriptionContext";
import { VerifiedSession, VerifiedRole as RoleGuard } from "./context/VerifiedSession";
import { ChatWidget } from "./components/chat/ChatWidget";
import { IsolatedFeature } from "./components/IsolatedFeature";

const Router = Capacitor.isNativePlatform() ? HashRouter : BrowserRouter;
const queryClient = new QueryClient();

// =========================================================================
// GDPR GUARD: Granular Cookie & Consent Banner (GDPR Art. 7)
// =========================================================================
const GdprBanner = () => {
  const [consent, setConsent] = useState<GdprConsent | null>(getGdprConsent());
  const [showCustomize, setShowCustomize] = useState(false);
  const [functional, setFunctional] = useState(false);
  const [analytics, setAnalytics] = useState(false);
  const banner = useRef<HTMLDivElement>(null);
  useReservedBottomSpace(banner, !consent);

  if (consent) return null;

  const saveConsent = (fn: boolean, an: boolean) => {
    const c: GdprConsent = { essential: true, functional: fn, analytics: an, timestamp: new Date().toISOString() };
    localStorage.setItem('gdpr_consent', JSON.stringify(c));
    setConsent(c);
    window.location.reload();
  };

  return (
    <div ref={banner} className="fixed bottom-0 w-full z-[9999]">
      <div className="mx-4 mb-4 sm:mx-6 sm:mb-6 max-w-2xl sm:ml-auto">
        <div className="rounded-2xl bg-foreground/95 backdrop-blur-xl text-background p-5 shadow-elevated border border-white/10">
          <p className="text-sm mb-4 text-background/80 leading-relaxed">
            {privacyNotices.cookieStorage}{' '}
            See our <a href="/privacy-policy" className="underline text-primary-foreground/90 hover:text-primary-foreground">Privacy Policy</a>.
          </p>
          {showCustomize ? (
            <div className="space-y-2.5 mb-4">
              <label className="flex items-center gap-2.5 text-sm">
                <input type="checkbox" checked disabled className="rounded accent-primary" />
                <span className="text-background/70">Essential (required for the app to function)</span>
              </label>
              <label className="flex items-center gap-2.5 text-sm cursor-pointer">
                <input type="checkbox" checked={functional} onChange={(e) => setFunctional(e.target.checked)} className="rounded accent-primary" />
                <span className="text-background/70">Functional (push notifications, real-time features)</span>
              </label>
              <label className="flex items-center gap-2.5 text-sm cursor-pointer">
                <input type="checkbox" checked={analytics} onChange={(e) => setAnalytics(e.target.checked)} className="rounded accent-primary" />
                <span className="text-background/70">{privacyNotices.analyticsLabel}</span>
              </label>
            </div>
          ) : null}
          <div className="flex flex-col sm:flex-row gap-2">
            {!showCustomize && (
              <button onClick={() => setShowCustomize(true)} className="text-background/50 hover:text-background/80 text-sm font-medium mr-4 transition-colors">
                Customize
              </button>
            )}
            {showCustomize && (
              <button onClick={() => saveConsent(functional, analytics)} className="bg-background/10 hover:bg-background/20 px-5 py-2.5 rounded-xl font-semibold text-sm transition-colors text-background">
                Accept Selected
              </button>
            )}
            {/* Refusing takes one click and looks the same as accepting. */}
            {([[privacyNotices.essentialOnly, false], [privacyNotices.acceptAll, true]] as const).map(([label, optional]) => (
              <button key={label} onClick={() => saveConsent(optional, optional)} className="bg-accent px-5 py-2.5 rounded-xl font-semibold text-sm text-accent-foreground shadow-sm hover:shadow-md transition-all">
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

// =========================================================================
// 🏥 HIPAA GUARD: 15-Min Auto-Logout & Tab Blur Visual Privacy
// =========================================================================
const idleState = { message: sessionAccess.idleMessage };
const HipaaGuard = ({ children }: { children: React.ReactNode }) => {
  const endIdleSession = useSignOut(sessionAccess.loginPath, idleState);
  const [isBlurred, setIsBlurred] = useState(false);

  // 1. Tab Blur (Visual Privacy)
  useEffect(() => {
    const handleVisibilityChange = () => {
      setIsBlurred(document.hidden);
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, []);

  // 2. Idle sign-out (Session Security): the limit is a validated setting (T7-24, src/config/session-policy.json).
  useEffect(() => {
    let timeoutId: ReturnType<typeof setTimeout>;
    const INACTIVITY_LIMIT = idleSignOutMs();

    const resetTimer = () => {
      clearTimeout(timeoutId);
      noteSessionActivity();
      timeoutId = setTimeout(() => {
        void endIdleSession();
        localStorage.removeItem('userRegion');
      }, INACTIVITY_LIMIT);
    };

    const events = ['mousemove', 'keydown', 'scroll', 'click', 'touchstart'];
    events.forEach(event => window.addEventListener(event, resetTimer));
    resetTimer();

    return () => {
      clearTimeout(timeoutId);
      events.forEach(event => window.removeEventListener(event, resetTimer));
    };
  }, [endIdleSession]);

  return (
    <div style={{ 
      filter: isBlurred ? 'blur(12px)' : 'none', 
      transition: 'filter 0.3s ease-in-out',
      minHeight: '100vh'
    }}>
      {children}
    </div>
  );
};

// =========================================================================
// 🔒 ROLE GUARD: Prevents cross-role access (e.g., patient accessing admin)
// =========================================================================
// =========================================================================
// 🔒 ROUTE PROTECTOR: Blocks unauthenticated URL guessing + HIPAA session
// =========================================================================
const ProtectedRoute = () => (
  <VerifiedSession>
    <PushInitializer enabled={getGdprConsent()?.functional === true} />
    <CheckoutProvider>
      <SubscriptionProvider>
        <HipaaGuard><Outlet /></HipaaGuard>
      </SubscriptionProvider>
    </CheckoutProvider>
  </VerifiedSession>
);

// =========================================================================
// 🚦 MAIN ROUTER CONTENT
// =========================================================================
const AppContent = () => {
  const location = useLocation();
  return (
    <Routes>
      {/* PUBLIC ZONE — no HIPAA guard needed */}
      <Route path="/auth" element={<Auth />} />
      <Route path="/admin-auth" element={<AdminStaffAuth />} />
      <Route path="/knowledge" element={<KnowledgeBase role="patient" />} />
      <Route path="/knowledge/:slug" element={<KnowledgeBasePost role="patient" />} />
      <Route path="/privacy-policy" element={<PrivacyPolicy />} />
      <Route path="/terms-of-service" element={<TermsOfService />} />
      <Route path="/hipaa-compliance" element={<HipaaCompliance />} />

      {/* PROTECTED ZONE — HipaaGuard applied inside ProtectedRoute */}
      <Route element={<ProtectedRoute />}>
        {/* Patient Features */}
        <Route path="/patient-dashboard" element={<RoleGuard allowedRoles={['patient']}><PatientDashboard /></RoleGuard>} />
        <Route path="/billing" element={<RoleGuard allowedRoles={['patient']}><Billing /></RoleGuard>} />
        <Route path="/subscription" element={<RoleGuard allowedRoles={['patient']}><Subscription /></RoleGuard>} />
        <Route path="/appointments" element={<RoleGuard allowedRoles={['patient']}><Appointments /></RoleGuard>} />
        <Route path="/consultation" element={<RoleGuard allowedRoles={['patient', 'doctor']}><ConsultationRoom /></RoleGuard>} />
        <Route path="/symptom-checker" element={<RoleGuard allowedRoles={['patient']}><SymptomChecker /></RoleGuard>} />
        <Route path="/healthRecords" element={<RoleGuard allowedRoles={['patient']}><HealthRecords /></RoleGuard>} />
        <Route path="/pharmacy" element={<RoleGuard allowedRoles={['patient']}><Pharmacy /></RoleGuard>} />
        {/* Only an approved clinician may record a pickup. */}
        <Route path="/pharmacy/scan" element={<RoleGuard allowedRoles={['doctor']}><PharmacyScanner /></RoleGuard>} />
        <Route path="/patient/messages" element={<RoleGuard allowedRoles={['patient']}><Messages /></RoleGuard>} />
        <Route path="/patient/settings" element={<RoleGuard allowedRoles={['patient']}><Settings /></RoleGuard>} />

        {/* Doctor Features */}
        <Route path="/doctor-dashboard" element={<RoleGuard allowedRoles={['doctor', 'practitioner']}><DoctorDashboard /></RoleGuard>} />
        <Route path="/patient-queue" element={<RoleGuard allowedRoles={['doctor', 'practitioner']}><PatientQueue /></RoleGuard>} />
        <Route path="/analytics" element={<RoleGuard allowedRoles={['doctor', 'practitioner']}><Analytics /></RoleGuard>} />
        <Route path="/doctor/messages" element={<RoleGuard allowedRoles={['doctor', 'practitioner']}><Messages /></RoleGuard>} />
        <Route path="/live-monitoring" element={<RoleGuard allowedRoles={['doctor', 'practitioner']}><LiveMonitoring /></RoleGuard>} />
        <Route path="/doctor/settings" element={<RoleGuard allowedRoles={['doctor', 'practitioner']}><Settings /></RoleGuard>} />
        <Route path="/patient-records" element={<RoleGuard allowedRoles={['doctor', 'practitioner']}><PatientRecords /></RoleGuard>} />
        <Route path="/prescriptions" element={<RoleGuard allowedRoles={['doctor', 'practitioner']}><Prescriptions /></RoleGuard>} />
        <Route path="/clinical-tools" element={<RoleGuard allowedRoles={['doctor', 'practitioner']}><ClinicalTools /></RoleGuard>} />
        <Route path="/doctor/knowledge" element={<RoleGuard allowedRoles={['doctor', 'practitioner']}><KnowledgeBase /></RoleGuard>} />
        <Route path="/doctor/knowledge/:slug" element={<RoleGuard allowedRoles={['doctor', 'practitioner']}><KnowledgeBasePost /></RoleGuard>} />

        {/* Admin Features */}
        <Route path="/admin/dashboard" element={<RoleGuard allowedRoles={['admin']}><AdminDashboard /></RoleGuard>} />
        <Route path="/admin/users" element={<RoleGuard allowedRoles={['admin']}><AdminUsers /></RoleGuard>} />
        <Route path="/admin/closures" element={<RoleGuard allowedRoles={['admin']}><AdminClosures /></RoleGuard>} />
        <Route path="/admin/audit-logs" element={<RoleGuard allowedRoles={['admin']}><AdminAuditLogs /></RoleGuard>} />
        <Route path="/admin/system" element={<RoleGuard allowedRoles={['admin']}><AdminSystemHealth /></RoleGuard>} />

        {/* Staff Features */}
        <Route path="/staff/dashboard" element={<RoleGuard allowedRoles={['staff']}><StaffDashboard /></RoleGuard>} />
        <Route path="/staff/schedule" element={<RoleGuard allowedRoles={['staff']}><StaffSchedule /></RoleGuard>} />
        <Route path="/staff/tasks" element={<RoleGuard allowedRoles={['staff']}><StaffTasks /></RoleGuard>} />
        <Route path="/staff/directory" element={<RoleGuard allowedRoles={['staff']}><StaffDirectory /></RoleGuard>} />
      </Route>

      {/* Catch-all */}
      <Route path="*" element={isJourneyApplicationPath(location.pathname)
        ? <Suspense fallback={<div className="jy-app"><main className="jy-inner jy-section"><p role="status">{journey.labels.loading}</p></main></div>}><JourneyApp mode="application" /></Suspense> : <NotFound />} />
    </Routes>
  );
};

// The public journey does not offer live chat or request consent for inactive services.
// Keep the original application helpers on retained real application routes.
const ApplicationExtras = () => {
  const { pathname } = useLocation();
  if (isJourneyApplicationPath(pathname)) return null;
  return <><GdprBanner />{!shellContent.routesWithoutFloatingChat.includes(pathname) && <IsolatedFeature><ChatWidget /></IsolatedFeature>}</>;
};

const App = () => (
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <Toaster />
      <Sonner />
      {/* Otherwise the page a person left, or signed out from, stays until the next one has loaded. */}
      <Router useTransitions={false}>
        <SigningOutGate>
          <AppContent />
          <ApplicationExtras />
        </SigningOutGate>
      </Router>
    </TooltipProvider>
  </QueryClientProvider>
);

export default App;
