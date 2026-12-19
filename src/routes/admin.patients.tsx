import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute, Link, useSearch } from "@tanstack/react-router";
import { ArrowLeft, Download, Eye, FileText, Paperclip, Printer, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/api/client";
import {
  invalidateClinicalCache,
  useClinicalData,
  useVisibilityRefresh,
} from "@/components/clinical";
import { clinicTodayKey, formatDateOnly, formatTime12h } from "@/domain/date-format";
import { ageOnDate } from "@/domain/patient-demographics";
import { uploadPrivateFile } from "@/lib/private-upload";
import { useClinicContext } from "@/providers/clinic-provider";
import { friendlyError } from "@/services/errors";
import type { ClinicalRecord, ClinicalVisit } from "@/types/clinical";
import type { AppointmentContext } from "@/types/clinical-workflow";
import type { PatientDocument } from "@/types/operations";
import type {
  ConsultationAppointmentSummary,
  ConsultationPatientEntry,
} from "@/types/workflow";

export const Route = createFileRoute("/admin/patients")({
  component: PatientConsultationView,
});

const DEFAULT_FOLLOWUP_PRESETS = [
  "Follow up in 4 days",
  "Follow up in 1 week",
  "Follow up in 2 weeks",
  "Follow up if symptoms persist",
  "No follow-up needed unless symptoms worsen",
];

const FOLLOWUP_STORAGE_KEY = "neurospine:follow-up-presets";

function loadFollowUpPresets(): string[] {
  if (typeof window === "undefined") return DEFAULT_FOLLOWUP_PRESETS;
  try {
    const raw = window.localStorage.getItem(FOLLOWUP_STORAGE_KEY);
    if (!raw) return DEFAULT_FOLLOWUP_PRESETS;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((x) => typeof x === "string" && x.trim())) {
      return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_FOLLOWUP_PRESETS;
}

function addDaysToKey(dayKey: string, days: number): string {
  const d = new Date(dayKey + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function deriveFollowUpDate(text: string, baseDayKey: string): string | null {
  const clean = text.trim();
  if (!clean) return null;
  const isoMatch = clean.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (isoMatch?.[1]) return isoMatch[1];

  const daysMatch = clean.match(/(\d+)\s*days?\b/i);
  if (daysMatch?.[1]) {
    const n = Number(daysMatch[1]);
    if (n > 0 && n <= 365) return addDaysToKey(baseDayKey, n);
  }
  const weeksMatch = clean.match(/(\d+)\s*weeks?\b/i);
  if (weeksMatch?.[1]) {
    const n = Number(weeksMatch[1]);
    if (n > 0 && n <= 52) return addDaysToKey(baseDayKey, n * 7);
  }
  const monthsMatch = clean.match(/(\d+)\s*months?\b/i);
  if (monthsMatch?.[1]) {
    const n = Number(monthsMatch[1]);
    if (n > 0 && n <= 12) return addDaysToKey(baseDayKey, n * 30);
  }
  return null;
}

function formatVisitRxText(visit: ClinicalVisit): string {
  const lines = (visit.prescription?.items ?? []).map((m, i) => {
    const name = [m.dosageForm, m.medicine, m.strength].filter(Boolean).join(" ");
    const dose = [m.dose, m.frequency, m.duration].filter(Boolean).join(" ");
    const extra = m.instructions?.trim() || "";
    const body = [dose, extra].filter(Boolean).join(" · ");
    return `${i + 1}. ${body ? `${name} — ${body}` : name}`;
  });
  const general = visit.prescription?.instructions?.trim();
  if (general) lines.push(general);
  return lines.join("\n");
}

function pickDefaultAppointment(
  appointments: ConsultationAppointmentSummary[],
  preferredAppointmentId?: string,
  preferCompleted = false,
): ConsultationAppointmentSummary | null {
  if (preferredAppointmentId) {
    const exact = appointments.find((a) => a.id === preferredAppointmentId);
    if (exact) return exact;
  }
  if (preferCompleted) {
    const completed = appointments.find((a) => a.status === "completed");
    if (completed) return completed;
  }
  const today = clinicTodayKey();
  const todayScheduled = appointments.find(
    (a) => a.scheduledAt.slice(0, 10) === today && a.status === "scheduled",
  );
  if (todayScheduled) return todayScheduled;
  const todayAny = appointments.find((a) => a.scheduledAt.slice(0, 10) === today);
  if (todayAny) return todayAny;
  const scheduled = appointments.find((a) => a.status === "scheduled");
  if (scheduled) return scheduled;
  const completed = appointments.find((a) => a.status === "completed");
  if (completed) return completed;
  return appointments[0] ?? null;
}

function PatientConsultationView() {
  const searchParams = useSearch({ strict: false }) as {
    patientId?: string;
    appointmentId?: string;
  };
  const { clinics } = useClinicContext();
  const todayKey = clinicTodayKey();

  const [query, setQuery] = useState("");
  const [selectedEntryKey, setSelectedEntryKey] = useState<string>("");
  const [selectedRecordKey, setSelectedRecordKey] = useState<string>(
    searchParams.appointmentId ? `apt:${searchParams.appointmentId}` : "",
  );

  const patientsRemote = useClinicalData<ConsultationPatientEntry[]>(
    `/admin/consultation-patients?q=${encodeURIComponent(query)}${
      searchParams.appointmentId
        ? `&appointmentId=${encodeURIComponent(searchParams.appointmentId)}`
        : ""
    }`,
  );

  const patients = patientsRemote.data ?? [];
  const reloadRef = useRef({
    patients: patientsRemote.reload,
    record: () => {},
    context: () => {},
  });
  reloadRef.current.patients = patientsRemote.reload;
  const syncChannelRef = useRef<BroadcastChannel | null>(null);

  const reloadConsultation = useCallback(() => {
    reloadRef.current.patients();
    reloadRef.current.record();
    reloadRef.current.context();
  }, []);

  useVisibilityRefresh(reloadConsultation);

  useEffect(() => {
    const onUpdated = () => reloadConsultation();
    window.addEventListener("queuecare:appointments-updated", onUpdated);
    window.addEventListener("queuecare:updated", onUpdated);
    let bc: BroadcastChannel | null = null;
    try {
      bc = new BroadcastChannel("queuecare-sync");
      syncChannelRef.current = bc;
      bc.onmessage = (event) => {
        if (event.data !== "clinics") onUpdated();
      };
    } catch {}
    return () => {
      window.removeEventListener("queuecare:appointments-updated", onUpdated);
      window.removeEventListener("queuecare:updated", onUpdated);
      if (syncChannelRef.current === bc) syncChannelRef.current = null;
      bc?.close();
    };
  }, [reloadConsultation]);

  // Match route search params to the right patient entry + appointment
  useEffect(() => {
    if (!patients.length) return;
    if (searchParams.appointmentId) {
      const match = patients.find((p) =>
        p.appointments.some((a) => a.id === searchParams.appointmentId),
      );
      if (match) {
        setSelectedEntryKey(match.key);
        setSelectedRecordKey(`apt:${searchParams.appointmentId}`);
        return;
      }
    }
    if (searchParams.patientId) {
      const match =
        patients.find((p) => p.patientId === searchParams.patientId && p.isAccountOwner) ??
        patients.find((p) => p.patientId === searchParams.patientId);
      if (match) {
        setSelectedEntryKey(match.key);
      }
    }
  }, [patients, searchParams.patientId, searchParams.appointmentId]);

  const activeEntry = useMemo(() => {
    if (!patients.length) return null;
    if (selectedEntryKey) {
      const found = patients.find((p) => p.key === selectedEntryKey);
      if (found) return found;
    }
    return patients[0] ?? null;
  }, [patients, selectedEntryKey]);

  const activePatientId = activeEntry?.patientId ?? "";

  const recordRemote = useClinicalData<ClinicalRecord>(
    activePatientId ? `/admin/patients/${encodeURIComponent(activePatientId)}/record` : null,
  );
  const docsRemote = useClinicalData<PatientDocument[]>(
    activePatientId
      ? `/documents?patientId=${encodeURIComponent(activePatientId)}&clinicId=all`
      : null,
  );

  const unlinkedVisits = useMemo(() => {
    if (!activeEntry?.isAccountOwner) return [];
    return (recordRemote.data?.visits ?? []).filter((v) => !v.appointmentId);
  }, [activeEntry?.isAccountOwner, recordRemote.data?.visits]);

  // Resolve the selected appointment or legacy visit record
  const { activeAppointment, activeLegacyVisit } = useMemo(() => {
    if (!activeEntry) {
      return {
        activeAppointment: null as ConsultationAppointmentSummary | null,
        activeLegacyVisit: null as ClinicalVisit | null,
      };
    }
    if (selectedRecordKey.startsWith("visit:")) {
      const vid = selectedRecordKey.slice(6);
      const foundVisit = unlinkedVisits.find((v) => v.id === vid) ?? null;
      if (foundVisit) {
        return { activeAppointment: null, activeLegacyVisit: foundVisit };
      }
    }
    if (selectedRecordKey.startsWith("apt:")) {
      const aid = selectedRecordKey.slice(4);
      const foundApt = activeEntry.appointments.find((a) => a.id === aid) ?? null;
      if (foundApt) {
        return { activeAppointment: foundApt, activeLegacyVisit: null };
      }
    }
    const defApt = pickDefaultAppointment(
      activeEntry.appointments,
      searchParams.appointmentId,
      Boolean(query.trim()),
    );
    if (defApt) {
      return { activeAppointment: defApt, activeLegacyVisit: null };
    }
    return { activeAppointment: null, activeLegacyVisit: unlinkedVisits[0] ?? null };
  }, [activeEntry, selectedRecordKey, unlinkedVisits, searchParams.appointmentId]);

  const resolvedRecordKey = activeAppointment
    ? `apt:${activeAppointment.id}`
    : activeLegacyVisit
      ? `visit:${activeLegacyVisit.id}`
      : "";

  const contextRemote = useClinicalData<AppointmentContext>(
    activeAppointment
      ? `/appointments/${encodeURIComponent(activeAppointment.id)}/context`
      : null,
  );
  reloadRef.current.record = recordRemote.reload;
  reloadRef.current.context = contextRemote.reload;

  // Completed visit associated with the currently selected dropdown item
  const selectedCompletedVisit = useMemo(() => {
    const allVisits = recordRemote.data?.visits ?? [];
    if (activeLegacyVisit) {
      return activeLegacyVisit.status === "completed" ? activeLegacyVisit : null;
    }
    if (!activeAppointment) return null;
    if (activeAppointment.visitId) {
      const byId = allVisits.find((v) => v.id === activeAppointment.visitId);
      if (byId && byId.status === "completed") return byId;
    }
    const byAppt = allVisits.find(
      (v) => v.appointmentId === activeAppointment.id && v.status === "completed",
    );
    return byAppt ?? null;
  }, [recordRemote.data?.visits, activeAppointment, activeLegacyVisit]);

  // Prescription form state
  const [diagnosis, setDiagnosis] = useState("");
  const [rxNotes, setRxNotes] = useState("");
  const [followUpPresets, setFollowUpPresets] = useState<string[]>(loadFollowUpPresets);
  const [selectedFollowUpPreset, setSelectedFollowUpPreset] = useState("");
  const [newFollowUpOption, setNewFollowUpOption] = useState("");
  const [followUp, setFollowUp] = useState("");
  const [submittingRx, setSubmittingRx] = useState(false);

  // Prescription viewer modal
  const [modalRx, setModalRx] = useState<ClinicalVisit | null>(null);

  // Attach report form state
  const [reportTitle, setReportTitle] = useState("");
  const [reportFiles, setReportFiles] = useState<File[]>([]);
  const [uploadingReport, setUploadingReport] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const matchingInProgressVisit = useMemo(() => {
    const visits = recordRemote.data?.visits ?? [];
    if (activeAppointment) {
      return (
        visits.find((v) => v.appointmentId === activeAppointment.id && v.status === "in_progress") ??
        null
      );
    }
    return visits.find((v) => !v.appointmentId && v.status === "in_progress") ?? null;
  }, [recordRemote.data?.visits, activeAppointment]);

  useEffect(() => {
    setDiagnosis("");
    setRxNotes("");
    setSelectedFollowUpPreset("");
    setFollowUp("");
  }, [activeEntry?.key, resolvedRecordKey]);

  const handleAddFollowUpOption = () => {
    const clean = newFollowUpOption.trim();
    if (!clean) return;
    if (!followUpPresets.some((p) => p.toLowerCase() === clean.toLowerCase())) {
      const updated = [...followUpPresets, clean];
      setFollowUpPresets(updated);
      try {
        window.localStorage.setItem(FOLLOWUP_STORAGE_KEY, JSON.stringify(updated));
      } catch {
        // ignore storage errors
      }
    }
    setSelectedFollowUpPreset(clean);
    setFollowUp(clean);
    setNewFollowUpOption("");
    toast.success("Follow-up note added to list");
  };

  const handleSubmitPrescription = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePatientId) return;
    if (!activeAppointment && !activeLegacyVisit) {
      toast.error("Cannot submit a prescription without a booked appointment.");
      return;
    }
    if (activeAppointment?.status === "cancelled") {
      toast.error("Cannot submit a prescription for a cancelled appointment.");
      return;
    }
    if (activeAppointment?.status === "completed" || selectedCompletedVisit) {
      toast.info("This consultation is already completed.");
      return;
    }
    const clinicId =
      activeAppointment?.clinicId ||
      matchingInProgressVisit?.clinicId ||
      clinics[0]?.id ||
      "";
    if (!clinicId) {
      toast.error("No clinic available for this consultation.");
      return;
    }
    setSubmittingRx(true);
    try {
      const complaintText =
        contextRemote.data?.patientNotes ||
        activeAppointment?.patientNotes ||
        activeAppointment?.reason ||
        "Clinical consultation";

      const baseDate = activeAppointment?.scheduledAt.slice(0, 10) || todayKey;
      const computedFollowUpDate = deriveFollowUpDate(followUp, baseDate);

      let visitId = matchingInProgressVisit?.id;
      if (!visitId) {
        const started = await api<ClinicalVisit>(
          `/admin/patients/${encodeURIComponent(activePatientId)}/visits`,
          {
            method: "POST",
            body: {
              clinicId,
              ...(activeAppointment ? { appointmentId: activeAppointment.id } : {}),
              reasonForVisit: complaintText,
            },
          },
        );
        visitId = started.id;
      }

      await api(`/admin/visits/${encodeURIComponent(visitId)}/complete`, {
        method: "POST",
        body: {
          reasonForVisit: complaintText,
          chiefComplaint: diagnosis.trim(),
          historyNotes: "",
          examinationNotes: "",
          diagnosis: diagnosis.trim(),
          releaseDiagnosis: true,
          treatmentPlan: "",
          followUpInstructions: followUp.trim(),
          followUpDate: computedFollowUpDate,
          privateNotes: "",
          patientSummary: diagnosis.trim(),
          vitals: {
            systolic: null,
            diastolic: null,
            pulse: null,
            temperature: null,
            respiratoryRate: null,
            oxygenSaturation: null,
            weight: null,
            height: null,
          },
          prescription: {
            instructions: rxNotes.trim(),
            items: [],
          },
        },
      });

      toast.success("Prescription submitted and visit completed");
      setDiagnosis("");
      setRxNotes("");
      setSelectedFollowUpPreset("");
      setFollowUp("");
      invalidateClinicalCache("/admin/consultation-patients");
      invalidateClinicalCache("/admin/patients");
      window.dispatchEvent(new Event("queuecare:appointments-updated"));
      try {
        syncChannelRef.current?.postMessage("appointments-updated");
      } catch {}
    } catch (err) {
      toast.error(friendlyError(err));
    } finally {
      setSubmittingRx(false);
    }
  };

  const uploadFiles = async (filesToUpload: File[]) => {
    if (!activePatientId || filesToUpload.length === 0) return;
    const clinicId = activeAppointment?.clinicId || clinics[0]?.id || "";
    if (!clinicId) {
      toast.error("No clinic available for document upload.");
      return;
    }
    setUploadingReport(true);
    let uploadedCount = 0;
    try {
      const customTitle = reportTitle.trim();
      for (const file of filesToUpload) {
        const defaultTitle = file.name.replace(/\.[^.]+$/, "") || file.name;
        const title =
          customTitle && filesToUpload.length === 1
            ? customTitle
            : customTitle
              ? `${customTitle} — ${defaultTitle}`
              : defaultTitle;
        const mimeType =
          file.type === "image/jpeg" || file.type === "image/png"
            ? file.type
            : "application/pdf";
        const prep = await api<{ id: string; url?: string; ready?: boolean }>("/documents/upload", {
          method: "POST",
          body: {
            patientId: activePatientId,
            clinicId,
            visitId: activeAppointment?.visitId ?? selectedCompletedVisit?.id ?? null,
            documentType: "medical_document",
            title: title.slice(0, 160),
            description: "",
            filename: file.name,
            mimeType,
            fileSize: file.size,
          },
        });
        if (prep.url) {
          await uploadPrivateFile(prep.url, file, () => {});
        }
        await api(`/documents/${encodeURIComponent(prep.id)}/complete`, {
          method: "POST",
          body: {},
        });
        await api(`/documents/${encodeURIComponent(prep.id)}/release`, {
          method: "PUT",
          body: { patientVisible: true },
        }).catch(() => {});
        uploadedCount++;
      }
      toast.success(
        uploadedCount === 1
          ? "Medical report attached to patient record"
          : `${uploadedCount} medical reports attached to patient record`,
      );
      setReportTitle("");
      setReportFiles([]);
      if (fileInputRef.current) fileInputRef.current.value = "";
      invalidateClinicalCache("/documents");
      docsRemote.reload();
    } catch (err) {
      toast.error(friendlyError(err));
    } finally {
      setUploadingReport(false);
    }
  };

  const handleAttachButtonClick = () => {
    if (uploadingReport) return;
    if (reportFiles.length === 0) {
      fileInputRef.current?.click();
      return;
    }
    void uploadFiles(reportFiles);
  };

  const openOrDownloadSignedUrl = async (url: string, filename: string, mode: "view" | "download") => {
    if (mode === "view") {
      window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error("Download failed");
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(objectUrl);
    } catch {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  const handleDocumentAction = async (
    docId: string,
    filename: string,
    mode: "view" | "download",
  ) => {
    try {
      const res = await api<{ url: string }>(`/documents/${encodeURIComponent(docId)}/download`);
      await openOrDownloadSignedUrl(res.url, filename, mode);
    } catch (err) {
      toast.error(friendlyError(err));
    }
  };

  const handleAttachmentAction = async (
    attId: string,
    filename: string,
    mode: "view" | "download",
  ) => {
    try {
      const res = await api<{ url: string }>(
        `/appointment-attachments/${encodeURIComponent(attId)}/download`,
      );
      await openOrDownloadSignedUrl(res.url, filename, mode);
    } catch (err) {
      toast.error(friendlyError(err));
    }
  };

  const patientProfile = recordRemote.data?.profile;
  const appointmentAge =
    contextRemote.data?.patientAge ?? activeAppointment?.patientAge ?? null;
  const profileAge = activeEntry?.isAccountOwner
    ? ageOnDate(patientProfile?.dateOfBirth ?? null)
    : null;
  const patientAge =
    appointmentAge !== null ? appointmentAge : profileAge !== null && profileAge > 0 ? profileAge : null;
  const hasBookableRecord = Boolean(activeAppointment || activeLegacyVisit);
  const documents = docsRemote.data ?? [];
  const attachments = contextRemote.data?.attachments ?? [];
  const isAppointmentCompleted =
    activeAppointment?.status === "completed" || Boolean(selectedCompletedVisit);
  const isAppointmentCancelled = activeAppointment?.status === "cancelled";

  // Dropdown options: today's, upcoming scheduled, and past completed appointments
  const dropdownAppointments = useMemo(() => {
    if (!activeEntry) return [];
    return activeEntry.appointments.filter(
      (a) =>
        a.scheduledAt.slice(0, 10) >= todayKey ||
        a.status === "completed" ||
        a.id === activeAppointment?.id,
    );
  }, [activeEntry, todayKey, activeAppointment?.id]);

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-slate-900 tracking-tight">
            Patient Consultation
          </h2>
          <p className="text-sm font-medium text-slate-600 mt-1">
            Select a patient below or search by disease, write prescriptions with follow-up options, and attach reports.
          </p>
        </div>
        <Link
          to="/admin"
          className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-xl transition w-fit"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Back to Appointments</span>
        </Link>
      </div>

      {/* 1. Select Patient Record (Today's Booked Appointments Only) */}
      <section className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="font-bold text-slate-900 text-base">Select Patient Record</h3>
            <p className="text-xs font-medium text-slate-600 mt-0.5">
              Search by disease, symptom, or patient name to load consultation &amp; prescription
            </p>
          </div>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search past completed visits by disease, symptom, or patient..."
            className="w-full sm:w-96 lg:w-[28rem] px-4 py-2.5 bg-slate-50/70 border border-slate-200 rounded-xl text-sm font-medium text-slate-800 placeholder:text-slate-500 focus:bg-white focus:outline-none focus:border-teal-500"
          />
        </div>

        {!patientsRemote.data ? (
          patientsRemote.error ? (
            <div className="py-2 text-sm">
              <p role="alert" className="text-rose-600 font-medium mb-2">
                {patientsRemote.error}
              </p>
              <button
                type="button"
                onClick={patientsRemote.reload}
                className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
              >
                Try again
              </button>
            </div>
          ) : (
            <p className="py-2 text-sm font-medium text-slate-600">
              Loading today&apos;s appointments…
            </p>
          )
        ) : patients.length === 0 ? (
          <div className="py-6 text-center">
            <p className="text-sm font-semibold text-slate-700">
              {query.trim()
                ? "No past completed appointments found"
                : "No appointments booked for today"}
            </p>
            <p className="text-xs font-medium text-slate-600 mt-1">
              {query.trim()
                ? "Try another disease, symptom, or patient name."
                : "Booked appointments for today will appear here."}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {patients.map((pat) => {
              const isSelected = pat.key === activeEntry?.key;
              const primaryApt = pickDefaultAppointment(
                pat.appointments,
                searchParams.appointmentId,
                Boolean(query.trim()),
              );
              const rxCount = pat.completedRxCount ?? 0;
              return (
                <button
                  key={pat.key}
                  type="button"
                  onClick={() => {
                    setSelectedEntryKey(pat.key);
                    const def = pickDefaultAppointment(
                      pat.appointments,
                      undefined,
                      Boolean(query.trim()),
                    );
                    setSelectedRecordKey(def ? `apt:${def.id}` : "");
                  }}
                  className={`w-full text-left p-3.5 rounded-xl border transition flex items-start justify-between gap-3 ${
                    isSelected
                      ? "bg-teal-50/50 border-teal-600 ring-1 ring-teal-600/15"
                      : "bg-slate-50/40 border-slate-200/90 hover:bg-slate-50 hover:border-slate-300"
                  }`}
                >
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-slate-900 truncate">{pat.displayName}</p>
                    <p className="text-xs font-medium text-slate-600 mt-0.5 truncate">
                      {pat.phone}
                    </p>
                    <p className="text-xs font-medium text-slate-600 mt-0.5 truncate">
                      {primaryApt?.clinicName || pat.clinicName || "Clinic"} &bull; {rxCount} Rx
                    </p>
                  </div>
                  {primaryApt && (
                    <span
                      className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full shrink-0 capitalize ${
                        primaryApt.status === "completed"
                          ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                          : primaryApt.status === "cancelled"
                            ? "bg-slate-100 text-slate-600 border border-slate-200"
                            : "bg-blue-50 text-blue-700 border border-blue-200"
                      }`}
                    >
                      {primaryApt.status}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Active Patient Workspace */}
      {!activeEntry ? null : !recordRemote.data ? (
        recordRemote.error ? (
          <div className="py-2 text-sm">
            <p role="alert" className="text-rose-600 font-medium mb-2">
              {recordRemote.error}
            </p>
            <button
              type="button"
              onClick={recordRemote.reload}
              className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
            >
              Try again
            </button>
          </div>
        ) : (
          <p className="py-2 text-sm font-medium text-slate-600">Loading patient record…</p>
        )
      ) : (
        <>
          {/* 2. Selected Patient Details & Complaint */}
          <section className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-6 space-y-4">
            <div className="pb-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <h3 className="font-bold text-slate-900 text-lg">{activeEntry.displayName}</h3>
                <p className="text-xs font-medium text-slate-600 mt-0.5">
                  {patientProfile?.phone || activeEntry.phone}
                  {patientAge !== null ? ` • ${patientAge} yrs` : ""}
                  {activeAppointment
                    ? ` • ${activeAppointment.clinicName} • ${formatDateOnly(activeAppointment.scheduledAt)}`
                    : activeLegacyVisit
                      ? ` • ${activeLegacyVisit.clinicName} • ${formatDateOnly(activeLegacyVisit.visitAt)}`
                      : ""}
                </p>
              </div>

              {(dropdownAppointments.length > 0 || unlinkedVisits.length > 0) && (
                <div className="flex flex-wrap items-center gap-2.5">
                  <select
                    value={resolvedRecordKey}
                    onChange={(e) => setSelectedRecordKey(e.target.value)}
                    aria-label="Select appointment or past consultation record"
                    className="w-full sm:w-auto sm:min-w-[240px] max-w-full text-xs font-semibold bg-white border border-slate-200 rounded-xl px-3 py-2 text-slate-800 focus:outline-none focus:border-teal-500"
                  >
                    {dropdownAppointments.map((apt) => (
                      <option key={apt.id} value={`apt:${apt.id}`}>
                        {formatDateOnly(apt.scheduledAt)}
                        {apt.diagnosis
                          ? ` — ${apt.diagnosis}`
                          : ` — ${apt.clinicName}`}{" "}
                        ({apt.status})
                      </option>
                    ))}
                    {unlinkedVisits.map((v) => (
                      <option key={v.id} value={`visit:${v.id}`}>
                        {formatDateOnly(v.visitAt)} — {v.diagnosis || "Consultation"} ({v.status})
                      </option>
                    ))}
                  </select>


                </div>
              )}
            </div>

            <div>
              <p className="text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1.5">
                Reason / Patient Complaint
              </p>
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80 text-sm text-slate-800 leading-relaxed min-h-[72px] whitespace-pre-line">
                {contextRemote.data?.patientNotes ||
                  activeAppointment?.patientNotes ||
                  activeAppointment?.reason ||
                  activeLegacyVisit?.reasonForVisit ||
                  "No complaint or symptoms recorded for this appointment."}
              </div>
            </div>
          </section>

          {/* 3. Write Prescription */}
          <section className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-6 space-y-4">
            <div>
              <h4 className="font-bold text-slate-900 text-base">Write Prescription</h4>
              <p className="text-xs font-medium text-slate-600 mt-0.5">
                Enter diagnosis, medication instructions, and select or save a follow-up note.
              </p>
            </div>

            {!hasBookableRecord ? (
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80">
                <p className="text-sm font-semibold text-slate-800">No Appointment Booked</p>
                <p className="text-xs font-medium text-slate-600 mt-0.5">
                  This patient has not booked an appointment yet. A prescription can only be
                  submitted for a scheduled appointment.
                </p>
              </div>
            ) : isAppointmentCancelled ? (
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80">
                <p className="text-sm font-semibold text-slate-800">Appointment Cancelled</p>
                <p className="text-xs font-medium text-slate-600 mt-0.5">
                  This appointment was cancelled, so a prescription cannot be submitted for it.
                </p>
              </div>
            ) : isAppointmentCompleted ? (
              <div className="p-4 rounded-xl bg-emerald-50/70 border border-emerald-200/80 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-emerald-900">Consultation Completed</p>
                  <p className="text-xs font-medium text-emerald-800 mt-0.5">
                    A prescription has already been submitted for this visit.
                  </p>
                </div>
                {selectedCompletedVisit && (
                  <button
                    type="button"
                    onClick={() => setModalRx(selectedCompletedVisit)}
                    className="px-3.5 py-2 text-xs font-semibold text-teal-700 bg-white border border-teal-200 hover:bg-teal-50 rounded-xl transition"
                  >
                    View Prescription
                  </button>
                )}
              </div>
            ) : (
              <form onSubmit={handleSubmitPrescription} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Diagnosis
                  </label>
                  <input
                    type="text"
                    required
                    value={diagnosis}
                    onChange={(e) => setDiagnosis(e.target.value)}
                    placeholder="e.g., Acute Viral Upper Respiratory Infection"
                    className="w-full px-3.5 py-2.5 border border-slate-200 rounded-xl text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-teal-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Medicines &amp; Dosage Instructions
                  </label>
                  <textarea
                    rows={4}
                    required
                    value={rxNotes}
                    onChange={(e) => setRxNotes(e.target.value)}
                    placeholder="1. Tab. Paracetamol 500mg — 1 tab every 8 hours after meals..."
                    className="w-full px-3.5 py-2.5 border border-slate-200 rounded-xl text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-teal-500"
                  />
                </div>

                {/* Follow-Up Selector & Custom Preset Box */}
                <div className="rounded-xl border border-slate-200/90 bg-slate-50/70 p-4 space-y-3">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Select Follow-Up From List
                      </label>
                      <select
                        value={selectedFollowUpPreset}
                        onChange={(e) => {
                          const val = e.target.value;
                          setSelectedFollowUpPreset(val);
                          if (val) setFollowUp(val);
                        }}
                        className="w-full px-3.5 py-2 bg-white border border-slate-200 rounded-xl text-xs font-medium text-slate-800 focus:outline-none focus:border-teal-500"
                      >
                        <option value="">-- Select Follow-Up From List --</option>
                        {followUpPresets.map((preset) => (
                          <option key={preset} value={preset}>
                            {preset}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Add New Follow-Up to List
                      </label>
                      <div className="flex flex-col sm:flex-row items-stretch sm:items-start gap-2">
                        <textarea
                          rows={2}
                          value={newFollowUpOption}
                          onChange={(e) => setNewFollowUpOption(e.target.value)}
                          placeholder="Type new follow-up option..."
                          className="flex-1 min-h-[64px] px-3.5 py-2.5 bg-white border border-slate-200 rounded-xl text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-teal-500 resize-y"
                        />
                        <button
                          type="button"
                          onClick={handleAddFollowUpOption}
                          className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-xl transition whitespace-nowrap shrink-0"
                        >
                          + Add to List
                        </button>
                      </div>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Selected Follow-Up Message (Included in Prescription)
                    </label>
                    <textarea
                      rows={3}
                      value={followUp}
                      onChange={(e) => setFollowUp(e.target.value)}
                      placeholder="Choose from the list above or add a new option to the list..."
                      className="w-full min-h-[84px] px-3.5 py-2.5 bg-white border border-slate-200 rounded-xl text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-teal-500 resize-y"
                    />
                  </div>
                </div>

                <div className="pt-1 flex justify-end">
                  <button
                    type="submit"
                    disabled={submittingRx}
                    className="w-full sm:w-auto px-5 py-2.5 bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-xs font-semibold rounded-xl shadow-xs transition"
                  >
                    {submittingRx
                      ? "Submitting…"
                      : "Submit Prescription & Complete Visit"}
                  </button>
                </div>
              </form>
            )}
          </section>

          {/* 4. Medical Reports Section */}
          <section className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <h4 className="font-bold text-slate-900 text-base">Medical Reports</h4>
                <p className="text-xs font-medium text-slate-600 mt-0.5">
                  Patient-uploaded reports and doctor clinical attachments
                </p>
              </div>
              <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2">
                <input
                  type="text"
                  value={reportTitle}
                  onChange={(e) => setReportTitle(e.target.value)}
                  placeholder="Report title (e.g., Chest X-Ray)"
                  className="w-full sm:w-auto px-3 py-2 border border-slate-200 rounded-xl text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-teal-500"
                />
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept=".pdf,image/jpeg,image/png"
                  onChange={(e) => {
                    const selected = Array.from(e.target.files ?? []);
                    if (selected.length > 0) {
                      setReportFiles((prev) => [...prev, ...selected]);
                    }
                  }}
                  className="sr-only"
                />

                <button
                  type="button"
                  onClick={handleAttachButtonClick}
                  disabled={uploadingReport}
                  className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold rounded-xl transition whitespace-nowrap"
                >
                  {uploadingReport
                    ? "Uploading…"
                    : reportFiles.length > 0
                      ? `Upload (${reportFiles.length})`
                      : "+ Attach Report"}
                </button>
              </div>
            </div>

            {reportFiles.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {reportFiles.map((file, idx) => (
                  <span
                    key={`${file.name}-${idx}`}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-teal-50 border border-teal-200/80 text-xs text-teal-800"
                  >
                    <FileText className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate max-w-[200px]">{file.name}</span>
                    <button
                      type="button"
                      onClick={() => setReportFiles((prev) => prev.filter((_, i) => i !== idx))}
                      aria-label={`Remove ${file.name}`}
                      className="text-teal-700 hover:text-teal-950"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div className="space-y-2.5">
              {attachments.map((att) => (
                <div
                  key={att.id}
                  className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="text-xs font-semibold text-slate-900 break-words">
                      {att.title || att.filename}
                    </p>
                    <p className="text-xs font-medium text-slate-600 break-words">
                      {formatDateOnly(att.createdAt)} &bull; Uploaded by Patient
                    </p>
                    <p className="text-xs font-medium text-slate-500 break-all">
                      {att.filename}
                    </p>
                  </div>
                  {att.status === "ready" ? (
                    <div className="flex items-center justify-end gap-2 shrink-0 self-end sm:self-center">
                      <button
                        type="button"
                        onClick={() => void handleAttachmentAction(att.id, att.filename, "view")}
                        className="inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 px-3 py-1.5 rounded-lg transition"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>View</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void handleAttachmentAction(att.id, att.filename, "download")
                        }
                        className="inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-teal-700 bg-teal-50 border border-teal-200/70 hover:bg-teal-100 px-3 py-1.5 rounded-lg transition"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download</span>
                      </button>
                    </div>
                  ) : (
                    <span className="self-end sm:self-center text-[11px] font-semibold text-slate-600 bg-slate-100 px-2.5 py-1 rounded-lg shrink-0">
                      {att.status}
                    </span>
                  )}
                </div>
              ))}

              {documents.map((doc) => (
                <div
                  key={doc.id}
                  className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="text-xs font-semibold text-slate-900 break-words">{doc.title}</p>
                    <p className="text-xs font-medium text-slate-600 break-words">
                      {formatDateOnly(doc.created_at)} &bull; {doc.clinic_name}
                    </p>
                    <p className="text-xs font-medium text-slate-500 break-all">
                      {doc.original_filename}
                    </p>
                  </div>
                  <div className="flex items-center justify-end gap-2 shrink-0 self-end sm:self-center">
                    <button
                      type="button"
                      onClick={() =>
                        void handleDocumentAction(doc.id, doc.original_filename, "view")
                      }
                      className="inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 px-3 py-1.5 rounded-lg transition"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>View</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void handleDocumentAction(doc.id, doc.original_filename, "download")
                      }
                      className="inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-teal-700 bg-teal-50 border border-teal-200/70 hover:bg-teal-100 px-3 py-1.5 rounded-lg transition"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download</span>
                    </button>
                  </div>
                </div>
              ))}

              {attachments.length === 0 && documents.length === 0 && (
                <p className="text-xs font-medium text-slate-600">
                  No medical reports uploaded yet.
                </p>
              )}
            </div>
          </section>
        </>
      )}

      {/* Prescription Viewer Modal */}
      {modalRx && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl max-w-xl w-full shadow-xl border border-slate-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="font-bold text-slate-900 text-lg">Prescription</h3>
                <p className="text-xs font-medium text-slate-600">
                  {activeEntry?.displayName || modalRx.patientName} &bull; {modalRx.clinicName} &bull;{" "}
                  {formatDateOnly(modalRx.visitAt)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalRx(null)}
                className="p-1.5 rounded-lg text-slate-500 hover:text-slate-700 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto text-sm">
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/70 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-[11px] font-semibold text-slate-500 uppercase">Patient</p>
                  <p className="font-semibold text-slate-900">
                    {activeEntry?.displayName || modalRx.patientName}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-[11px] font-semibold text-slate-500 uppercase">Date</p>
                  <p className="font-semibold text-slate-800">{formatDateOnly(modalRx.visitAt)}</p>
                </div>
              </div>

              <div className="p-5 rounded-xl bg-slate-50 border border-slate-200/70 space-y-3">
                <div>
                  <p className="text-[11px] font-semibold text-slate-500 uppercase">Diagnosis</p>
                  <p className="font-semibold text-slate-900">
                    {modalRx.diagnosis || modalRx.patientSummary || "Clinical consultation"}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-semibold text-slate-500 uppercase">
                    Medicines &amp; Instructions
                  </p>
                  <p className="text-slate-800 whitespace-pre-line">
                    {formatVisitRxText(modalRx) || "No medicines recorded."}
                  </p>
                </div>
                {(modalRx.followUpInstructions || modalRx.followUpDate) && (
                  <div className="pt-2 border-t border-slate-200/70">
                    <p className="text-[11px] font-semibold text-slate-500 uppercase">Follow-Up</p>
                    <p className="text-slate-700">
                      {modalRx.followUpDate ? `${formatDateOnly(modalRx.followUpDate)}${modalRx.followUpInstructions ? " — " : ""}` : ""}
                      {modalRx.followUpInstructions || (modalRx.followUpDate ? "Follow-up visit recommended." : "")}
                    </p>
                  </div>
                )}
              </div>
            </div>

            <div className="px-6 py-4 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2.5">
              <a
                download
                href={`/api/admin/visits/${encodeURIComponent(modalRx.id)}/prescription-pdf`}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-xl transition"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download</span>
              </a>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-xl shadow-xs transition"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Print</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
