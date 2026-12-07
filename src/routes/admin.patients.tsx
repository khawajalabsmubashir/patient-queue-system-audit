import { useEffect, useMemo, useState } from "react";
import { createFileRoute, Link, useSearch } from "@tanstack/react-router";
import { ArrowLeft, Download, Printer } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { ClinicalLoading, invalidateClinicalCache, useClinicalData } from "@/components/clinical";
import { SelectField } from "@/components/form-controls";
import { Btn, PageHeader } from "@/components/qc";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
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
          a.patientId === activePatientId && !["cancelled", "no_show"].includes(a.status),
      ) ?? null
    );
  }, [activePatientId, selectedAppointmentId, allAppointments]);

  const contextRemote = useClinicalData<AppointmentContext>(
    activeAppointment
      ? `/appointments/${encodeURIComponent(activeAppointment.id)}/context`
      : null,
  );

  const [diagnosis, setDiagnosis] = useState("");
  const [rxNotes, setRxNotes] = useState("");
  const [followUp, setFollowUp] = useState("");
  const [submittingRx, setSubmittingRx] = useState(false);

  const [selectedOldRxIndex, setSelectedOldRxIndex] = useState("0");
  const [modalRx, setModalRx] = useState<ClinicalVisit | null>(null);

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
      activeAppointment?.clinicId || inProgressVisit?.clinicId || clinics[0]?.id || "";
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
      <PageHeader
        title="Patient Consultation"
        sub="Select a patient, review complaints and reports, and submit prescriptions."
        right={
          <Link to="/admin">
            <Btn variant="secondary" className="w-full sm:w-auto">
              <ArrowLeft className="size-4" aria-hidden="true" />
              <span>Back to Appointments</span>
            </Btn>
          </Link>
        }
      />

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        {/* Left Side: Patient Selection List */}
        <aside className="surface overflow-hidden lg:col-span-4">
          <div className="space-y-2.5 border-b border-border bg-muted/40 px-4 py-3.5">
            <div>
              <h2 className="text-sm font-bold text-foreground">Patients</h2>
              <p className="mt-0.5 text-xs font-medium text-foreground/75">
                Search by disease, symptom, or patient name
              </p>
            </div>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search disease or keyword (e.g., fever)..."
              className="h-10 w-full rounded-xl border border-input bg-card px-3.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none sm:text-sm"
            />
          </div>

          <div className="max-h-[45vh] divide-y divide-border overflow-y-auto lg:max-h-[70vh]">
            {!patientsRemote.data ? (
              <div className="p-4">
                <ClinicalLoading error={patientsRemote.error} retry={patientsRemote.reload} />
              </div>
            ) : patients.length === 0 ? (
              <div className="px-4 py-8 text-center">
                <p className="text-sm font-semibold text-foreground">
                  No matching patient records found
                </p>
                <p className="mt-1 text-xs font-medium text-foreground/70">
                  Try another keyword such as &ldquo;fever&rdquo;, &ldquo;cough&rdquo;, or &ldquo;thyroid&rdquo;.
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
                    className={`flex w-full items-start justify-between gap-3 border-l-4 px-4 py-3.5 text-left transition ${
                      isSelected
                        ? "border-primary bg-primary-soft/60"
                        : "border-transparent bg-card hover:bg-muted/40"
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-foreground">
                        {pat.full_name}
                      </p>
                      <p className="mt-0.5 truncate text-xs font-medium text-foreground/75">
                        {pat.phone}
                      </p>
                      <p className="mt-0.5 truncate text-xs text-muted-foreground">
                        {pat.clinic_name || "General Record"}
                      </p>
                    </div>
                    {patApt && (
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold capitalize ${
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
        <div className="space-y-5 lg:col-span-8">
          {!activePatientId ? (
            <div className="surface p-8 text-center text-sm font-medium text-muted-foreground">
              Select a patient from the list to begin consultation.
            </div>
          ) : !recordRemote.data ? (
            <div className="surface p-6">
              <ClinicalLoading error={recordRemote.error} retry={recordRemote.reload} />
            </div>
          ) : (
            <>
              {/* Booking Form Summary */}
              <div className="surface space-y-4 p-5 sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
                  <div className="min-w-0">
                    <h2 className="text-lg font-bold text-foreground">
                      {patientProfile?.fullName}
                    </h2>
                    <p className="mt-0.5 text-xs font-medium text-foreground/75 sm:text-sm">
                      {patientProfile?.phone}
                      {patientAge !== null ? ` · ${patientAge} yrs` : ""}
                      {activeAppointment
                        ? ` · ${activeAppointment.clinicName} · ${formatDateOnly(activeAppointment.scheduledAt)} at ${formatTime12h(activeAppointment.scheduledAt)}`
                        : " · Direct Consultation"}
                    </p>
                  </div>

                  {completedVisits.length > 0 && (
                    <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
                      <SelectField
                        aria-label="Previous prescriptions"
                        value={selectedOldRxIndex}
                        onChange={(e) => setSelectedOldRxIndex(e.target.value)}
                        className="h-10 min-w-[180px] flex-1 rounded-xl border border-input bg-card px-3 text-xs font-medium sm:flex-none"
                      >
                        {completedVisits.map((v, idx) => (
                          <option key={v.id} value={String(idx)}>
                            {formatDateOnly(v.visitAt)} — {v.diagnosis || "Consultation"}
                          </option>
                        ))}
                      </SelectField>
                      <Btn
                        type="button"
                        variant="secondary"
                        onClick={() => {
                          const rx = completedVisits[Number(selectedOldRxIndex)];
                          if (rx) setModalRx(rx);
                        }}
                        className="h-10 px-3.5 text-xs font-semibold"
                      >
                        View Prescription
                      </Btn>
                    </div>
                  )}
                </div>

                <div>
                  <p className="mb-1.5 text-xs font-bold uppercase tracking-wider text-foreground/75">
                    Reason / Patient Complaint
                  </p>
                  <div className="min-h-[76px] rounded-xl border border-border bg-muted/40 p-4 text-sm leading-relaxed text-foreground">
                    {contextRemote.data?.patientNotes ||
                      activeAppointment?.reason ||
                      "General clinical consultation & prescription review"}
                  </div>
                </div>
              </div>

              {/* Write Prescription Form */}
              <div className="surface p-5 sm:p-6">
                <h3 className="mb-4 text-base font-bold text-foreground">Write Prescription</h3>
                <form onSubmit={handleSubmitPrescription} className="space-y-4">
                  <div>
                    <label className="mb-1.5 block text-sm font-medium">Diagnosis *</label>
                    <input
                      type="text"
                      required
                      value={diagnosis}
                      onChange={(e) => setDiagnosis(e.target.value)}
                      placeholder="e.g., Acute Viral Upper Respiratory Infection"
                      className="h-11 w-full rounded-lg border border-input bg-card px-3.5 text-sm outline-none transition placeholder:text-muted-foreground/70 focus:border-primary focus:ring-4 focus:ring-primary/10"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-sm font-medium">
                      Medicines &amp; Dosage Instructions *
                    </label>
                    <textarea
                      rows={4}
                      required
                      value={rxNotes}
                      onChange={(e) => setRxNotes(e.target.value)}
                      placeholder="1. Tab. Paracetamol 500mg — 1 tab every 8 hours after meals..."
                      className="w-full rounded-lg border border-input bg-card p-3.5 text-sm outline-none transition placeholder:text-muted-foreground/70 focus:border-primary focus:ring-4 focus:ring-primary/10"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-sm font-medium">
                      Follow-Up Message{" "}
                      <span className="font-normal text-muted-foreground">(Optional)</span>
                    </label>
                    <input
                      type="text"
                      value={followUp}
                      onChange={(e) => setFollowUp(e.target.value)}
                      placeholder="e.g., Follow up in 7 days if symptoms persist"
                      className="h-11 w-full rounded-lg border border-input bg-card px-3.5 text-sm outline-none transition placeholder:text-muted-foreground/70 focus:border-primary focus:ring-4 focus:ring-primary/10"
                    />
                  </div>
                  <div className="flex justify-end pt-1">
                    <Btn type="submit" disabled={submittingRx} className="w-full sm:w-auto">
                      {submittingRx
                        ? "Submitting…"
                        : "Submit Prescription & Complete Visit"}
                    </Btn>
                  </div>
                </form>
              </div>

              {/* Medical Reports Section */}
              <div className="surface space-y-4 p-5 sm:p-6">
                <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                  <div>
                    <h3 className="text-base font-bold text-foreground">Medical Reports</h3>
                    <p className="text-xs font-medium text-foreground/75 sm:text-sm">
                      Patient-uploaded reports and doctor clinical attachments
                    </p>
                  </div>
                </div>

                <form
                  onSubmit={handleAttachReport}
                  className="flex flex-col gap-2.5 rounded-xl border border-border bg-muted/30 p-3.5 sm:flex-row sm:items-center"
                >
                  <input
                    type="text"
                    required
                    value={reportTitle}
                    onChange={(e) => setReportTitle(e.target.value)}
                    placeholder="Report title (e.g., Chest X-Ray)"
                    className="h-10 flex-1 rounded-lg border border-input bg-card px-3 text-xs text-foreground focus:border-primary focus:outline-none sm:text-sm"
                  />
                  <input
                    type="file"
                    accept=".pdf,image/jpeg,image/png"
                    onChange={(e) => setReportFile(e.target.files?.[0] ?? null)}
                    className="text-xs text-foreground sm:max-w-[200px]"
                  />
                  <Btn type="submit" disabled={uploadingReport} className="h-10 shrink-0 text-xs">
                    {uploadingReport ? "Uploading…" : "+ Attach Report"}
                  </Btn>
                </form>

                <div className="space-y-2.5">
                  {attachments.map((att) => (
                    <div
                      key={att.id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/40 p-3"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-foreground sm:text-sm">
                          {att.title || att.filename}
                        </p>
                        <p className="mt-0.5 text-xs font-medium text-foreground/70">
                          {formatDateOnly(att.createdAt)} &bull; Uploaded by Patient &bull;{" "}
                          {att.filename}
                        </p>
                      </div>
                      {att.status === "ready" ? (
                        <button
                          type="button"
                          onClick={() => void handleDownloadAttachment(att.id)}
                          className="shrink-0 rounded-lg bg-primary-soft px-2.5 py-1 text-xs font-semibold text-primary hover:bg-primary/15"
                        >
                          Download
                        </button>
                      ) : (
                        <span className="shrink-0 rounded-lg bg-muted px-2.5 py-1 text-xs font-semibold text-muted-foreground">
                          {att.status}
                        </span>
                      )}
                    </div>
                  ))}

                  {documents.map((doc) => (
                    <div
                      key={doc.id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/40 p-3"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-foreground sm:text-sm">
                          {doc.title}
                        </p>
                        <p className="mt-0.5 text-xs font-medium text-foreground/70">
                          {formatDateOnly(doc.created_at)} &bull; {doc.clinic_name} &bull;{" "}
                          {doc.original_filename}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDownloadDocument(doc.id)}
                        className="shrink-0 rounded-lg bg-primary-soft px-2.5 py-1 text-xs font-semibold text-primary hover:bg-primary/15"
                      >
                        Download
                      </button>
                    </div>
                  ))}

                  {attachments.length === 0 && documents.length === 0 && (
                    <p className="text-xs font-medium text-muted-foreground">
                      No medical reports uploaded yet.
                    </p>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Old Prescription Viewer Dialog */}
      <Dialog
        open={modalRx !== null}
        onOpenChange={(open) => {
          if (!open) setModalRx(null);
        }}
      >
        <DialogContent className="max-h-[90dvh] rounded-2xl">
          {modalRx && (
            <>
              <div className="border-b border-border pb-3 pr-8">
                <DialogTitle className="text-lg font-bold sm:text-xl">Prescription</DialogTitle>
                <DialogDescription className="mt-0.5 text-xs font-medium text-foreground/75 sm:text-sm">
                  {modalRx.patientName} &bull; {modalRx.clinicName} &bull;{" "}
                  {formatDateOnly(modalRx.visitAt)}
                </DialogDescription>
              </div>

              <div className="space-y-4 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/40 p-3.5">
                  <div>
                    <p className="text-xs font-bold uppercase text-foreground/70">Patient</p>
                    <p className="font-semibold text-foreground">{modalRx.patientName}</p>
                  </div>
                  <div className="text-right">
                    <p className="text-xs font-bold uppercase text-foreground/70">Date</p>
                    <p className="font-semibold text-foreground">
                      {formatDateOnly(modalRx.visitAt)}
                    </p>
                  </div>
                </div>

                <div className="space-y-3 rounded-xl border border-border bg-muted/40 p-4">
                  <div>
                    <p className="text-xs font-bold uppercase text-foreground/70">Diagnosis</p>
                    <p className="mt-0.5 font-semibold text-foreground">
                      {modalRx.diagnosis || modalRx.patientSummary || "Clinical consultation"}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs font-bold uppercase text-foreground/70">
                      Medicines &amp; Instructions
                    </p>
                    <p className="mt-0.5 whitespace-pre-line text-foreground">
                      {formatVisitRxText(modalRx) || "No medicines recorded."}
                    </p>
                  </div>
                  {modalRx.followUpInstructions && (
                    <div className="border-t border-border pt-2.5">
                      <p className="text-xs font-bold uppercase text-foreground/70">Follow-Up</p>
                      <p className="mt-0.5 text-foreground">{modalRx.followUpInstructions}</p>
                    </div>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 print:hidden">
                <a
                  download
                  href={`/api/admin/visits/${encodeURIComponent(modalRx.id)}/prescription-pdf`}
                  className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-border bg-card px-4 text-sm font-medium text-foreground hover:bg-muted"
                >
                  <Download className="size-4" aria-hidden="true" />
                  <span>Download</span>
                </a>
                <Btn type="button" onClick={() => window.print()}>
                  <Printer className="size-4" aria-hidden="true" />
                  <span>Print</span>
                </Btn>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
