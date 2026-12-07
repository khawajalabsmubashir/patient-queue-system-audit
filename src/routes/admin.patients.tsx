import { useEffect, useMemo, useState } from "react";
import { createFileRoute, Link, useSearch } from "@tanstack/react-router";
import { ArrowLeft, Download, Printer, X } from "lucide-react";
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
import type { Appointment } from "@/types/local";
import type { PatientDocument } from "@/types/operations";
import type { PatientSearchRow } from "@/types/workflow";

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

function PatientConsultationView() {
  const searchParams = useSearch({ strict: false }) as {
    patientId?: string;
    appointmentId?: string;
  };
  const { clinics } = useClinicContext();

  const [query, setQuery] = useState("");
  const [selectedPatientId, setSelectedPatientId] = useState<string>(
    searchParams.patientId ?? "",
  );
  const [selectedAppointmentId, setSelectedAppointmentId] = useState<string>(
    searchParams.appointmentId ?? "",
  );

  const patientsRemote = useClinicalData<PatientSearchRow[]>(
    `/admin/patients/search?q=${encodeURIComponent(query)}&clinicId=all&conditionId=&clinical=${encodeURIComponent(query)}`,
  );
  const apptsRemote = useClinicalData<Appointment[]>("/admin/appointments?clinicId=all");

  const patients = patientsRemote.data ?? [];
  const allAppointments = apptsRemote.data ?? [];

  useEffect(() => {
    if (searchParams.patientId) setSelectedPatientId(searchParams.patientId);
    if (searchParams.appointmentId) setSelectedAppointmentId(searchParams.appointmentId);
  }, [searchParams.patientId, searchParams.appointmentId]);

  // Auto-select first patient when list loads and none is selected
  useEffect(() => {
    if (!selectedPatientId && patients.length > 0 && patients[0]) {
      setSelectedPatientId(patients[0].id);
    }
  }, [patients, selectedPatientId]);

  const activePatientId = selectedPatientId || patients[0]?.id || "";

  const recordRemote = useClinicalData<ClinicalRecord>(
    activePatientId ? `/admin/patients/${encodeURIComponent(activePatientId)}/record` : null,
  );
  const docsRemote = useClinicalData<PatientDocument[]>(
    activePatientId ? `/admin/documents?patientId=${encodeURIComponent(activePatientId)}` : null,
  );

  // Match active appointment for this patient
  const activeAppointment = useMemo(() => {
    if (!activePatientId) return null;
    if (selectedAppointmentId) {
      const found = allAppointments.find(
        (a) => a.id === selectedAppointmentId && a.patientId === activePatientId,
      );
      if (found) return found;
    }
    return (
      allAppointments.find(
        (a) =>
          a.patientId === activePatientId &&
          !["cancelled", "no_show"].includes(a.status),
      ) ?? null
    );
  }, [activePatientId, selectedAppointmentId, allAppointments]);

  const contextRemote = useClinicalData<AppointmentContext>(
    activeAppointment
      ? `/appointments/${encodeURIComponent(activeAppointment.id)}/context`
      : null,
  );

  // Prescription form state
  const [diagnosis, setDiagnosis] = useState("");
  const [rxNotes, setRxNotes] = useState("");
  const [followUp, setFollowUp] = useState("");
  const [submittingRx, setSubmittingRx] = useState(false);

  // Previous prescription viewer modal
  const [selectedOldRxIndex, setSelectedOldRxIndex] = useState("0");
  const [modalRx, setModalRx] = useState<ClinicalVisit | null>(null);

  // Attach report form state
  const [reportTitle, setReportTitle] = useState("");
  const [reportFile, setReportFile] = useState<File | null>(null);
  const [uploadingReport, setUploadingReport] = useState(false);

  const completedVisits = useMemo(
    () => (recordRemote.data?.visits ?? []).filter((v) => v.status === "completed"),
    [recordRemote.data?.visits],
  );
  const inProgressVisit = useMemo(
    () => (recordRemote.data?.visits ?? []).find((v) => v.status === "in_progress") ?? null,
    [recordRemote.data?.visits],
  );

  useEffect(() => {
    setSelectedOldRxIndex("0");
    setDiagnosis("");
    setRxNotes("");
    setFollowUp("");
  }, [activePatientId]);

  const handleSubmitPrescription = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePatientId) return;
    const clinicId =
      activeAppointment?.clinicId ||
      inProgressVisit?.clinicId ||
      clinics[0]?.id ||
      "";
    if (!clinicId) {
      toast.error("No clinic available for this consultation.");
      return;
    }
    setSubmittingRx(true);
    try {
      let visitId = inProgressVisit?.id;
      if (!visitId) {
        const started = await api<ClinicalVisit>(
          `/admin/patients/${encodeURIComponent(activePatientId)}/visits`,
          {
            method: "POST",
            body: {
              clinicId,
              ...(activeAppointment ? { appointmentId: activeAppointment.id } : {}),
              reasonForVisit:
                contextRemote.data?.patientNotes ||
                activeAppointment?.reason ||
                "Clinical consultation",
            },
          },
        );
        visitId = started.id;
      }

      await api(`/admin/visits/${encodeURIComponent(visitId)}/complete`, {
        method: "POST",
        body: {
          reasonForVisit:
            contextRemote.data?.patientNotes ||
            activeAppointment?.reason ||
            "Clinical consultation",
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
      invalidateClinicalCache("/admin/patients");
      recordRemote.reload();
      apptsRemote.reload();
      window.dispatchEvent(new Event("queuecare:updated"));
    } catch (err) {
      toast.error(friendlyError(err));
    } finally {
      setSubmittingRx(false);
    }
  };

  const handleAttachReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePatientId || !reportFile || !reportTitle.trim()) {
      toast.error("Choose a PDF/image file and enter a report title.");
      return;
    }
    const clinicId = activeAppointment?.clinicId || clinics[0]?.id || "";
    if (!clinicId) {
      toast.error("No clinic available for document upload.");
      return;
    }
    setUploadingReport(true);
    try {
      const prep = await api<{ id: string; uploadUrl: string }>("/admin/documents/prepare", {
        method: "POST",
        body: {
          patientId: activePatientId,
          clinicId,
          documentType: "medical_document",
          title: reportTitle.trim(),
          description: "",
          filename: reportFile.name,
          mimeType: reportFile.type || "application/pdf",
          fileSize: reportFile.size,
          patientVisible: true,
        },
      });
      await uploadPrivateFile(prep.uploadUrl, reportFile, () => {});
      await api(`/admin/documents/${encodeURIComponent(prep.id)}/complete`, {
        method: "POST",
        body: {},
      });
      toast.success("Medical report attached to patient record");
      setReportTitle("");
      setReportFile(null);
      docsRemote.reload();
    } catch (err) {
      toast.error(friendlyError(err));
    } finally {
      setUploadingReport(false);
    }
  };

  const handleDownloadDocument = async (docId: string) => {
    try {
      const res = await api<{ url: string }>(`/documents/${encodeURIComponent(docId)}/download`);
      window.open(res.url, "_blank", "noopener,noreferrer");
    } catch (err) {
      toast.error(friendlyError(err));
    }
  };

  const handleDownloadAttachment = async (attId: string) => {
    try {
      const res = await api<{ url: string }>(
        `/appointment-attachments/${encodeURIComponent(attId)}/download`,
      );
      window.open(res.url, "_blank", "noopener,noreferrer");
    } catch (err) {
      toast.error(friendlyError(err));
    }
  };

  const patientProfile = recordRemote.data?.profile;
  const patientAge = ageOnDate(patientProfile?.dateOfBirth ?? null);
  const documents = docsRemote.data ?? [];
  const attachments = contextRemote.data?.attachments ?? [];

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
              placeholder="Search disease or keyword (e.g., fever)..."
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
                  Try another disease or keyword such as &ldquo;fever&rdquo;, &ldquo;cough&rdquo;, or &ldquo;thyroid&rdquo;.
                </p>
              </div>
            ) : (
              patients.map((pat) => {
                const isSelected = pat.id === activePatientId;
                const patApt = allAppointments.find((a) => a.patientId === pat.id);
                return (
                  <button
                    key={pat.id}
                    type="button"
                    onClick={() => {
                      setSelectedPatientId(pat.id);
                      setSelectedAppointmentId(patApt?.id ?? "");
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
                        {pat.full_name}
                      </p>
                      <p className="text-xs text-slate-500 mt-0.5 truncate">{pat.phone}</p>
                      <p className="text-[11px] text-slate-400 mt-0.5 truncate">
                        {pat.clinic_name || "General Record"}
                      </p>
                    </div>
                    {patApt && (
                      <span
                        className={`text-[11px] font-semibold px-2 py-0.5 rounded-full shrink-0 capitalize ${
                          patApt.status === "completed"
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-blue-50 text-blue-700"
                        }`}
                      >
                        {patApt.status.replaceAll("_", " ")}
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
          {!activePatientId ? (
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
                <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
                  <div>
                    <h3 className="font-bold text-slate-900 text-lg">
                      {patientProfile?.fullName}
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {patientProfile?.phone}
                      {patientAge !== null ? ` · ${patientAge} yrs` : ""}
                      {activeAppointment
                        ? ` · ${activeAppointment.clinicName} · ${formatDateOnly(activeAppointment.scheduledAt)} at ${formatTime12h(activeAppointment.scheduledAt)}`
                        : " · Direct Consultation"}
                    </p>
                  </div>

                  {completedVisits.length > 0 && (
                    <div className="flex items-center gap-2">
                      <select
                        value={selectedOldRxIndex}
                        onChange={(e) => setSelectedOldRxIndex(e.target.value)}
                        className="text-xs font-medium bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-slate-700 focus:outline-none focus:border-teal-500"
                      >
                        {completedVisits.map((v, idx) => (
                          <option key={v.id} value={String(idx)}>
                            {formatDateOnly(v.visitAt)} — {v.diagnosis || "Consultation"}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => {
                          const rx = completedVisits[Number(selectedOldRxIndex)];
                          if (rx) setModalRx(rx);
                        }}
                        className="px-3.5 py-2 text-xs font-semibold text-teal-700 bg-teal-50 hover:bg-teal-100 rounded-xl transition whitespace-nowrap"
                      >
                        View Prescription
                      </button>
                    </div>
                  )}
                </div>

                <div>
                  <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1.5">
                    Reason / Patient Complaint
                  </p>
                  <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/70 text-sm text-slate-800 leading-relaxed min-h-[76px]">
                    {contextRemote.data?.patientNotes ||
                      activeAppointment?.reason ||
                      "General clinical consultation & prescription review"}
                  </div>
                </div>
              </div>

              {/* Write Prescription Form */}
              <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-6">
                <h4 className="font-bold text-slate-900 text-base mb-4">Write Prescription</h4>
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
                  <form onSubmit={handleAttachReport} className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      required
                      value={reportTitle}
                      onChange={(e) => setReportTitle(e.target.value)}
                      placeholder="Report title (e.g., Chest X-Ray)"
                      className="px-3 py-2 border border-slate-200 rounded-xl text-xs focus:outline-none focus:border-teal-500"
                    />
                    <input
                      type="file"
                      accept=".pdf,image/jpeg,image/png"
                      onChange={(e) => setReportFile(e.target.files?.[0] ?? null)}
                      className="text-xs text-slate-600 max-w-[180px]"
                    />
                    <button
                      type="submit"
                      disabled={uploadingReport}
                      className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold rounded-xl transition whitespace-nowrap"
                    >
                      {uploadingReport ? "Uploading…" : "+ Attach Report"}
                    </button>
                  </form>
                </div>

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
                        <button
                          type="button"
                          onClick={() => void handleDownloadAttachment(att.id)}
                          className="text-[11px] font-semibold text-teal-700 bg-teal-50 hover:bg-teal-100 px-2.5 py-1 rounded-lg shrink-0"
                        >
                          Download
                        </button>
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
                      <button
                        type="button"
                        onClick={() => void handleDownloadDocument(doc.id)}
                        className="text-[11px] font-semibold text-teal-700 bg-teal-50 hover:bg-teal-100 px-2.5 py-1 rounded-lg shrink-0"
                      >
                        Download
                      </button>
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

      {/* Old Prescription Viewer Modal */}
      {modalRx && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl max-w-xl w-full shadow-xl border border-slate-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="font-bold text-slate-900 text-lg">Prescription</h3>
                <p className="text-xs text-slate-500">
                  {modalRx.patientName} &bull; {modalRx.clinicName} &bull;{" "}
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
                  <p className="font-semibold text-slate-900">{modalRx.patientName}</p>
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
