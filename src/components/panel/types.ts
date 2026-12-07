export type PanelTab = "home" | "clinics" | "patients" | "analytics" | "profile";

export type PanelClinic = {
  id: string;
  name: string;
  location: string;
  fee: number;
  days: string[];
  startTime: string;
  endTime: string;
  slotDuration: number;
};

export type PanelAppointment = {
  id: string;
  patientId: string;
  patientName: string;
  patientPhone: string;
  genderAge: string;
  clinicId: string;
  clinicName: string;
  date: string;
  time: string;
  scheduledAt: string;
  reason: string;
  status: "Scheduled" | "Rescheduled" | "Completed" | "Cancelled";
};

export type DoctorProfile = {
  name: string;
  specialty: string;
  email: string;
  phone: string;
  initials: string;
};

export type OverviewClinic = PanelClinic & {
  todayCount: number;
  totalCount: number;
  pct: number;
};

export type PanelOverview = {
  today: string;
  doctor: DoctorProfile;
  todayCount: number;
  totalAppointments: number;
  clinics: OverviewClinic[];
  appointments: PanelAppointment[];
};

export type PanelPatientRow = {
  id: string;
  name: string;
  phone: string;
  genderAge: string;
  address: string;
  clinicName: string;
  lastVisit: string;
  rxCount: number;
  status: "Active" | "New";
  diagnoses: string[];
  reasons: string[];
  reportTitles: string[];
  conditionNames: string[];
};

export type PanelPatientInfo = {
  id: string;
  name: string;
  email: string;
  phone: string;
  genderAge: string;
  address: string;
  bloodGroup: string;
  allergies: string;
  chronicConditions: string;
  currentMedications: string;
};

export type PanelPrescription = {
  id: string;
  date: string;
  clinicName: string;
  diagnosis: string;
  notes: string;
  followUp: string;
};

export type PanelReport = {
  id: string;
  title: string;
  date: string;
  uploadedBy: string;
  fileType: string;
};

export type PanelPatientDetail = {
  patient: PanelPatientInfo;
  prescriptions: PanelPrescription[];
  reports: PanelReport[];
  appointment: {
    id: string;
    clinicId: string;
    clinicName: string;
    date: string;
    time: string;
    reason: string;
  } | null;
};

export type ClinicPerformance = {
  completedVisits: number;
  revenue: number;
  expenses: number | null;
};

export type DailyBreakdown = { completed: number[]; rescheduled: number[] };

export type PanelAnalytics = {
  monthKey: string;
  label: string;
  months: string[];
  appointments: number;
  completed: number;
  completionRate: number;
  rescheduled: number;
  pendingRescheduled: number;
  monthlyIncome: number;
  expenses: number;
  netProfit: number;
  weeklyCompleted: number[];
  weeklyRescheduled: number[];
  dailyBreakdownByWeek: Record<"w1" | "w2" | "w3" | "w4", DailyBreakdown>;
  patientFlow: {
    current: number[];
    prev1: number[];
    prev2: number[];
    prev3: number[];
  };
  clinicPerformance: Record<string, ClinicPerformance>;
  revenueSeries: number[];
  missingExpenses: string[];
};
