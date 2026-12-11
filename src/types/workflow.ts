import type { AppointmentAttention } from "../domain/appointment-attention";
import type { Appointment, ManagedClinic } from "./local";
export type Condition = { id: string; name: string; count?: number };
export type PatientSearchRow = {
  id: string;
  full_name: string;
  email: string;
  phone: string;
  last_visit: string | null;
  clinic_name: string | null;
  conditions: Condition[];
};
export type FlowAppointment = Appointment & {
  attention?: AppointmentAttention;
  visitId?: string;
  visitStatus?: string;
  tokenId?: string;
  tokenStatus?: string;
};
export type TodayState = {
  completedToday?: number;
  date: string;
  clinics: ManagedClinic[];
  setup: "clinic" | "schedule" | "ready";
  unscheduled: ManagedClinic[];
  appointments: FlowAppointment[];
  queue: {
    id: string;
    patient_id: string;
    patient_name: string;
    clinic_id: string;
    clinic_name: string;
    token_code: string;
    status: string;
    reason_for_visit: string;
  }[];
  inProgress: {
    id: string;
    patient_id: string;
    patient_name: string;
    clinic_id: string;
    clinic_name: string;
  }[];
};

export type ConsultationAppointmentSummary = {
  id: string;
  clinicId: string;
  clinicName: string;
  patientId: string;
  patientName: string;
  patientAge: number | null;
  scheduledAt: string;
  status: "scheduled" | "completed" | "cancelled";
  reason: string;
  patientNotes: string;
  visitId: string | null;
  visitStatus: "in_progress" | "completed" | null;
  diagnosis: string;
};
export type ConsultationPatientEntry = {
  key: string;
  patientId: string;
  displayName: string;
  isAccountOwner: boolean;
  email: string;
  phone: string;
  clinicName: string | null;
  lastActivityAt: string | null;
  completedRxCount: number;
  conditions: Condition[];
  appointments: ConsultationAppointmentSummary[];
};
