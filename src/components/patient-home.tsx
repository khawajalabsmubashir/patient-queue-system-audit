import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Calendar, Check, ChevronRight, Download, Eye, Plus, Printer } from "lucide-react";
import { api } from "@/api/client";
import {
  AttachmentFields,
  uploadAppointmentFiles,
  type SelectedAttachment,
} from "@/components/appointment-files";
import { AppointmentSlotPicker } from "@/components/appointment-slot-picker";
import { AppointmentStatusBadge } from "@/components/appointment-tokens";
import { ClinicalLoading, useClinicalData } from "@/components/clinical";
import { SelectField } from "@/components/form-controls";
import { Btn, Field } from "@/components/qc";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  formatDateOnly,
  formatDateTime,
  formatTime12h,
  formatWeekdayName,
  isUpcomingActiveAppointment,
  sortPatientAppointments,
} from "@/domain/date-format";
import {
  MAX_FULL_NAME_LENGTH,
  MIN_FULL_NAME_LENGTH,
  validatePersonName,
} from "@/domain/input-validation";
import { ageOnDate, validBirthDate } from "@/domain/patient-demographics";
import { usePatientToday } from "@/hooks/use-patient-today";
import { useAuth } from "@/providers/auth-provider";
import { useClinicContext } from "@/providers/clinic-provider";
import { friendlyError } from "@/services/errors";
import type { PatientProfile, PatientVisit } from "@/types/clinical";
import type { AppointmentContext } from "@/types/clinical-workflow";
import type { Appointment } from "@/types/local";

interface DashboardFollowUp {
  id: string;
  clinic_id?: string;
  follow_up_date: string;
  clinic_name: string;
  instructions: string;
  status: string;
}

type PortalAppointmentItem =
  | { kind: "appointment"; id: string; scheduledAt: string; status: string; appointment: Appointment }
  | { kind: "visit"; id: string; scheduledAt: string; status: "completed"; visit: PatientVisit };

function formatGenderLabel(g?: string) {
  const normalized = (g ?? "").trim().toLowerCase();
  if (normalized === "male") return "Male";
  if (normalized === "female") return "Female";
  if (normalized === "other") return "Other";
  return "";
}

function formatPrescriptionLines(visit: PatientVisit): string[] {
  const items = (visit.prescription?.items ?? []).map((m) => {
    const namePart = [m.dosageForm, m.medicine, m.strength].filter(Boolean).join(" ");
    const dosePart = [m.dose, m.frequency, m.duration].filter(Boolean).join(" ");
    const notePart = m.instructions?.trim() || "";
    const details = [dosePart, notePart].filter(Boolean).join(" · ");
    return details ? `${namePart} — ${details}` : namePart;
  });
  const general = visit.prescription?.instructions?.trim();
  if (general) items.push(general);
  return items;
}

