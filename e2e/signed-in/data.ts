/** Synthetic answers in the shapes the MediConnect services return. No real person, account or record. */
export type Role = 'patient' | 'doctor' | 'admin' | 'staff';
interface ApiCall { method: string; path: string; query: URLSearchParams; body: unknown }
interface Answer { status?: number; body: unknown }

export const person: Record<Role, { id: string; name: string; email: string }> = {
  patient: { id: '11111111-1111-4111-8111-111111111111', name: 'Pat Example', email: 'pat@example.com' },
  doctor: { id: '22222222-2222-4222-8222-222222222222', name: 'Dr. Dana Sample', email: 'dana@example.com' },
  admin: { id: '33333333-3333-4333-8333-333333333333', name: 'Ari Admin', email: 'ari@example.com' },
  staff: { id: '44444444-4444-4444-8444-444444444444', name: 'Sam Staff', email: 'sam@example.com' },
};
const today = (hours: number, minutes = 0) => { const d = new Date(); d.setHours(hours, minutes, 0, 0); return d.toISOString(); };
const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

export const patientProfile = { patientId: person.patient.id, name: person.patient.name, email: person.patient.email, phone: '+15550100001',
  dob: '1988-04-12', isIdentityVerified: true, identityStatus: 'VERIFIED', address: '1 Example Street', preferences: { email: true, sms: false, promotional: false } };
export const doctorProfile = { doctorId: person.doctor.id, name: person.doctor.name, email: person.doctor.email, phone: '+15550100002',
  specialization: 'Cardiology', licenseNumber: 'TEST-1234', consultationFee: 80, bio: 'Synthetic profile.', isIdentityVerified: true, verificationStatus: 'APPROVED' };
const appointment = (id: string, status: string, timeSlot: string, extra = {}) => ({ appointmentId: id, status, timeSlot, patientId: person.patient.id,
  patientName: person.patient.name, doctorId: person.doctor.id, doctorName: person.doctor.name, specialization: 'Cardiology', type: 'VIDEO',
  reason: 'Follow-up visit', paymentStatus: 'paid', ...extra });
export const appointments = [
  appointment('apt-now', 'CONFIRMED', minutesFromNow(5), { patientArrived: true, priority: 'High' }),
  appointment('apt-next', 'CONFIRMED', minutesFromNow(3 * 24 * 60)),
  appointment('apt-missed', 'CONFIRMED', daysAgo(1)),
  appointment('apt-done', 'COMPLETED', daysAgo(20)),
  appointment('apt-cancelled', 'CANCELLED', daysAgo(30)),
];
const prescription = (id: string, status: string, extra = {}) => ({ prescriptionId: id, medication: 'Examplomycin', dosage: '250mg', instructions: 'Once daily with food',
  status, paymentStatus: 'PAID', timestamp: daysAgo(4), refillsRemaining: 2, patientId: person.patient.id, patientName: person.patient.name,
  doctorId: person.doctor.id, doctorName: person.doctor.name, price: 12.5, livePrice: 12.5, liveStock: 40, ...extra });
const prescriptions = [prescription('rx-issued', 'ISSUED', { paymentStatus: 'UNPAID' }), prescription('rx-ready', 'READY_FOR_PICKUP'),
  prescription('rx-dispensed', 'DISPENSED'), prescription('rx-refill', 'PENDING', { paymentStatus: 'UNPAID' }),
  prescription('rx-request', 'REFILL_REQUESTED'), prescription('rx-cancelled', 'CANCELLED')];
const history = Array.from({ length: 6 }, (_, i) => ({ timestamp: new Date(Date.now() - i * 5000).toISOString(), heartRate: 70 + i, temperature: 36.6, status: 'NORMAL' }));
const shift = (id: string, status: string, start: string, end: string) => ({ shiftId: id, staffId: person.staff.id, startTime: start, endTime: end,
  department: 'Radiology', role: 'Nurse', notes: 'Synthetic shift', status, createdAt: daysAgo(2) });
