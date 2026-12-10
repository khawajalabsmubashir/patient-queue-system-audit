import { useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute, Link, useSearch } from "@tanstack/react-router";
import { ArrowLeft, Download, Eye, FileText, Paperclip, Printer, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { ClinicalLoading, invalidateClinicalCache, useClinicalData } from "@/components/clinical";
import { formatDateOnly, formatTime12h } from "@/domain/date-format";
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
): ConsultationAppointmentSummary | null {
  if (preferredAppointmentId) {
    const exact = appointments.find((a) => a.id === preferredAppointmentId);
    if (exact) return exact;
  }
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

  const [query, setQuery] = useState("");
  const [selectedEntryKey, setSelectedEntryKey] = useState<string>("");
  const [selectedRecordKey, setSelectedRecordKey] = useState<string>(
    searchParams.appointmentId ? `apt:${searchParams.appointmentId}` : "",
  );

  const patientsRemote = useClinicalData<ConsultationPatientEntry[]>(
    `/admin/consultation-patients?q=${encodeURIComponent(query)}`,
  );

  const patients = patientsRemote.data ?? [];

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
    const defApt = pickDefaultAppointment(activeEntry.appointments, searchParams.appointmentId);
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
    setFollowUp("");
  }, [activeEntry?.key, resolvedRecordKey]);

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
          followUpDate: null,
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
      setFollowUp("");
      invalidateClinicalCache("/admin/consultation-patients");
      invalidateClinicalCache("/admin/patients");
      patientsRemote.reload();
      recordRemote.reload();
      contextRemote.reload();
      window.dispatchEvent(new Event("queuecare:updated"));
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

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-slate-900 tracking-tight">
            Patient Consultation
          </h2>
          <p className="text-sm text-slate-500 mt-0.5">
            Select a patient on the left or examine directly, write prescriptions with follow-up notes, and attach reports.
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

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Side: Patient Selection List */}
        <aside className="lg:col-span-4 bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
          <div className="px-4 py-3.5 border-b border-slate-100 bg-slate-50/60 space-y-2.5">
            <div>
              <h3 className="font-bold text-slate-900 text-sm">Patients</h3>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Search by disease, symptom, or patient name
              </p>
            </div>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search disease, symptom, or name..."
              className="w-full px-3.5 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-teal-500"
            />
          </div>

          <div className="divide-y divide-slate-100 max-h-[70vh] overflow-y-auto">
            {!patientsRemote.data ? (
              <div className="p-4">
                <ClinicalLoading error={patientsRemote.error} retry={patientsRemote.reload} />
              </div>
            ) : patients.length === 0 ? (
              <div className="px-4 py-8 text-center">
                <p className="text-xs font-semibold text-slate-600">
                  No matching patient records found
                </p>
                <p className="text-[11px] text-slate-400 mt-1">
                  Try another disease, symptom, or patient name.
                </p>
              </div>
            ) : (
              patients.map((pat) => {
                const isSelected = pat.key === activeEntry?.key;
                const primaryApt = pickDefaultAppointment(pat.appointments);
                return (
                  <button
                    key={pat.key}
                    type="button"
                    onClick={() => {
                      setSelectedEntryKey(pat.key);
                      const def = pickDefaultAppointment(pat.appointments);
                      setSelectedRecordKey(def ? `apt:${def.id}` : "");
                    }}
                    className={`w-full text-left px-4 py-3.5 transition flex items-start justify-between gap-3 border-l-4 ${
                      isSelected
                        ? "bg-teal-50/90 border-teal-600"
                        : "bg-white hover:bg-slate-50 border-transparent"
                    }`}
                  >
                    <div className="min-w-0">
                      <p
                        className={`text-sm font-semibold truncate ${
                          isSelected ? "text-teal-900" : "text-slate-900"
                        }`}
                      >
                        {pat.displayName}
                      </p>
                      <p className="text-xs text-slate-500 mt-0.5 truncate">{pat.phone}</p>
                      <p className="text-[11px] text-slate-400 mt-0.5 truncate">
                        {primaryApt?.clinicName || pat.clinicName || "General Record"}
                      </p>
                    </div>
                    {primaryApt && (
                      <span
                        className={`text-[11px] font-semibold px-2 py-0.5 rounded-full shrink-0 capitalize ${
                          primaryApt.status === "completed"
                            ? "bg-emerald-50 text-emerald-700"
                            : primaryApt.status === "cancelled" || primaryApt.status === "no_show"
                              ? "bg-slate-100 text-slate-500"
                              : "bg-blue-50 text-blue-700"
                        }`}
                      >
                        {primaryApt.status.replaceAll("_", " ")}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Right Side: Active Patient Consultation Workspace */}
        <div className="lg:col-span-8 space-y-5">
          {!activeEntry ? (
            <div className="bg-white rounded-2xl border border-slate-200/80 p-8 text-center text-sm text-slate-500">
              Select a patient from the list to begin consultation.
            </div>
          ) : !recordRemote.data ? (
            <div className="bg-white rounded-2xl border border-slate-200/80 p-6">
              <ClinicalLoading error={recordRemote.error} retry={recordRemote.reload} />
            </div>
          ) : (
            <>
              {/* Booking Form Summary */}
              <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-6 space-y-4">
                <div className="pb-4 border-b border-slate-100 space-y-3">
                  <div>
                    <h3 className="font-bold text-slate-900 text-lg">{activeEntry.displayName}</h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {patientProfile?.phone || activeEntry.phone}
                      {patientAge !== null ? ` • ${patientAge} yrs` : ""}
                      {activeAppointment
                        ? ` • ${activeAppointment.clinicName} • ${formatDateOnly(activeAppointment.scheduledAt)} at ${formatTime12h(activeAppointment.scheduledAt)}`
                        : activeLegacyVisit
                          ? ` • ${activeLegacyVisit.clinicName} • ${formatDateOnly(activeLegacyVisit.visitAt)}`
                          : " • Direct Consultation"}
                    </p>
                  </div>

                  {(activeEntry.appointments.length > 0 || unlinkedVisits.length > 0) && (
                    <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
                      <select
                        value={resolvedRecordKey}
                        onChange={(e) => setSelectedRecordKey(e.target.value)}
                        aria-label="Select appointment or consultation record"
                        className="text-xs font-medium bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-slate-700 focus:outline-none focus:border-teal-500 min-w-[240px] max-w-full"
                      >
                        {activeEntry.appointments.map((apt) => (
                          <option key={apt.id} value={`apt:${apt.id}`}>
                            {formatDateOnly(apt.scheduledAt)} at {formatTime12h(apt.scheduledAt)} —{" "}
                            {apt.clinicName} ({apt.status.replaceAll("_", " ")})
                          </option>
                        ))}
                        {unlinkedVisits.map((v) => (
                          <option key={v.id} value={`visit:${v.id}`}>
                            {formatDateOnly(v.visitAt)} — {v.diagnosis || "Consultation"} (
                            {v.status.replaceAll("_", " ")})
                          </option>
                        ))}
                      </select>

                      {isAppointmentCompleted && selectedCompletedVisit && (
                        <button
                          type="button"
                          onClick={() => setModalRx(selectedCompletedVisit)}
                          className="px-3.5 py-2 text-xs font-semibold text-teal-700 bg-teal-50 hover:bg-teal-100 rounded-xl transition whitespace-nowrap"
                        >
                          View Prescription
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <div>
                  <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1.5">
                    Reason / Patient Complaint
                  </p>
                  <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/70 text-sm text-slate-800 leading-relaxed min-h-[76px] whitespace-pre-line">
                    {contextRemote.data?.patientNotes ||
                      activeAppointment?.patientNotes ||
                      activeAppointment?.reason ||
                      activeLegacyVisit?.reasonForVisit ||
                      "No complaint or symptoms recorded for this appointment."}
                  </div>
                </div>
              </div>

              {/* Write Prescription Form */}
              <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-6">
                <h4 className="font-bold text-slate-900 text-base mb-4">Write Prescription</h4>
                {!hasBookableRecord ? (
                  <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80">
                    <p className="text-sm font-semibold text-slate-800">
                      No Appointment Booked
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5">
                      This patient has not booked an appointment yet. A prescription can only be submitted for a scheduled appointment.
                    </p>
                  </div>
                ) : isAppointmentCancelled ? (
                  <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80">
                    <p className="text-sm font-semibold text-slate-800">
                      Appointment Cancelled
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5">
                      This appointment was cancelled, so a prescription cannot be submitted for it.
                    </p>
                  </div>
                ) : isAppointmentCompleted ? (
                  <div className="p-4 rounded-xl bg-emerald-50/70 border border-emerald-200/80 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold text-emerald-900">
                        Consultation Completed
                      </p>
                      <p className="text-xs text-emerald-700 mt-0.5">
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
                        className="w-full px-3.5 py-2.5 border border-slate-200 rounded-xl text-sm focus:outline-none focus:border-teal-500"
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
                        className="w-full px-3.5 py-2.5 border border-slate-200 rounded-xl text-sm focus:outline-none focus:border-teal-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Follow-Up Message
                      </label>
                      <input
                        type="text"
                        value={followUp}
                        onChange={(e) => setFollowUp(e.target.value)}
                        placeholder="e.g., Follow up in 7 days if symptoms persist"
                        className="w-full px-3.5 py-2.5 border border-slate-200 rounded-xl text-sm focus:outline-none focus:border-teal-500"
                      />
                    </div>
                    <div className="pt-1 flex justify-end">
                      <button
                        type="submit"
                        disabled={submittingRx}
                        className="px-5 py-2.5 bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white text-xs font-semibold rounded-xl shadow-xs transition"
                      >
                        {submittingRx
                          ? "Submitting…"
                          : "Submit Prescription & Complete Visit"}
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* Medical Reports Section */}
              <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-6 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div>
                    <h4 className="font-bold text-slate-900 text-base">Medical Reports</h4>
                    <p className="text-xs text-slate-500">
                      Patient-uploaded reports and doctor clinical attachments
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={reportTitle}
                      onChange={(e) => setReportTitle(e.target.value)}
                      placeholder="Report title (optional)"
                      className="px-3 py-2 border border-slate-200 rounded-xl text-xs focus:outline-none focus:border-teal-500"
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
                      onClick={() => fileInputRef.current?.click()}
                      disabled={uploadingReport}
                      className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-xl transition whitespace-nowrap"
                    >
                      <Paperclip className="w-3.5 h-3.5" />
                      <span>Choose Files</span>
                    </button>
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
                          onClick={() =>
                            setReportFiles((prev) => prev.filter((_, i) => i !== idx))
                          }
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
                      className="p-3 rounded-xl bg-slate-50 border border-slate-200/70 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-900 truncate">
                          {att.title || att.filename}
                        </p>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          {formatDateOnly(att.createdAt)} &bull; Uploaded by Patient &bull;{" "}
                          {att.filename}
                        </p>
                      </div>
                      {att.status === "ready" ? (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleAttachmentAction(att.id, att.filename, "view")}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 px-2.5 py-1 rounded-lg"
                          >
                            <Eye className="w-3 h-3" />
                            <span>View</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void handleAttachmentAction(att.id, att.filename, "download")
                            }
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-700 bg-teal-50 hover:bg-teal-100 px-2.5 py-1 rounded-lg"
                          >
                            <Download className="w-3 h-3" />
                            <span>Download</span>
                          </button>
                        </div>
                      ) : (
                        <span className="text-[11px] font-semibold text-slate-500 bg-slate-100 px-2.5 py-1 rounded-lg shrink-0">
                          {att.status}
                        </span>
                      )}
                    </div>
                  ))}

                  {documents.map((doc) => (
                    <div
                      key={doc.id}
                      className="p-3 rounded-xl bg-slate-50 border border-slate-200/70 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-900 truncate">
                          {doc.title}
                        </p>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          {formatDateOnly(doc.created_at)} &bull; {doc.clinic_name} &bull;{" "}
                          {doc.original_filename}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            void handleDocumentAction(doc.id, doc.original_filename, "view")
                          }
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 px-2.5 py-1 rounded-lg"
                        >
                          <Eye className="w-3 h-3" />
                          <span>View</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void handleDocumentAction(doc.id, doc.original_filename, "download")
                          }
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-700 bg-teal-50 hover:bg-teal-100 px-2.5 py-1 rounded-lg"
                        >
                          <Download className="w-3 h-3" />
                          <span>Download</span>
                        </button>
                      </div>
                    </div>
                  ))}

                  {attachments.length === 0 && documents.length === 0 && (
                    <p className="text-xs text-slate-400">No medical reports uploaded yet.</p>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Prescription Viewer Modal */}
      {modalRx && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl max-w-xl w-full shadow-xl border border-slate-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="font-bold text-slate-900 text-lg">Prescription</h3>
                <p className="text-xs text-slate-500">
                  {activeEntry?.displayName || modalRx.patientName} &bull; {modalRx.clinicName} &bull;{" "}
                  {formatDateOnly(modalRx.visitAt)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalRx(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto text-sm">
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/70 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-[11px] font-semibold text-slate-400 uppercase">Patient</p>
                  <p className="font-semibold text-slate-900">
                    {activeEntry?.displayName || modalRx.patientName}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-[11px] font-semibold text-slate-400 uppercase">Date</p>
                  <p className="font-semibold text-slate-800">
                    {formatDateOnly(modalRx.visitAt)}
                  </p>
                </div>
              </div>

              <div className="p-5 rounded-xl bg-slate-50 border border-slate-200/70 space-y-3">
                <div>
                  <p className="text-[11px] font-semibold text-slate-400 uppercase">Diagnosis</p>
                  <p className="font-semibold text-slate-900">
                    {modalRx.diagnosis || modalRx.patientSummary || "Clinical consultation"}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-semibold text-slate-400 uppercase">
                    Medicines &amp; Instructions
                  </p>
                  <p className="text-slate-800 whitespace-pre-line">
                    {formatVisitRxText(modalRx) || "No medicines recorded."}
                  </p>
                </div>
                {modalRx.followUpInstructions && (
                  <div className="pt-2 border-t border-slate-200/70">
                    <p className="text-[11px] font-semibold text-slate-400 uppercase">
                      Follow-Up
                    </p>
                    <p className="text-slate-700">{modalRx.followUpInstructions}</p>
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
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-600 hover:bg-teal-700 rounded-xl shadow-xs transition"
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