export function PatientDashboardView() {
  const clinicSelectId = useId();
  const today = usePatientToday();
  const { profile } = useAuth();
  const { clinics, selected } = useClinicContext();

  const patient = useClinicalData<PatientProfile>("/patient/profile");
  const appts = useClinicalData<Appointment[]>("/patient/appointments");
  const visitsRemote = useClinicalData<PatientVisit[]>("/patient/visits");
  const summary = useClinicalData<{ followups: DashboardFollowUp[] }>("/patient/summary");

  const activeClinics = clinics.filter((c) => c.active !== false);
  const fullNameGreeting = profile?.fullName?.trim() || patient.data?.fullName?.trim() || "Patient";

  const [booking, setBooking] = useState(
    () =>
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).get("book") === "1",
  );
  const [clinicId, setClinicId] = useState(selected === "all" ? "" : selected);
  const [fullName, setFullName] = useState("");
  const [dob, setDob] = useState("");
  const [ageValue, setAgeValue] = useState("");
  const [notes, setNotes] = useState("");
  const [files, setFiles] = useState<SelectedAttachment[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [statusMessage, setStatusMessage] = useState("");
  const [pendingUploadAppointmentId, setPendingUploadAppointmentId] = useState<string | null>(null);
  const [pendingTokenCode, setPendingTokenCode] = useState("");

  const [filterMode, setFilterMode] = useState<"all" | "scheduled" | "completed">("all");
  const [showAll, setShowAll] = useState(false);

  // Appointment Details Modal state
  const [detailAppointment, setDetailAppointment] = useState<Appointment | null>(null);
  const [detailContext, setDetailContext] = useState<AppointmentContext | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [detailAttempt, setDetailAttempt] = useState(0);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [downloadError, setDownloadError] = useState("");

  // Standalone Visit Modal & Browser Prescription Modal state
  const [detailVisit, setDetailVisit] = useState<PatientVisit | null>(null);
  const [prescriptionVisit, setPrescriptionVisit] = useState<PatientVisit | null>(null);
  const [prescriptionLoading, setPrescriptionLoading] = useState(false);
  const [printRootEl, setPrintRootEl] = useState<HTMLElement | null>(null);

  const effectiveClinicId =
    clinicId && activeClinics.some((c) => c.id === clinicId)
      ? clinicId
      : selected !== "all" && activeClinics.some((c) => c.id === selected)
        ? selected
        : (activeClinics[0]?.id ?? "");

  const progress = (key: string, state: string, fileErr = "") =>
    setFiles((previous) =>
      previous.map((f) => (f.key === key ? { ...f, state, error: fileErr } : f)),
    );

  // Refresh appointment list on visibility/update events
  useEffect(() => {
    const reload = () => {
      if (document.visibilityState === "visible") {
        appts.reload();
        visitsRemote.reload();
      }
    };
    const timer = setInterval(reload, 60000);
    window.addEventListener("queuecare:updated", reload);
    return () => {
      clearInterval(timer);
      window.removeEventListener("queuecare:updated", reload);
    };
  }, [appts.reload, visitsRemote.reload]);

  // Auto-scroll to #your-appointments when requested via URL hash
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.location.hash === "#your-appointments") {
      requestAnimationFrame(() => {
        document
          .getElementById("your-appointments")
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
  }, []);

  // Hydrate patient fields whenever booking modal opens or patient profile finishes loading
  useEffect(() => {
    if (!booking || !patient.data) return;
    setFullName((prev) => prev || patient.data!.fullName || "");
    const initialDob = patient.data.dateOfBirth ?? "";
    setDob((prev) => {
      if (prev) return prev;
      const calc = ageOnDate(initialDob, today);
      if (calc !== null) setAgeValue((a) => a || String(calc));
      return initialDob;
    });
  }, [booking, patient.data, today]);

  // Load full context when Appointment Details Modal opens
  useEffect(() => {
    if (!detailAppointment) {
      setDetailContext(null);
      setDetailError("");
      setDetailLoading(false);
      setConfirmCancel(false);
      setDownloadError("");
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    setDetailError("");
    void api<AppointmentContext>(
      `/appointments/${encodeURIComponent(detailAppointment.id)}/context`,
    )
      .then((ctx) => {
        if (!cancelled) setDetailContext(ctx);
      })
      .catch((e) => {
        if (!cancelled) setDetailError(friendlyError(e));
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [detailAppointment, detailAttempt]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    let el = document.getElementById("prescription-print-root");
    let created = false;
    if (!el) {
      el = document.createElement("div");
      el.id = "prescription-print-root";
      document.body.appendChild(el);
      created = true;
    }
    setPrintRootEl(el);
    return () => {
      document.body.classList.remove("printing-prescription");
      if (created && el?.parentNode) {
        el.parentNode.removeChild(el);
      }
    };
  }, []);

  const openBookingModal = () => {
    const p = patient.data;
    const initialDob = p?.dateOfBirth ?? "";
    const calcAge = ageOnDate(initialDob, today);
    setFullName(p?.fullName ?? profile?.fullName ?? "");
    setDob(initialDob);
    setAgeValue(calcAge !== null ? String(calcAge) : "");
    setClinicId(effectiveClinicId);
    setNotes("");
    setFiles([]);
    setError("");
    setConfirmDiscard(false);
    setPendingUploadAppointmentId(null);
    setPendingTokenCode("");
    setStatusMessage("");
    setBooking(true);
  };

  const openBookingRef = useRef(openBookingModal);
  openBookingRef.current = openBookingModal;

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOpenBooking = () => openBookingRef.current();
    window.addEventListener("queuecare:open-booking", onOpenBooking);
    return () => window.removeEventListener("queuecare:open-booking", onOpenBooking);
  }, []);

  const resetAndCloseBooking = () => {
    setConfirmDiscard(false);
    setPendingUploadAppointmentId(null);
    setPendingTokenCode("");
    setNotes("");
    setFiles([]);
    setError("");
    setFullName("");
    setDob("");
    setAgeValue("");
    setBooking(false);
  };

  const openPrescriptionByVisitId = async (visitId: string) => {
    setDownloadError("");
    const cachedVisit = (visitsRemote.data ?? []).find((v) => v.id === visitId);
    if (cachedVisit) {
      setDetailAppointment(null);
      setDetailVisit(null);
      setPrescriptionVisit(cachedVisit);
      return;
    }
    setPrescriptionLoading(true);
    try {
      const visit = await api<PatientVisit>(`/patient/visits/${encodeURIComponent(visitId)}`);
      if (visit && visit.id) {
        setDetailAppointment(null);
        setDetailVisit(null);
        setPrescriptionVisit(visit);
        return;
      }
      throw Error("Prescription details are not available yet.");
    } catch (err) {
      setDownloadError(friendlyError(err));
    } finally {
      setPrescriptionLoading(false);
    }
  };

  const handlePrintPrescription = () => {
    if (typeof document === "undefined" || typeof window === "undefined") return;
    document.body.classList.add("printing-prescription");
    const cleanup = () => {
      document.body.classList.remove("printing-prescription");
      window.removeEventListener("afterprint", cleanup);
    };
    window.addEventListener("afterprint", cleanup);
    window.print();
    window.setTimeout(cleanup, 1000);
  };

  const hasUnsavedBooking = Boolean(
    notes.trim() ||
      files.length > 0 ||
      (patient.data &&
        ((fullName.trim() && fullName.trim() !== patient.data.fullName.trim()) ||
          (dob && dob !== (patient.data.dateOfBirth ?? "")))),
  );

  const sortedAppointments = sortPatientAppointments(appts.data ?? [], today);
  const nextAppointment = sortedAppointments.find((a) =>
    isUpcomingActiveAppointment(a, today),
  );

  // Merge standalone walk-in visits that do not overlap a completed appointment on the same clinic+day
  const appointmentItems: PortalAppointmentItem[] = sortedAppointments.map((a) => ({
    kind: "appointment",
    id: a.id,
    scheduledAt: a.scheduledAt,
    status: a.status,
    appointment: a,
  }));
  const standaloneVisits: PortalAppointmentItem[] = (visitsRemote.data ?? [])
    .filter((v) => {
      const visitDay = v.visitAt.slice(0, 10);
      return !sortedAppointments.some(
        (a) =>
          a.status === "completed" &&
          a.clinicId === v.clinicId &&
          a.scheduledAt.slice(0, 10) === visitDay,
      );
    })
    .map((v) => ({
      kind: "visit",
      id: "visit-" + v.id,
      scheduledAt: v.visitAt,
      status: "completed",
      visit: v,
    }));

  const allItems: PortalAppointmentItem[] = [...appointmentItems, ...standaloneVisits];

  const filteredItems = allItems.filter((item) => {
    if (filterMode === "scheduled") {
      return (
        item.kind === "appointment" &&
        isUpcomingActiveAppointment(item.appointment, today)
      );
    }
    if (filterMode === "completed") {
      return item.status === "completed";
    }
    return true;
  });

  const displayedItems = showAll ? filteredItems : filteredItems.slice(0, 2);

  // Latest follow-up guidance across clinics
  const followups = [...(summary.data?.followups ?? [])].sort((a, b) =>
    String(a.follow_up_date).localeCompare(String(b.follow_up_date)),
  );
  const latestFollowup = followups[0];
  const followupStatusLabel = latestFollowup
    ? latestFollowup.status === "pending"
      ? "Pending"
      : latestFollowup.status.replaceAll("_", " ").replace(/^\w/, (ch: string) => ch.toUpperCase())
    : "";

  const detailStatus = detailContext?.status ?? detailAppointment?.status ?? "scheduled";
  const detailClinicName = detailContext?.clinicName ?? detailAppointment?.clinicName ?? "";
  const detailClinicId = detailContext?.clinicId ?? detailAppointment?.clinicId ?? "";
  const detailDepartment =
    detailContext?.department ||
    clinics.find((c) => c.id === detailClinicId)?.department ||
    "Outpatient";
  const detailTokenCode =
    detailContext?.token?.tokenCode ?? detailAppointment?.token?.tokenCode ?? "";
  const detailTokenStatus = detailContext?.token?.status ?? detailAppointment?.token?.status ?? "";
  const detailPatientName =
    detailContext?.patientName ||
    detailAppointment?.patientName ||
    patient.data?.fullName ||
    "Patient";
  const detailDob = detailContext?.dateOfBirth ?? patient.data?.dateOfBirth ?? null;
  const detailAge = ageOnDate(detailDob, today);
  const detailScheduledAt = detailContext?.scheduledAt ?? detailAppointment?.scheduledAt ?? "";
  const detailNotes =
    detailContext?.patientNotes || detailContext?.reason || detailAppointment?.reason || "";
  const canCancelDetail =
    Boolean(detailAppointment) &&
    !["cancelled", "completed", "no_show"].includes(detailStatus) &&
    !["serving", "completed"].includes(detailTokenStatus);

  const handleCancelDetailAppointment = async () => {
    if (!detailAppointment) return;
    setCancelBusy(true);
    setDetailError("");
    try {
      await api(`/patient/appointments/${encodeURIComponent(detailAppointment.id)}/cancel`, {
        method: "POST",
        body: {},
      });
      setDetailAppointment(null);
      setConfirmCancel(false);
      setStatusMessage("Appointment cancelled.");
      appts.reload();
      window.dispatchEvent(new Event("queuecare:refresh"));
      window.dispatchEvent(new Event("queuecare:updated"));
    } catch (e) {
      setDetailError(friendlyError(e));
    } finally {
      setCancelBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      {/* 1. Welcome Greeting + Book Appointment */}
      <section className="surface flex flex-col justify-between gap-4 p-5 sm:flex-row sm:items-center sm:p-6">
        <div className="min-w-0">
          <h1 className="break-words [overflow-wrap:anywhere] text-xl font-bold tracking-tight text-foreground sm:text-2xl">
            Welcome, {fullNameGreeting}
          </h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            View your booked appointment, visit status, and past prescriptions.
          </p>
        </div>

        <div className="shrink-0">
          <Btn onClick={openBookingModal} className="w-full font-semibold sm:w-auto">
            <Plus className="size-4" aria-hidden="true" />
            <span>Book Appointment</span>
          </Btn>
        </div>
      </section>

      {statusMessage && (
        <div
          role="status"
          className="rounded-xl border border-primary/25 bg-primary-soft px-4 py-3 text-sm font-medium text-primary"
        >
          {statusMessage}
        </div>
      )}

      {/* 2. Booking Status Card */}
      <section
        aria-label="Booking status"
        className="surface flex min-h-[88px] items-start gap-4 px-5 py-4 sm:items-center sm:px-6 sm:py-5"
      >
        <span className="grid size-10 shrink-0 place-items-center rounded-xl border border-primary/20 bg-primary-soft text-primary">
          {nextAppointment ? (
            <Check className="size-5" aria-hidden="true" />
          ) : (
            <Calendar className="size-5" aria-hidden="true" />
          )}
        </span>
        <div className="min-w-0">
          <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-primary">
            Booking Status
          </p>
          {nextAppointment ? (
            <>
              <p className="mt-0.5 text-sm font-bold text-foreground sm:text-base">
                Your appointment is booked on{" "}
                {formatWeekdayName(nextAppointment.scheduledAt)},{" "}
                {formatDateOnly(nextAppointment.scheduledAt)} at {nextAppointment.clinicName}.
              </p>
              <p className="tabular-nums mt-0.5 text-xs text-muted-foreground sm:text-sm">
                Scheduled time: {formatTime12h(nextAppointment.scheduledAt)}
                {nextAppointment.token ? ` · Token ${nextAppointment.token.tokenCode}` : ""}
              </p>
            </>
          ) : appts.data === null && !appts.error ? (
            <>
              <p className="mt-0.5 text-sm font-semibold text-foreground sm:text-base">
                Checking your booking status…
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground sm:text-sm">
                Loading your upcoming clinic appointments.
              </p>
            </>
          ) : (
            <>
              <p className="mt-0.5 text-sm font-semibold text-foreground sm:text-base">
                No upcoming appointment booked yet.
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground sm:text-sm">
                Click Book Appointment above to schedule your clinic visit.
              </p>
            </>
          )}
        </div>
      </section>

      {/* 3. Merged Your Appointments & Past Visits Card */}
      <section
        id="your-appointments"
        aria-label="Your appointments"
        className="surface scroll-mt-24 overflow-hidden"
      >
        <div className="flex flex-col gap-3 border-b border-border px-5 py-5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-foreground sm:text-xl">Your Appointments</h2>
            <p className="mt-0.5 text-xs text-muted-foreground sm:text-sm">
              Tap any appointment or past visit to view details and prescription.
            </p>
          </div>
          <div className="shrink-0 sm:w-56">
            <SelectField
              aria-label="Filter appointments"
              value={filterMode}
              onChange={(e) => {
                setFilterMode(e.target.value as "all" | "scheduled" | "completed");
                setShowAll(false);
              }}
              className="h-10 w-full rounded-xl border border-border bg-card px-3 text-sm font-medium text-foreground"
            >
              <option value="all">All Appointments ({allItems.length})</option>
              <option value="scheduled">Upcoming Appointments</option>
              <option value="completed">Past Visits &amp; History</option>
            </SelectField>
          </div>
        </div>

        {!appts.data ? (
          <div className="p-6">
            <ClinicalLoading error={appts.error} retry={appts.reload} />
          </div>
        ) : displayedItems.length ? (
          <>
            <div className="divide-y divide-border">
              {displayedItems.map((item) => {
                if (item.kind === "appointment") {
                  const a = item.appointment;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setDetailAppointment(a)}
                      className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left transition-colors hover:bg-muted/40 sm:px-6"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate font-semibold text-foreground">
                            {a.clinicName}
                          </span>
                          <AppointmentStatusBadge status={a.status} />
                        </div>
                        <p className="tabular-nums text-xs text-muted-foreground sm:text-sm">
                          {formatDateOnly(a.scheduledAt)} &bull; {formatTime12h(a.scheduledAt)}
                          {a.token ? ` · Token ${a.token.tokenCode}` : ""}
                        </p>
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-primary sm:text-sm">
                        <span>View details</span>
                        <ChevronRight className="size-4" aria-hidden="true" />
                      </span>
                    </button>
                  );
                }

                const v = item.visit;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setDetailVisit(v)}
                    className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left transition-colors hover:bg-muted/40 sm:px-6"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate font-semibold text-foreground">
                          {v.clinicName}
                        </span>
                        <AppointmentStatusBadge status="completed" />
                      </div>
                      <p className="tabular-nums text-xs text-muted-foreground sm:text-sm">
                        {formatDateOnly(v.visitAt)} &bull; {formatTime12h(v.visitAt)}
                      </p>
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-primary sm:text-sm">
                      <span>View details</span>
                      <ChevronRight className="size-4" aria-hidden="true" />
                    </span>
                  </button>
                );
              })}
            </div>

            {filteredItems.length > 2 && (
              <div className="flex justify-end border-t border-border px-5 py-3.5 sm:px-6">
                <button
                  type="button"
                  onClick={() => setShowAll((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-primary/25 bg-primary-soft px-3.5 py-2 text-xs font-semibold text-primary transition hover:bg-primary/15"
                >
                  {showAll ? "Show fewer" : `View all (${filteredItems.length}) →`}
                </button>
              </div>
            )}
          </>
        ) : (
          <p className="p-6 text-sm text-muted-foreground">
            {filterMode === "all"
              ? "No appointments yet. Click Book Appointment above to schedule your first visit."
              : "No appointments match this filter."}
          </p>
        )}
      </section>

      {/* 4. Follow-up Banner Card */}
      <section
        aria-label="Follow-up message"
        className="flex min-h-[54px] flex-col justify-between gap-2.5 rounded-2xl border border-border bg-card px-5 py-3.5 sm:flex-row sm:items-center sm:px-6"
      >
        <div className="flex min-w-0 items-start gap-3 sm:items-center">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary-soft text-primary">
            <Calendar className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0 text-sm">
            <span className="font-semibold text-foreground">Follow-up: </span>
            {latestFollowup ? (
              <span className="text-muted-foreground">
                <span className="tabular font-medium text-foreground">
                  {formatDateOnly(String(latestFollowup.follow_up_date).slice(0, 10))}
                </span>
                {latestFollowup.clinic_name ? ` · ${latestFollowup.clinic_name}` : ""}
                {latestFollowup.instructions
                  ? ` — ${latestFollowup.instructions}`
                  : " — Follow-up visit recommended."}
              </span>
            ) : !summary.data && !summary.error ? (
              <span className="text-muted-foreground">Checking follow-up guidance…</span>
            ) : (
              <span className="text-muted-foreground">
                No follow-up visit is scheduled yet. Doctor follow-up guidance appears here after a
                completed visit.
              </span>
            )}
          </div>
        </div>
        {latestFollowup && (
          <span className="inline-flex w-fit shrink-0 items-center rounded-full border border-warning/30 bg-warning-soft px-2.5 py-0.5 text-xs font-semibold text-warning">
            {followupStatusLabel}
          </span>
        )}
      </section>

      {/* MODAL 1: APPOINTMENT DETAILS MODAL */}
      <Dialog
        open={detailAppointment !== null}
        onOpenChange={(open) => {
          if (!open && !cancelBusy) setDetailAppointment(null);
        }}
      >
        <DialogContent className="max-h-[90dvh] rounded-2xl">
          <div className="border-b border-border pb-3 pr-8">
            <div className="mb-1.5 flex items-center gap-2">
              <AppointmentStatusBadge status={detailStatus} />
            </div>
            <DialogTitle className="text-lg font-bold sm:text-xl">
              {detailClinicName || "Appointment Details"}
            </DialogTitle>
            <DialogDescription className="mt-0.5 text-xs sm:text-sm">
              {detailTokenCode
                ? `Token ${detailTokenCode} · ${formatDateTime(detailScheduledAt)}`
                : formatDateTime(detailScheduledAt)}
            </DialogDescription>
          </div>

          <div className="space-y-3 rounded-xl border border-border bg-muted/40 p-4 text-sm">
            {detailTokenCode && (
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">Token Number</span>
                <span className="tabular-nums font-bold text-primary">{detailTokenCode}</span>
              </div>
            )}
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Patient Name</span>
              <span className="text-right font-semibold text-foreground">{detailPatientName}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Age / DOB</span>
              <span className="tabular-nums text-right font-semibold text-foreground">
                {detailAge !== null ? `${detailAge} Years` : "—"}
                {detailDob ? ` (${formatDateOnly(detailDob)})` : ""}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Date &amp; Time</span>
              <span className="tabular-nums text-right font-semibold text-foreground">
                {formatDateTime(detailScheduledAt)}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Department</span>
              <span className="text-right font-semibold text-foreground">{detailDepartment}</span>
            </div>
            <div className="flex items-start justify-between gap-2">
              <span className="shrink-0 text-muted-foreground">Attached Document</span>
              <div className="min-w-0 text-right">
                {detailLoading && !detailContext ? (
                  <span className="text-xs text-muted-foreground">Loading…</span>
                ) : detailContext?.attachments?.length ? (
                  <div className="space-y-1">
                    {detailContext.attachments.map((file) =>
                      file.status === "ready" ? (
                        <button
                          key={file.id}
                          type="button"
                          onClick={() => {
                            setDownloadError("");
                            void api<{ url: string }>(
                              `/appointment-attachments/${file.id}/download`,
                            )
                              .then((d) => {
                                const a = document.createElement("a");
                                a.href = d.url;
                                a.target = "_blank";
                                a.rel = "noopener noreferrer";
                                a.click();
                              })
                              .catch((err) => setDownloadError(friendlyError(err)));
                          }}
                          className="block max-w-[200px] truncate text-right font-semibold text-primary hover:underline"
                          title={`Download ${file.filename}`}
                        >
                          {file.filename}
                        </button>
                      ) : (
                        <span
                          key={file.id}
                          className="block max-w-[200px] truncate font-medium text-muted-foreground"
                        >
                          {file.filename} ({file.status})
                        </span>
                      ),
                    )}
                  </div>
                ) : (
                  <span className="font-medium text-muted-foreground">None attached</span>
                )}
              </div>
            </div>
            <div className="border-t border-border pt-2.5">
              <span className="mb-1.5 block text-xs text-muted-foreground">
                Patient Notes / Symptoms
              </span>
              <p className="whitespace-pre-wrap break-words rounded-lg border border-border bg-card p-2.5 text-xs text-foreground sm:text-sm">
                {detailNotes || "No additional notes provided."}
              </p>
            </div>
          </div>

          {downloadError && (
            <p role="alert" className="text-xs text-destructive">
              {downloadError}
            </p>
          )}

          {detailError && (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 text-xs text-destructive"
            >
              <span>{detailError}</span>
              <button
                type="button"
                onClick={() => setDetailAttempt((n) => n + 1)}
                className="font-semibold underline"
              >
                Retry
              </button>
            </div>
          )}

          {detailStatus === "completed" && (
            <div className="space-y-2.5 rounded-xl border border-primary/25 bg-primary-soft p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-primary">
                  Visit Prescription
                </span>
                <span className="text-xs font-semibold text-primary">PDF Ready</span>
              </div>
              <p className="text-xs text-foreground sm:text-sm">
                {detailLoading && !detailContext
                  ? "Loading prescription summary…"
                  : detailContext?.prescriptionSummary ||
                    "Consultation completed. Prescription ready to download."}
              </p>
              {detailContext?.visitId ? (
                <Btn
                  type="button"
                  disabled={prescriptionLoading}
                  onClick={() => void openPrescriptionByVisitId(detailContext.visitId!)}
                  className="w-full rounded-xl py-2.5 text-xs font-semibold sm:text-sm"
                >
                  <Eye className="size-4" aria-hidden="true" />
                  <span>
                    {prescriptionLoading ? "Loading Prescription…" : "View Your Prescription"}
                  </span>
                </Btn>
              ) : !detailLoading ? (
                <p className="text-xs text-muted-foreground">
                  Your prescription PDF will be available here once finalized by the clinic.
                </p>
              ) : null}
            </div>
          )}

          {confirmCancel && (
            <div
              role="alert"
              className="space-y-2.5 rounded-xl border border-destructive/30 bg-destructive/10 p-3.5 text-sm"
            >
              <p className="font-semibold text-foreground">
                Cancel this appointment and release your token?
              </p>
              <div className="flex flex-wrap gap-2">
                <Btn
                  type="button"
                  variant="secondary"
                  disabled={cancelBusy}
                  onClick={() => setConfirmCancel(false)}
                  className="flex-1"
                >
                  Keep appointment
                </Btn>
                <Btn
                  type="button"
                  disabled={cancelBusy}
                  onClick={() => void handleCancelDetailAppointment()}
                  className="flex-1 bg-destructive text-destructive-foreground hover:opacity-90"
                >
                  {cancelBusy ? "Cancelling…" : "Yes, Cancel"}
                </Btn>
              </div>
            </div>
          )}

          <div className="flex flex-col gap-2.5 pt-1 sm:flex-row">
            {canCancelDetail && !confirmCancel && (
              <button
                type="button"
                disabled={cancelBusy}
                onClick={() => setConfirmCancel(true)}
                className="flex-1 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm font-semibold text-destructive transition hover:bg-destructive/15 disabled:opacity-50"
              >
                Cancel Appointment
              </button>
            )}
            <Btn
              type="button"
              onClick={() => setDetailAppointment(null)}
              disabled={cancelBusy}
              className="flex-1 rounded-xl py-3 font-semibold"
            >
              Done
            </Btn>
          </div>
        </DialogContent>
      </Dialog>

      {/* MODAL 1b: STANDALONE VISIT PRESCRIPTION MODAL */}
      <Dialog
        open={detailVisit !== null}
        onOpenChange={(open) => {
          if (!open) setDetailVisit(null);
        }}
      >
        <DialogContent className="max-h-[90dvh] rounded-2xl">
          <div className="border-b border-border pb-3 pr-8">
            <div className="mb-1.5 flex items-center gap-2">
              <AppointmentStatusBadge status="completed" />
            </div>
            <DialogTitle className="text-lg font-bold sm:text-xl">
              {detailVisit?.clinicName || "Visit Details"}
            </DialogTitle>
            <DialogDescription className="mt-0.5 text-xs sm:text-sm">
              {detailVisit ? formatDateTime(detailVisit.visitAt) : ""}
            </DialogDescription>
          </div>

          {detailVisit && (
            <div className="space-y-3 rounded-xl border border-primary/25 bg-primary-soft p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-primary">
                  Visit Prescription
                </span>
                <span className="text-xs font-semibold text-primary">PDF Ready</span>
              </div>
              <p className="text-xs text-foreground sm:text-sm">
                {detailVisit.prescription.items.length > 0
                  ? detailVisit.prescription.items
                      .map((i) => [i.medicine, i.dose, i.frequency, i.duration].filter(Boolean).join(" "))
                      .join(", ")
                  : detailVisit.patientSummary || "Consultation completed. Prescription ready to download."}
              </p>
              <Btn
                type="button"
                onClick={() => {
                  const selectedVisit = detailVisit;
                  setDetailVisit(null);
                  setPrescriptionVisit(selectedVisit);
                }}
                className="w-full rounded-xl py-2.5 text-xs font-semibold sm:text-sm"
              >
                <Eye className="size-4" aria-hidden="true" />
                <span>View Your Prescription</span>
              </Btn>
            </div>
          )}

          <Btn type="button" onClick={() => setDetailVisit(null)} className="w-full rounded-xl py-3 font-semibold">
            Done
          </Btn>
        </DialogContent>
      </Dialog>

      {/* MODAL 1c: BROWSER PRESCRIPTION VIEW MODAL */}
      <Dialog
        open={prescriptionVisit !== null}
        onOpenChange={(open) => {
          if (!open) setPrescriptionVisit(null);
        }}
      >
        <DialogContent className="max-h-[90dvh] rounded-2xl">
          {prescriptionVisit &&
            (() => {
              const visitDateLabel = formatDateOnly(prescriptionVisit.prescription.prescribedAt ?? prescriptionVisit.visitAt);
              const genderLabel = formatGenderLabel(patient.data?.gender);
              const ageYears = ageOnDate(patient.data?.dateOfBirth ?? null, today);
              const patientMetaParts = [
                [genderLabel, ageYears !== null ? `${ageYears} yrs` : ""]
                  .filter(Boolean)
                  .join(", "),
                patient.data?.phone || "",
              ].filter(Boolean);
              const patientMeta = patientMetaParts.join(" • ");
              const prescriptionLines = formatPrescriptionLines(prescriptionVisit);
              const diagnosisText =
                prescriptionVisit.diagnosis?.trim() ||
                prescriptionVisit.patientSummary?.trim() ||
                "Clinical consultation completed";
              const followUpDateLabel = prescriptionVisit.followUpDate
                ? formatDateOnly(prescriptionVisit.followUpDate)
                : "";
              const followUpPrefix = [followUpDateLabel, prescriptionVisit.clinicName]
                .filter(Boolean)
                .join(" · ");
              const followUpNotes =
                prescriptionVisit.followUpInstructions?.trim() ||
                (followUpDateLabel ? "Follow-up visit recommended." : "");

              return (
                <>
                  <div className="pr-8">
                    <DialogTitle className="text-xl font-bold text-foreground">
                      Prescription
                    </DialogTitle>
                    <DialogDescription className="mt-1 text-xs sm:text-sm">
                      {prescriptionVisit.patientName} • {prescriptionVisit.clinicName} •{" "}
                      {visitDateLabel}
                    </DialogDescription>
                  </div>

                  <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-border bg-muted/35 px-4 py-3.5">
                    <div className="min-w-0">
                      <p className="text-[11px] font-bold uppercase tracking-[0.06em] text-muted-foreground">
                        PATIENT
                      </p>
                      <p className="mt-1 text-sm text-foreground">
                        <strong className="font-bold">{prescriptionVisit.patientName}</strong>
                        {patientMeta && (
                          <span className="text-muted-foreground"> ({patientMeta})</span>
                        )}
                      </p>
                    </div>
                    <div className="sm:text-right">
                      <p className="text-[11px] font-bold uppercase tracking-[0.06em] text-muted-foreground">
                        DATE
                      </p>
                      <p className="tabular-nums mt-1 text-sm font-bold text-foreground">
                        {visitDateLabel}
                      </p>
                    </div>
                  </div>

                  <div className="space-y-4 rounded-xl border border-border bg-muted/35 p-4">
                    <div>
                      <p className="text-[11px] font-bold uppercase tracking-[0.06em] text-muted-foreground">
                        DIAGNOSIS
                      </p>
                      <p className="mt-1 text-sm font-bold text-foreground">{diagnosisText}</p>
                    </div>

                    <div>
                      <p className="text-[11px] font-bold uppercase tracking-[0.06em] text-muted-foreground">
                        MEDICINES &amp; INSTRUCTIONS
                      </p>
                      {prescriptionLines.length > 0 ? (
                        <ol className="mt-1.5 space-y-1.5 text-sm text-foreground">
                          {prescriptionLines.map((line, idx) => (
                            <li key={idx}>
                              {idx + 1}. {line}
                            </li>
                          ))}
                        </ol>
                      ) : (
                        <p className="mt-1 text-sm text-muted-foreground">
                          No medicines prescribed.
                        </p>
                      )}
                    </div>

                    {(followUpPrefix || followUpNotes) && (
                      <div className="border-t border-border pt-3.5">
                        <p className="text-[11px] font-bold uppercase tracking-[0.06em] text-muted-foreground">
                          FOLLOW-UP
                        </p>
                        <p className="mt-1 text-sm text-foreground">
                          {followUpPrefix}
                          {followUpPrefix && followUpNotes ? ` — ${followUpNotes}` : followUpNotes}
                        </p>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 print:hidden">
                    <a
                      download
                      href={`/api/patient/visits/${encodeURIComponent(prescriptionVisit.id)}/prescription-pdf`}
                      className="inline-flex items-center justify-center gap-2 rounded-xl border border-border bg-card px-4 py-2 text-sm font-semibold text-foreground transition hover:bg-muted/60"
                    >
                      <Download className="size-4" aria-hidden="true" />
                      <span>Download</span>
                    </a>
                    <Btn
                      type="button"
                      onClick={handlePrintPrescription}
                      className="rounded-xl px-4 py-2 font-semibold"
                    >
                      <Printer className="size-4" aria-hidden="true" />
                      <span>Print</span>
                    </Btn>
                  </div>
                </>
              );
            })()}
        </DialogContent>
      </Dialog>

      {prescriptionVisit &&
        printRootEl &&
        createPortal(
          <section className="prescription-sheet space-y-5 p-6">
            <div className="border-b border-border pb-4">
              <p className="text-sm font-semibold text-primary">Neuro Spine Care Center</p>
              <div className="mt-1 flex flex-wrap items-start justify-between gap-4">
                <div>
                  <h1 className="text-xl font-bold text-foreground">
                    {prescriptionVisit.clinicName}
                  </h1>
                  {prescriptionVisit.clinicAddress && (
                    <p className="text-xs text-muted-foreground">
                      {prescriptionVisit.clinicAddress}
                    </p>
                  )}
                  {prescriptionVisit.clinicPhone && (
                    <p className="text-xs text-muted-foreground">
                      {prescriptionVisit.clinicPhone}
                    </p>
                  )}
                </div>
                <div className="text-right text-xs text-foreground">
                  <p className="font-semibold">Prescription</p>
                  {prescriptionVisit.doctorName && <p>{prescriptionVisit.doctorName}</p>}
                  <p>
                    {formatDateOnly(
                      prescriptionVisit.prescription.prescribedAt ?? prescriptionVisit.visitAt,
                    )}
                  </p>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-border p-4">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.06em] text-muted-foreground">
                  PATIENT
                </p>
                <p className="mt-1 text-sm font-bold text-foreground">
                  {prescriptionVisit.patientName}
                </p>
              </div>
              <div className="text-right">
                <p className="text-[11px] font-bold uppercase tracking-[0.06em] text-muted-foreground">
                  DATE
                </p>
                <p className="mt-1 text-sm font-bold text-foreground">
                  {formatDateOnly(
                    prescriptionVisit.prescription.prescribedAt ?? prescriptionVisit.visitAt,
                  )}
                </p>
              </div>
            </div>

            <div className="space-y-4 rounded-xl border border-border p-4">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.06em] text-muted-foreground">
                  DIAGNOSIS
                </p>
                <p className="mt-1 text-sm font-bold text-foreground">
                  {prescriptionVisit.diagnosis?.trim() ||
                    prescriptionVisit.patientSummary?.trim() ||
                    "Clinical consultation completed"}
                </p>
              </div>

              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.06em] text-muted-foreground">
                  MEDICINES &amp; INSTRUCTIONS
                </p>
                {formatPrescriptionLines(prescriptionVisit).length > 0 ? (
                  <ol className="mt-1.5 space-y-1.5 text-sm text-foreground">
                    {formatPrescriptionLines(prescriptionVisit).map((line, idx) => (
                      <li key={idx}>
                        {idx + 1}. {line}
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="mt-1 text-sm text-muted-foreground">No medicines prescribed.</p>
                )}
              </div>

              {(prescriptionVisit.followUpDate || prescriptionVisit.followUpInstructions) && (
                <div className="border-t border-border pt-3">
                  <p className="text-[11px] font-bold uppercase tracking-[0.06em] text-muted-foreground">
                    FOLLOW-UP
                  </p>
                  <p className="mt-1 text-sm text-foreground">
                    {[
                      prescriptionVisit.followUpDate
                        ? formatDateOnly(prescriptionVisit.followUpDate)
                        : "",
                      prescriptionVisit.clinicName,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    {prescriptionVisit.followUpInstructions?.trim()
                      ? ` — ${prescriptionVisit.followUpInstructions.trim()}`
                      : " — Follow-up visit recommended."}
                  </p>
                </div>
              )}
            </div>
          </section>,
          printRootEl,
        )}

      {/* MODAL 2: BOOK APPOINTMENT MODAL */}
      <Dialog
        open={booking}
        onOpenChange={(open) => {
          if (busy) return;
          if (!open && hasUnsavedBooking) {
            setConfirmDiscard(true);
            return;
          }
          if (!open) resetAndCloseBooking();
          else setBooking(true);
        }}
      >
        <DialogContent
          className="max-h-[90dvh] rounded-xl overflow-hidden"
          onPointerDownOutside={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
          onEscapeKeyDown={(e) => {
            if (busy) {
              e.preventDefault();
              return;
            }
            if (hasUnsavedBooking) {
              e.preventDefault();
              setConfirmDiscard(true);
            }
          }}
        >
          <div className="border-b border-border pb-3 pr-8">
            <DialogTitle className="text-xl font-bold">Book Appointment</DialogTitle>
            <DialogDescription className="mt-0.5 text-xs sm:text-sm">
              Fill in your details below to get your token automatically.
            </DialogDescription>
          </div>

          {confirmDiscard && (
            <div
              role="alert"
              className="rounded-lg border border-warning/40 bg-warning-soft/50 p-3 text-sm"
            >
              <p className="font-medium text-foreground">Discard unsaved appointment details?</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Your entered notes, attachments, or changes will be lost.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Btn type="button" variant="secondary" onClick={() => setConfirmDiscard(false)}>
                  Keep editing
                </Btn>
                <Btn type="button" variant="danger" onClick={resetAndCloseBooking}>
                  Discard &amp; close
                </Btn>
              </div>
            </div>
          )}

          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const nameCheck = validatePersonName(
                fullName || String(f.get("fullName") ?? ""),
                "Full name",
              );
              if (!nameCheck.ok) {
                setError(nameCheck.error);
                return;
              }
              const submittedDob = dob || String(f.get("dateOfBirth") ?? "");
              if (!submittedDob || !validBirthDate(submittedDob, today)) {
                setError("Please enter a valid date of birth.");
                return;
              }
              const scheduledAt = String(f.get("scheduledAt") ?? "");
              if (!scheduledAt) {
                setError("Please select an appointment time.");
                return;
              }
              const selectedClinicId = effectiveClinicId || String(f.get("clinicId") ?? "");
              if (!selectedClinicId) {
                setError("Please select a clinic.");
                return;
              }
              setBusy(true);
              setError("");
              void (async () => {
                if (!patient.data)
                  throw Error("Your patient profile is still loading. Please try again.");
                let apptId = pendingUploadAppointmentId;
                let tokenCode = pendingTokenCode;
                if (!apptId) {
                  await api("/patient/profile", {
                    method: "PUT",
                    body: {
                      fullName: nameCheck.value,
                      phone: patient.data.phone,
                      dateOfBirth: submittedDob,
                      gender: patient.data.gender || "",
                    },
                  });
                  const booked = await api<{ id: string; token: { id: string; tokenCode: string } }>(
                    "/patient/appointments",
                    {
                      method: "POST",
                      body: {
                        clinicId: selectedClinicId,
                        scheduledAt,
                        reason: "",
                        patientNotes: notes,
                      },
                    },
                  );
                  apptId = booked.id;
                  tokenCode = booked.token?.tokenCode ?? "";
                  patient.reload();
                  appts.reload();
                  summary.reload();
                  window.dispatchEvent(new Event("queuecare:refresh"));
                  window.dispatchEvent(new Event("queuecare:updated"));
                }
                let failedUploads = 0;
                if (files.length && apptId) {
                  failedUploads = await uploadAppointmentFiles(apptId, files, progress);
                }
                if (failedUploads > 0 && apptId) {
                  setPendingUploadAppointmentId(apptId);
                  setPendingTokenCode(tokenCode);
                  setError(
                    "Your appointment is booked, but one or more documents failed to upload. Retry unfinished uploads below or skip to finish.",
                  );
                  return;
                }
                resetAndCloseBooking();
                setStatusMessage(
                  tokenCode ? `Appointment booked · Token ${tokenCode}.` : "Appointment booked.",
                );
              })()
                .catch((err) => {
                  setError(friendlyError(err));
                  setRefresh((n) => n + 1);
                })
                .finally(() => setBusy(false));
            }}
          >
            {!patient.data ? (
              <ClinicalLoading error={patient.error} retry={patient.reload} />
            ) : (
              <>
                <Field
                  label="Full Name *"
                  name="fullName"
                  required
                  minLength={MIN_FULL_NAME_LENGTH}
                  maxLength={MAX_FULL_NAME_LENGTH}
                  autoComplete="name"
                  placeholder="Enter patient full name"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                />

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field
                    label="Date of Birth *"
                    name="dateOfBirth"
                    type="date"
                    required
                    max={today}
                    value={dob}
                    onChange={(e) => {
                      const nextDob = e.target.value;
                      setDob(nextDob);
                      const calc = ageOnDate(nextDob, today);
                      setAgeValue(calc !== null ? String(calc) : "");
                    }}
                  />
                  <Field
                    label="Age (Years) *"
                    name="age"
                    type="number"
                    min={0}
                    max={120}
                    placeholder="e.g. 34"
                    required
                    value={ageValue}
                    onChange={(e) => setAgeValue(e.target.value)}
                  />
                </div>

                <div className="block">
                  <label htmlFor={clinicSelectId} className="mb-1.5 block text-sm font-medium">
                    Select Clinic / Center *
                  </label>
                  <SelectField
                    id={clinicSelectId}
                    name="clinicId"
                    aria-label="Select Clinic / Center"
                    required
                    className="h-11 w-full rounded-lg border border-input bg-card px-3 text-sm"
                    value={effectiveClinicId}
                    onChange={(e) => {
                      setClinicId(e.target.value);
                      setError("");
                    }}
                  >
                    {!activeClinics.length && <option value="">No clinics available</option>}
                    {activeClinics.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </SelectField>
                </div>

                {effectiveClinicId && (
                  <AppointmentSlotPicker
                    clinicId={effectiveClinicId}
                    refresh={refresh}
                    variant="portal"
                  />
                )}

                <AttachmentFields files={files} onChange={setFiles} disabled={busy} />

                <label className="block">
                  <span className="mb-1.5 block text-sm font-medium">
                    Notes / Symptoms{" "}
                    <span className="font-normal text-muted-foreground">(Optional)</span>
                  </span>
                  <textarea
                    aria-label="Notes / Symptoms (Optional)"
                    maxLength={2000}
                    rows={2}
                    placeholder="Write any symptoms, pain area, or note for the doctor..."
                    className="w-full rounded-lg border border-input bg-card p-3 text-sm outline-none transition placeholder:text-muted-foreground/70 focus:border-primary focus:ring-4 focus:ring-primary/10"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                  />
                </label>
              </>
            )}

            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}

            <div className="flex gap-2.5 pt-2">
              {pendingUploadAppointmentId ? (
                <>
                  <Btn
                    type="button"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => {
                      const code = pendingTokenCode;
                      resetAndCloseBooking();
                      setStatusMessage(
                        code ? `Appointment booked · Token ${code}.` : "Appointment booked.",
                      );
                    }}
                    className="flex-1 rounded-xl py-3 font-semibold"
                  >
                    Skip &amp; Finish
                  </Btn>
                  <Btn
                    type="submit"
                    disabled={busy}
                    className="flex-1 rounded-xl py-3 font-bold"
                  >
                    {busy ? "Uploading…" : "Retry Uploads"}
                  </Btn>
                </>
              ) : (
                <>
                  <Btn
                    type="button"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => {
                      if (hasUnsavedBooking) setConfirmDiscard(true);
                      else resetAndCloseBooking();
                    }}
                    className="flex-1 rounded-xl py-3 font-semibold"
                  >
                    Cancel
                  </Btn>
                  <Btn
                    type="submit"
                    disabled={busy || !effectiveClinicId || !patient.data}
                    className="flex-1 rounded-xl py-3 font-bold"
                  >
                    {busy ? "Booking…" : "Confirm Booking"}
                  </Btn>
                </>
              )}
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