const task = (id: string, status: string, priority: string) => ({ taskId: id, title: `Task ${id}`, description: 'Synthetic task', priority, status,
  dueDate: minutesFromNow(2880), assignedTo: person.staff.id, department: 'Radiology', createdAt: daysAgo(1), notes: '' });
const auditLogs = ['READ_PATIENT', 'ADMIN_SUSPEND_USER', 'UNAUTHORIZED_READ_ATTEMPT', 'UPDATE_PROFILE'].map((action, i) => ({
  timestamp: daysAgo(i), actorId: person.admin.id, action, details: 'Synthetic audit entry', description: 'Synthetic audit entry', region: 'US' }));

const article = { id: 'article-1', description: 'Eating well', date: daysAgo(12), legacyData: { category: 'Nutrition', content: [
  { type: 'heading', children: [{ text: 'A synthetic heading' }] }, { type: 'paragraph', children: [{ text: 'Synthetic article text.' }, { text: ' In bold.', bold: true }] }] } };

export function apiReply({ method, path }: ApiCall, role: Role): Answer | undefined {
  const read = method === 'GET';
  if (read && (path === `/patients/${person.patient.id}` || path === '/register-patient' || path === '/me'))
    // The own-profile route always answers for the caller, whatever id the query names (patient-service getProfile).
    return path.startsWith('/patients/') || role === 'patient' ? { body: patientProfile } : { status: 404, body: { error: 'Profile not found.' } };
  if (read && (path === `/doctors/${person.doctor.id}` || path === '/register-doctor')) return { body: doctorProfile };
  const reviews = '/doctors/credential-reviews';
  if (read && path === reviews) return { body: { reviews: [{ doctorId: 'waiting-1', name: 'Dr. Wai Ting', specialization: 'Radiology', createdAt: daysAgo(2) },
    { doctorId: 'waiting-2', name: null, specialization: null, createdAt: null }] } };
  if (read && path.startsWith(`${reviews}/`)) return { body: { doctorId: 'waiting-1', name: 'Dr. Wai Ting', email: 'wai@example.com', specialization: 'Radiology', licenseNumber: 'TEST-77',
    verificationStatus: 'PENDING_OFFICER_APPROVAL', isIdentityVerified: false, isDiplomaAutoVerified: true, extractedText: 'Doctor of Medicine. '.repeat(24),
    diplomaViewUrl: 'https://files.example.test/diploma.pdf', reviewVersion: 'synthetic-version' } };
  if (read && path === '/doctors/erasures/incomplete') return { body: { erasures: [{ doctorId: 'erased-1', steps: ['Graph-data cleanup failed'], startedAt: daysAgo(1) }] } };
  if (read && path === '/doctors') return { body: { doctors: [doctorProfile] } };
  if (read && path.endsWith('/schedule')) return { body: { schedule: { Monday: '09:00-17:00', Tuesday: 'OFF' }, timezone: 'UTC' } };
  if (read && path.endsWith('/calendar/status')) return { body: { connected: false } };
  if (read && path === '/doctors/me/tier') return { body: { tier: 'established', doctorPercentage: 80, platformPercentage: 20, consultationFee: 80, upgradeEligibleTo: null } };
  if (read && path === '/doctors/me/earnings') return { body: { payouts: [{ periodStart: '2026-11-01', periodEnd: '2026-11-30', totalVisits: 4, netPayout: 256, status: 'paid' }],
    summary: { totalEarnings: 256, totalVisits: 4, periodsCovered: 1 } } };
  if (path === '/appointments') return { body: read ? { existingBookings: appointments, lastEvaluatedKey: null } : { success: true } };
  if (read && path === '/billing') return { body: { transactions: [
    { billId: 'bill-1', referenceId: 'apt-done', patientId: person.patient.id, amount: 80, status: 'PAID', type: 'BOOKING_FEE', createdAt: daysAgo(20), description: 'Consultation' },
    { billId: 'bill-2', referenceId: 'rx-issued', patientId: person.patient.id, amount: 12.5, status: 'PENDING', type: 'PHARMACY', createdAt: daysAgo(4), description: 'Prescription' }],
    outstandingBalance: 12.5, currency: 'USD', insuranceClaims: [], lastEvaluatedKey: null } };
  if (read && path === '/vitals') return { body: { vitals: { ...history[0], bloodPressureSys: 118 }, history } };
  if (read && path === '/subscriptions/status') return { body: { planId: 'free', status: 'none', discountPercent: 0, freeGpVisitsRemaining: 0, familyMembers: [], cycleStart: '', cycleEnd: '', cancelAtPeriodEnd: false } };
  if (read && path === '/relationships') return { body: { connections: [
    { PK: `PATIENT#${person.patient.id}`, SK: `DOCTOR#${person.doctor.id}`, relationship: 'isTreatedBy', doctorName: person.doctor.name, targetName: person.doctor.name },
    { PK: `PATIENT#${person.patient.id}`, SK: 'DRUG#examplomycin', relationship: 'takesMedication', targetName: 'Examplomycin' }] } };
  if (path === '/ehr') return { body: [{ recordId: 'rec-1', type: 'DOCUMENT', fileName: 'lab-report.pdf', fileType: 'application/pdf', description: 'Lab report', createdAt: daysAgo(3), title: 'Lab report' },
    { recordId: 'rec-2', type: 'NOTE', title: 'Clinical note', note: 'Synthetic note text.', description: 'Clinical note', createdAt: daysAgo(6), doctorName: person.doctor.name }] };
  if (read && path === '/prescription') return { body: { prescriptions } };
  if (read && path === '/analytics/revenue') return { body: { totalRevenue: 4200, consultationCount: 42, chartData: [{ month: 'Nov', revenue: 1800 }, { month: 'Dec', revenue: 2400 }] } };
  if (read && path === '/stats/demographics') return { body: { demographicData: [{ name: '18-30', value: 4 }, { name: '31-50', value: 7 }, { name: '51-70', value: 3 }] } };
  if (read && path === '/chat/history') return { body: [
    { senderId: person.doctor.id, text: 'Your results are ready.', timestamp: daysAgo(1) }, { senderId: person.patient.id, text: 'Thank you.', timestamp: daysAgo(1) }] };
  if (path === '/chat/ws-event') return { body: { status: 'Sent', timestamp: new Date().toISOString() } };
  if (path === '/chat/socket-ticket') return { body: { ticket: 'synthetic-ticket' } };
  if (path === '/chatbot/message') return { body: { sessionId: 'synthetic-session', message: "Hi! I'm MediConnect's AI assistant.\nHow can I help you today?", intent: 'greeting', cached: false, remaining: 9 } };
  // Live monitoring offers a socket, which these tests keep closed.
  if (path === '/socket.io/') return { status: 404, body: {} };
  if (read && path === '/public/knowledge') return { body: { articles: [article] } };
  if (read && path === `/public/knowledge/${article.id}`) return { body: article };
  if (path.startsWith('/api/articles')) return { body: { data: [], meta: { pagination: { page: 1, pageCount: 1, pageSize: 25, total: 0 } } } };
  const admin = '/api/v1/admin';
  if (read && path === `${admin}/analytics/overview`) return { body: { patients: { total: 120, verified: 90, unverified: 30 }, doctors: { total: 14, approved: 10, pending: 3, suspended: 1 }, appointments: { total: 400 } } };
  if (read && path === `${admin}/analytics/revenue`) return { body: { totalRevenue: 12000, totalRefunds: 400, netRevenue: 11600, transactionCount: 150 } };
  if (read && path === `${admin}/analytics/appointments`) return { body: { total: 400, byStatus: { BOOKED: 40, CONFIRMED: 100, COMPLETED: 200, CANCELLED: 30, NO_SHOW: 10, IN_PROGRESS: 15, REJECTED: 5 } } };
  if (read && path === `${admin}/users/patients`) return { body: { patients: [{ ...patientProfile, status: 'ACTIVE', region: 'US', createdAt: daysAgo(90) },
    { ...patientProfile, patientId: 'suspended-1', name: 'Quinn Example', status: 'SUSPENDED', createdAt: daysAgo(80) }], count: 2, lastEvaluatedKey: null } };
  if (read && path === `${admin}/users/doctors`) return { body: { doctors: [{ ...doctorProfile, createdAt: daysAgo(100) }, { ...doctorProfile, doctorId: 'pending-1', name: 'Dr. Penn Ding', verificationStatus: 'PENDING' }], count: 2, lastEvaluatedKey: null } };
  if (read && path.startsWith(`${admin}/users/patients/`)) return { body: { ...patientProfile, status: 'ACTIVE', region: 'US', createdAt: daysAgo(90) } };
  if (read && path.startsWith(`${admin}/users/doctors/`)) return { body: { ...doctorProfile, createdAt: daysAgo(100) } };
  if (read && path === `${admin}/audit/logs/actions`) return { body: { actions: auditLogs.map(log => log.action) } };
  if (read && path.startsWith(`${admin}/audit/logs`)) return { body: { logs: auditLogs, count: auditLogs.length } };
  if (read && path === `${admin}/closures/pending`) return { body: { pendingClosures: [{ ...doctorProfile, closureStatus: 'PENDING_CLOSURE', closureRequestedAt: daysAgo(2) }] } };
  if (read && path.startsWith(`${admin}/closures/`)) return { body: { doctor: { ...doctorProfile, closureStatus: 'PENDING_CLOSURE' }, pendingAppointments: appointments.slice(0, 2) } };
  if (read && path === `${admin}/system/services`) return { body: { services: [{ name: 'booking-service', port: 8083, type: 'node' }, { name: 'admin-service', port: 8086, type: 'python' }] } };
  if (read && path === `${admin}/system/health-check`) return { body: { checkedAt: new Date().toISOString(), services: [
    { name: 'booking-service', port: 8083, status: 'UP', latencyMs: 40 }, { name: 'doctor-service', port: 8082, status: 'DEGRADED', latencyMs: 900 },
    { name: 'dicom-service', port: 8005, status: 'DOWN', latencyMs: 0 }, { name: 'staff-service', port: 8086, status: 'UNKNOWN', latencyMs: 0 }] } };
  if (read && path === `${admin}/system/config`) return { body: { environment: 'test', region: 'us-east-1', features: { chatbot: true, payouts: false }, versions: { api: '1.0.0' } } };
  if (read && path === '/shifts') return { body: { shifts: [shift('s-1', 'SCHEDULED', today(8), today(16)), shift('s-2', 'IN_PROGRESS', today(9), today(17)),
    shift('s-3', 'COMPLETED', today(1), today(2)), shift('s-4', 'CANCELLED', today(18), today(20))] } };
  if (read && path === '/tasks') return { body: { tasks: [task('t-1', 'OPEN', 'Urgent'), task('t-2', 'IN_PROGRESS', 'High'), task('t-3', 'COMPLETED', 'Medium'), task('t-4', 'CANCELLED', 'Low')] } };
  if (read && path === '/announcements') return { body: { announcements: ['Urgent', 'High', 'Medium', 'Low'].map((priority, i) => ({ announcementId: `an-${i}`, title: `Notice ${i + 1}`, content: 'Synthetic announcement.', priority, createdAt: daysAgo(i) })) } };
  if (read && path === '/directory') return { body: { staff: [{ id: person.staff.id, name: person.staff.name, department: 'Radiology', status: 'ACTIVE' }, { id: 'staff-2', name: null, department: null, status: 'INACTIVE' }] } };
  return undefined;
}
