import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Download, FileText, Printer, Search } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { usePanel } from "../panel-context";
import { Modal, PrimaryButton, SecondaryButton, inputClass, labelClass } from "../panel-ui";
import { formatDisplayDate, formatTime12Hour, getExpandedSearchTerms, matchesTerms } from "../helpers";
import type { PanelPatientDetail, PanelPatientRow, PanelPrescription } from "../types";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildPrintableHtml(subtitle: string, bodyHtml: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(subtitle)}</title>
<style>body{font-family:Inter,Arial,sans-serif;color:#0f172a;padding:32px;line-height:1.5}
h1{font-size:20px;margin:0 0 4px}h2{font-size:14px;color:#475569;margin:0 0 20px;font-weight:400}
.head{border-bottom:2px solid #0d9488;padding-bottom:12px;margin-bottom:20px}
.label{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#64748b;font-weight:700;margin-top:16px}
.value{font-size:14px;white-space:pre-wrap;margin-top:4px}
</style></head><body><div class="head"><h1>MedFlow — Prescription</h1><h2>${escapeHtml(subtitle)}</h2></div>${bodyHtml}</body></html>`;
}

export function PatientsView() {
  const {
    patients,
    clinics,
    selectedPatientId,
    setTab,
    reloadOverview,
    reloadPatients,
    reportError,
  } = usePanel();
  const [search, setSearch] = useState("");
  const [activeId, setActiveId] = useState<string | null>(selectedPatientId);
  const [detail, setDetail] = useState<PanelPatientDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [diagnosis, setDiagnosis] = useState("");
  const [notes, setNotes] = useState("");
  const [followUp, setFollowUp] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [reportTitle, setReportTitle] = useState("");
  const [attaching, setAttaching] = useState(false);
  const [rxIndex, setRxIndex] = useState("0");
  const [rxModal, setRxModal] = useState<PanelPrescription | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const terms = useMemo(() => getExpandedSearchTerms(search), [search]);
  const visiblePatients = useMemo(() => {
    if (!terms.length) return patients;
    return patients.filter((patient) =>
      matchesTerms(
        [
          patient.name,
          patient.genderAge,
          patient.address,
          patient.clinicName,
          ...patient.diagnoses,
          ...patient.reasons,
          ...patient.reportTitles,
          ...patient.conditionNames,
        ],
        terms,
      ),
    );
  }, [patients, terms]);

  useEffect(() => {
    if (selectedPatientId) setActiveId(selectedPatientId);
  }, [selectedPatientId]);

  useEffect(() => {
    if (!activeId && patients.length) setActiveId(patients[0]?.id ?? null);
  }, [activeId, patients]);

  const loadDetail = useCallback(
    async (id: string) => {
      setDetailLoading(true);
      try {
        setDetail(await api<PanelPatientDetail>(`/panel/patients/${id}`));
      } catch (error) {
        reportError(error, "Unable to load this patient record.");
      } finally {
        setDetailLoading(false);
      }
    },
    [reportError],
  );

  useEffect(() => {
    if (activeId) void loadDetail(activeId);
    else setDetail(null);
  }, [activeId, loadDetail]);

  useEffect(() => {
    setRxIndex("0");
    setDiagnosis("");
    setNotes("");
    setFollowUp("");
    setReportTitle("");
  }, [activeId]);

  async function submitPrescription() {
    if (!detail) return;
    if (!diagnosis.trim() || !notes.trim()) {
      toast.error("Diagnosis and medicine instructions are required.");
      return;
    }
    const clinicId = detail.appointment?.clinicId ?? clinics[0]?.id;
    if (!clinicId) {
      toast.error("Create a clinic before writing prescriptions.");
      return;
    }
    setSubmitting(true);
    try {
      await api(`/panel/patients/${detail.patient.id}/prescriptions`, {
        method: "POST",
        body: {
          clinicId,
          ...(detail.appointment?.id ? { appointmentId: detail.appointment.id } : {}),
          diagnosis: diagnosis.trim(),
          notes: notes.trim(),
          followUp: followUp.trim(),
        },
      });
      toast.success("Prescription submitted and sent to patient record");
      setDiagnosis("");
      setNotes("");
      setFollowUp("");
      await Promise.all([
        loadDetail(detail.patient.id),
        reloadOverview(),
        reloadPatients(),
      ]);
    } catch (error) {
      reportError(error, "Unable to submit this prescription.");
    } finally {
      setSubmitting(false);
    }
  }

  async function attachReport() {
    if (!detail) return;
    if (!reportTitle.trim()) {
      toast.error("Enter a report title.");
      return;
    }
    setAttaching(true);
    try {
      await api(`/panel/patients/${detail.patient.id}/reports`, {
        method: "POST",
        body: { title: reportTitle.trim() },
      });
      toast.success("Medical report attached to patient record");
      setReportTitle("");
      await loadDetail(detail.patient.id);
    } catch (error) {
      reportError(error, "Unable to attach this report.");
    } finally {
      setAttaching(false);
    }
  }

  function rxBodyHtml(rx: PanelPrescription, patientName: string): string {
    const lines: string[] = [
      `<div class="label">Patient</div><div class="value">${escapeHtml(patientName)}</div>`,
      `<div class="label">Date & Clinic</div><div class="value">${escapeHtml(formatDisplayDate(rx.date))} • ${escapeHtml(rx.clinicName)}</div>`,
    ];
    if (rx.diagnosis)
      lines.push(`<div class="label">Diagnosis</div><div class="value">${escapeHtml(rx.diagnosis)}</div>`);
    if (rx.notes)
      lines.push(
        `<div class="label">Medicines & Dosage Instructions</div><div class="value">${escapeHtml(rx.notes)}</div>`,
      );
    if (rx.followUp)
      lines.push(`<div class="label">Follow-Up</div><div class="value">${escapeHtml(rx.followUp)}</div>`);
    return lines.join("");
  }

  function downloadRx() {
    if (!rxModal || !detail) return;
    const subtitle = `${detail.patient.name} — ${formatDisplayDate(rxModal.date)}`;
    const html = buildPrintableHtml(subtitle, rxBodyHtml(rxModal, detail.patient.name));
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${detail.patient.name.replace(/[^a-z0-9-_]+/gi, "_") || "prescription"}.html`;
    link.click();
    URL.revokeObjectURL(url);
  }

  function printRx() {
    if (!rxModal || !detail) return;
    const subtitle = `${detail.patient.name} — ${formatDisplayDate(rxModal.date)}`;
    const html = buildPrintableHtml(subtitle, rxBodyHtml(rxModal, detail.patient.name));
    const win = window.open("", "_blank", "width=720,height=640");
    if (!win) {
      toast.error("Allow pop-ups to print the prescription.");
      return;
    }
    win.document.write(html);
    win.document.close();
    win.focus();
    win.print();
  }

  const selectedRx =
    detail && detail.prescriptions.length
      ? detail.prescriptions[Number(rxIndex)] ?? detail.prescriptions[0] ?? null
      : null;

  return (
    <div className="fade-in space-y-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Patient Consultation
          </h2>
          <p className="mt-0.5 text-sm text-slate-500">
            Select a patient on the left or examine directly, write prescriptions with follow-up notes,
            and attach reports.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setTab("home")}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to Appointments</span>
        </button>
      </div>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        <aside className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-2xs lg:col-span-4">
          <div className="space-y-2.5 border-b border-slate-100 bg-slate-50/60 px-4 py-3.5">
            <div>
              <h3 className="font-display text-sm font-bold text-slate-900">Patients</h3>
              <p className="mt-0.5 text-[11px] text-slate-500">
                Search by disease, symptom, or patient name
              </p>
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                ref={searchRef}
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search disease or keyword (e.g., fever)..."
                className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-8 pr-3 text-xs text-slate-800 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none"
              />
            </div>
          </div>
          <div className="max-h-[70vh] divide-y divide-slate-100 overflow-y-auto">
            {visiblePatients.length === 0 ? (
              <div className="px-4 py-8 text-center">
                <p className="text-xs font-semibold text-slate-600">
                  No matching patient records found
                </p>
                <p className="mt-1 text-[11px] text-slate-400">
                  Try another disease or keyword such as &quot;fever&quot;, &quot;cough&quot;, or
                  &quot;thyroid&quot;.
                </p>
              </div>
            ) : (
              visiblePatients.map((patient: PanelPatientRow) => {
                const isSelected = patient.id === activeId;
                const badgeClass =
                  patient.status === "Active"
                    ? "bg-emerald-50 text-emerald-700"
                    : "bg-blue-50 text-blue-700";
                return (
                  <button
                    key={patient.id}
                    type="button"
                    onClick={() => setActiveId(patient.id)}
                    className={`flex w-full items-start justify-between gap-3 border-l-4 px-4 py-3.5 text-left transition ${
                      isSelected
                        ? "border-brand-600 bg-brand-50/90"
                        : "border-transparent bg-white hover:bg-slate-50"
                    }`}
                  >
                    <div className="min-w-0">
                      <p
                        className={`truncate text-sm font-semibold ${isSelected ? "text-brand-900" : "text-slate-900"}`}
                      >
                        {patient.name}
                      </p>
                      <p className="mt-0.5 truncate text-xs text-slate-500">
                        {patient.phone || patient.genderAge || "No contact on file"}
                      </p>
                      <p className="mt-0.5 truncate text-[11px] text-slate-400">
                        {patient.clinicName || "General Record"} • {patient.rxCount} Rx
                      </p>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${badgeClass}`}
                    >
                      {patient.status}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        <div className="space-y-5 lg:col-span-8">
          {detailLoading && !detail ? (
            <p className="rounded-2xl border border-slate-200/80 bg-white p-6 text-sm text-slate-500 shadow-2xs">
              Loading patient record…
            </p>
          ) : !detail ? (
            <p className="rounded-2xl border border-slate-200/80 bg-white p-6 text-sm text-slate-500 shadow-2xs">
              Select a patient to begin a consultation.
            </p>
          ) : (
            <>
              <div className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
                  <div>
                    <h3 className="font-display text-lg font-bold text-slate-900">
                      {detail.patient.name}
                    </h3>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {detail.patient.phone}
                      {detail.patient.genderAge ? ` • ${detail.patient.genderAge}` : ""}
                      {detail.appointment
                        ? ` • ${detail.appointment.clinicName} • ${formatDisplayDate(detail.appointment.date)} at ${formatTime12Hour(detail.appointment.time)}`
                        : " • Direct Consultation"}
                    </p>
                  </div>
                  {detail.prescriptions.length > 0 ? (
                    <div className="flex items-center gap-2">
                      <select
                        value={rxIndex}
                        onChange={(event) => setRxIndex(event.target.value)}
                        className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 focus:border-brand-500 focus:outline-none"
                      >
                        {detail.prescriptions.map((rx, idx) => (
                          <option key={rx.id ?? idx} value={String(idx)}>
                            {formatDisplayDate(rx.date)} — {rx.diagnosis || "Prescription"}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => selectedRx && setRxModal(selectedRx)}
                        className="whitespace-nowrap rounded-xl bg-brand-50 px-3.5 py-2 text-xs font-semibold text-brand-700 transition hover:bg-brand-100"
                      >
                        View Prescription
                      </button>
                    </div>
                  ) : null}
                </div>

                <div>
                  <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Reason / Patient Complaint
                  </p>
                  <div className="min-h-[76px] rounded-xl border border-slate-200/70 bg-slate-50 p-4 text-sm leading-relaxed text-slate-800">
                    {detail.appointment?.reason || "General clinical consultation & prescription review"}
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs">
                <h4 className="font-display mb-4 text-base font-bold text-slate-900">
                  Write Prescription
                </h4>
                <div className="space-y-4">
                  <div>
                    <label className={labelClass}>Diagnosis</label>
                    <input
                      type="text"
                      value={diagnosis}
                      onChange={(event) => setDiagnosis(event.target.value)}
                      placeholder="e.g., Acute Viral Upper Respiratory Infection"
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className={labelClass}>Medicines &amp; Dosage Instructions</label>
                    <textarea
                      rows={4}
                      value={notes}
                      onChange={(event) => setNotes(event.target.value)}
                      placeholder="1. Tab. Paracetamol 500mg — 1 tab every 8 hours after meals..."
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className={labelClass}>Follow-Up Message</label>
                    <input
                      type="text"
                      value={followUp}
                      onChange={(event) => setFollowUp(event.target.value)}
                      placeholder="e.g., Follow up in 7 days if symptoms persist"
                      className={inputClass}
                    />
                  </div>
                  <div className="flex justify-end pt-1">
                    <PrimaryButton onClick={submitPrescription} disabled={submitting}>
                      {submitting ? "Submitting…" : "Submit Prescription & Complete Visit"}
                    </PrimaryButton>
                  </div>
                </div>
              </div>

              <div className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h4 className="font-display text-base font-bold text-slate-900">
                      Medical Reports
                    </h4>
                    <p className="text-xs text-slate-500">
                      Patient-uploaded reports and doctor clinical attachments
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={reportTitle}
                      onChange={(event) => setReportTitle(event.target.value)}
                      placeholder="Report title (e.g., Chest X-Ray)"
                      className="rounded-xl border border-slate-200 px-3 py-2 text-xs focus:border-brand-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={attachReport}
                      disabled={attaching}
                      className="whitespace-nowrap rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:opacity-60"
                    >
                      {attaching ? "Attaching…" : "+ Attach Report"}
                    </button>
                  </div>
                </div>
                <div className="space-y-2.5">
                  {detail.reports.length === 0 ? (
                    <p className="text-xs text-slate-400">No medical reports uploaded yet.</p>
                  ) : (
                    detail.reports.map((report) => (
                      <div
                        key={report.id}
                        className="flex items-center justify-between gap-3 rounded-xl border border-slate-200/70 bg-slate-50 p-3"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <FileText className="h-4 w-4 shrink-0 text-slate-400" />
                          <div className="min-w-0">
                            <p className="truncate text-xs font-semibold text-slate-900">
                              {report.title}
                            </p>
                            <p className="mt-0.5 text-[11px] text-slate-500">
                              {formatDisplayDate(report.date)} • Uploaded by {report.uploadedBy} •{" "}
                              {report.fileType}
                            </p>
                          </div>
                        </div>
                        <span className="shrink-0 rounded-lg bg-brand-50 px-2.5 py-1 text-[11px] font-semibold text-brand-700">
                          Attached
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      <Modal
        open={Boolean(rxModal)}
        onClose={() => setRxModal(null)}
        size="lg"
        title="Prescription"
        subtitle={
          rxModal
            ? `${detail?.patient.name ?? ""} • ${formatDisplayDate(rxModal.date)}`
            : undefined
        }
        footer={
          <>
            <SecondaryButton
              onClick={downloadRx}
              className="inline-flex items-center gap-1.5 border border-slate-200 bg-white"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Download</span>
            </SecondaryButton>
            <PrimaryButton onClick={printRx} className="inline-flex items-center gap-1.5">
              <Printer className="h-3.5 w-3.5" />
              <span>Print</span>
            </PrimaryButton>
          </>
        }
      >
        {rxModal ? (
          <div className="max-h-[70vh] space-y-4 overflow-y-auto p-6 text-sm">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Patient
              </p>
              <p className="mt-1 text-slate-800">{detail?.patient.name}</p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Date &amp; Clinic
              </p>
              <p className="mt-1 text-slate-800">
                {formatDisplayDate(rxModal.date)} • {rxModal.clinicName}
              </p>
            </div>
            {rxModal.diagnosis ? (
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Diagnosis
                </p>
                <p className="mt-1 text-slate-800">{rxModal.diagnosis}</p>
              </div>
            ) : null}
            {rxModal.notes ? (
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Medicines &amp; Dosage Instructions
                </p>
                <p className="mt-1 whitespace-pre-wrap text-slate-800">{rxModal.notes}</p>
              </div>
            ) : null}
            {rxModal.followUp ? (
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Follow-Up
                </p>
                <p className="mt-1 text-slate-800">{rxModal.followUp}</p>
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
