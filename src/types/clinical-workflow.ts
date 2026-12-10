export interface AppointmentAttachment {
  id: string;
  title: string;
  type: string;
  filename: string;
  mime: string;
  size: number;
  status: "pending" | "ready" | "failed" | "discarded";
  createdAt: string;
}
export interface AppointmentContext {
  token?: { id: string; tokenCode: string; status: string } | null;
  id: string;
  clinicId: string;
  clinicName: string;
  department?: string;
  patientId: string;
  patientName?: string;
  patientAge?: number | null;
  dateOfBirth?: string | null;
  scheduledAt: string;
  status: string;
  reason: string;
  patientNotes: string;
  visitId?: string | null;
  prescriptionSummary?: string | null;
  attachments: AppointmentAttachment[];
}
export interface CatalogMedicine {
  id: string;
  clinicId: string;
  name: string;
  strength: string;
  dosageForm: string;
  defaultDose: string;
  defaultFrequency: string;
  defaultDuration: string;
  defaultInstructions: string;
  active: boolean;
}
export interface PrintBrandingData {
  clinic: { display_name: string; logo_url: string; footer: string; email: string };
  doctor: {
    full_name: string;
    title: string;
    specialty: string;
    license: string;
    phone: string;
    email: string;
    photo_url: string;
  } | null;
}
export interface PrintIdentity {
  branding: PrintBrandingData | null;
  signature: { signature_url?: string } | null;
}
