import { useEffect, useMemo, useState, type FormEvent } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { CalendarCheck, Layers } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { AppointmentSlotPicker } from "@/components/appointment-slot-picker";
import { ClinicalLoading, useClinicalData } from "@/components/clinical";
import { SelectField } from "@/components/form-controls";
import { Btn } from "@/components/qc";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  clinicTodayKey,
  formatDateOnly,
  formatLongGreetingDate,
  formatTime12h,
} from "@/domain/date-format";
import { useAuth } from "@/providers/auth-provider";
import { useClinicContext } from "@/providers/clinic-provider";
import { friendlyError } from "@/services/errors";
import type { Appointment, ManagedClinic } from "@/types/local";
import type { TodayState } from "@/types/workflow";

export const Route = createFileRoute("/admin/")({ component: DoctorHomeOverview });

const BAR_COLORS = ["bg-indigo-500", "bg-primary", "bg-amber-600", "bg-purple-500"];

const DISEASE_SYNONYMS: Record<string, string[]> = {
  fever: ["febrile", "pyrexia", "temperature", "chills"],
  febrile: ["fever", "pyrexia", "temperature"],
  cough: ["dry cough", "rhinitis", "respiratory", "throat", "chest"],
  cold: ["rhinitis", "nasal", "sneezing", "respiratory", "congestion"],
  allergy: ["allergic", "rhinitis", "loratadine", "fluticasone", "sneezing"],
  hypertension: ["blood pressure", "bp", "amlodipine", "high bp"],
  diabetes: ["glucose", "sugar", "hba1c", "insulin", "metformin"],
  thyroid: ["tsh", "t4", "hypothyroid", "hyperthyroid"],
  pain: ["ache", "sore", "discomfort", "paracetamol"],
};

function expandSearchTerms(query: string): string[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];
  const terms = new Set<string>([normalized]);
  for (const token of normalized.split(/\s+/).filter(Boolean)) {
    terms.add(token);
    for (const [key, related] of Object.entries(DISEASE_SYNONYMS)) {
      if (key.includes(token) || token.includes(key) || related.some((r) => r.includes(token))) {
        terms.add(key);
        for (const r of related) terms.add(r);
      }
    }
  }
  return Array.from(terms);
}

function greetingPrefix(): string {
  const hourStr = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Karachi",
    hour: "numeric",
    hour12: false,
  }).format(new Date());
  const hour = Number(hourStr);
  if (hour < 12) return "Good Morning";
  if (hour < 17) return "Good Afternoon";
  return "Good Evening";
}

function statusPillClass(status: string): string {
  switch (status.toLowerCase()) {
    case "completed":
      return "bg-emerald-50 text-emerald-700 border-emerald-200";
    case "cancelled":
    case "no_show":
      return "bg-rose-50 text-rose-700 border-rose-200";
    case "checked_in":
    case "confirmed":
      return "bg-primary-soft text-primary border-primary/25";
    default:
      return "bg-blue-50 text-blue-700 border-blue-200";
  }
}

function formatStatusLabel(status: string): string {
  return status.replaceAll("_", " ").replace(/^\w/, (ch) => ch.toUpperCase());
}

export function DoctorHomeOverview() {
  const navigate = useNavigate();
  const { profile } = useAuth();
  const { clinics: contextClinics } = useClinicContext();

  const todayRemote = useClinicalData<TodayState>("/admin/today?clinicId=all");
  const allApptsRemote = useClinicalData<Appointment[]>("/admin/appointments?clinicId=all");
  const clinicsRemote = useClinicalData<ManagedClinic[]>("/admin/clinics");

  const primaryClinicId = contextClinics[0]?.id ?? "";
  const brandingRemote = useClinicalData<{ doctor?: { full_name?: string } }>(
    primaryClinicId ? `/admin/branding?clinicId=${encodeURIComponent(primaryClinicId)}` : null,
  );

  const [clinicFilter, setClinicFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");

  // Reschedule modal state
  const [rescheduleApt, setRescheduleApt] = useState<Appointment | null>(null);
  const [rescheduleBusy, setRescheduleBusy] = useState(false);
  const [rescheduleError, setRescheduleError] = useState("");

  useEffect(() => {
    const reload = () => {
      todayRemote.reload();
      allApptsRemote.reload();
      clinicsRemote.reload();
    };
    const timer = window.setInterval(() => {
      if (!document.hidden) reload();
    }, 30000);
    window.addEventListener("queuecare:updated", reload);
    return () => {
      clearInterval(timer);
      window.removeEventListener("queuecare:updated", reload);
    };
  }, []);

  const todayKey = todayRemote.data?.date ?? clinicTodayKey();
  const clinics = clinicsRemote.data ?? todayRemote.data?.clinics ?? [];
  const activeClinics = clinics.filter((c) => c.active !== false);
  const allAppointments = allApptsRemote.data ?? [];

  const todaysAppointments = useMemo(() => {
    const fromToday = todayRemote.data?.appointments ?? [];
    if (fromToday.length > 0) return fromToday;
    return allAppointments.filter((a) => a.scheduledAt.slice(0, 10) === todayKey);
  }, [todayRemote.data?.appointments, allAppointments, todayKey]);

  // Only today and upcoming active appointments (exclude past, cancelled, and no-show)
  const upcomingAndTodayAppointments = useMemo(
    () =>
      allAppointments.filter(
        (a) =>
          a.scheduledAt.slice(0, 10) >= todayKey &&
          !["cancelled", "no_show"].includes(a.status),
      ),
    [allAppointments, todayKey],
  );

  const filteredAppointments = useMemo(() => {
    const terms = expandSearchTerms(searchQuery);
    return todaysAppointments
      .filter((apt) => {
        if (clinicFilter !== "all" && apt.clinicId !== clinicFilter) return false;
        if (!terms.length) return true;
        const haystack =
          `${apt.patientName} ${apt.clinicName} ${apt.reason} ${apt.status}`.toLowerCase();
        return terms.some((t) => haystack.includes(t));
      })
      .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  }, [todaysAppointments, clinicFilter, searchQuery]);

  if (!todayRemote.data && todayRemote.error) {
    return <ClinicalLoading error={todayRemote.error} retry={todayRemote.reload} />;
  }

  // Prevent "Dr. clinic" flash on page reload
  const brandingLoaded = !primaryClinicId || brandingRemote.data !== null || Boolean(brandingRemote.error);
  const doctorFullName = brandingRemote.data?.doctor?.full_name?.trim() ?? "";
  const profileName = profile?.fullName?.trim() ?? "";
  const isGenericAdminName = /^(clinic(\s+administrator)?|administrator|admin|doctor)$/i.test(
    profileName,
  );
  const resolvedName = doctorFullName || (!isGenericAdminName ? profileName : "");
  const cleanFirstName = resolvedName.replace(/^Dr\.?\s*/i, "").split(/\s+/)[0] ?? "";
  const greetingText = !brandingLoaded
    ? greetingPrefix()
    : cleanFirstName
      ? `${greetingPrefix()}, Dr. ${cleanFirstName}`
      : `${greetingPrefix()}, Doctor`;

  const totalUpcomingCount = upcomingAndTodayAppointments.length || todaysAppointments.length || 1;

  const handleConfirmReschedule = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!rescheduleApt) return;
    const form = new FormData(e.currentTarget);
    const scheduledAt = String(form.get("scheduledAt") ?? "");
    if (!scheduledAt) {
      setRescheduleError("Please select an available time slot.");
      return;
    }
    setRescheduleBusy(true);
    setRescheduleError("");
    try {
      await api(`/appointments/${encodeURIComponent(rescheduleApt.id)}/status`, {
        method: "PUT",
        body: {
          status: "scheduled",
          scheduledAt,
        },
      });
      toast.success(
        `Appointment rescheduled to ${formatDateOnly(scheduledAt)} at ${formatTime12h(scheduledAt)}`,
      );
      setRescheduleApt(null);
      todayRemote.reload();
      allApptsRemote.reload();
      window.dispatchEvent(new Event("queuecare:updated"));
    } catch (err) {
      setRescheduleError(friendlyError(err));
    } finally {
      setRescheduleBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
          {greetingText}
        </h1>
        <p className="mt-1 text-sm font-medium text-foreground/75">
          {formatLongGreetingDate()} &bull; Daily Clinical Overview
        </p>
      </div>

      {/* Top Row: 2 Stacked KPI Cards on Left + Clinic Distribution on Right */}
      <div className="grid grid-cols-1 items-stretch gap-5 lg:grid-cols-12">
        <div className="flex flex-col gap-5 lg:col-span-5">
          <div className="surface flex flex-1 items-center justify-between gap-4 p-5 sm:p-6">
            <div className="min-w-0">
              <p className="text-xs font-bold uppercase tracking-wider text-foreground/75">
                Today&apos;s Appointments
              </p>
              <p className="tabular-nums mt-2 text-3xl font-bold leading-none text-foreground">
                {todaysAppointments.length}
              </p>
              <p className="mt-2 text-xs font-medium text-foreground/75 sm:text-sm">
                Scheduled for {formatDateOnly(todayKey)}
              </p>
            </div>
            <div className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary-soft text-primary">
              <CalendarCheck className="size-5" aria-hidden="true" />
            </div>
          </div>

          <div className="surface flex flex-1 items-center justify-between gap-4 p-5 sm:p-6">
            <div className="min-w-0">
              <p className="text-xs font-bold uppercase tracking-wider text-foreground/75">
                Total Appointments
              </p>
              <p className="tabular-nums mt-2 text-3xl font-bold leading-none text-foreground">
                {upcomingAndTodayAppointments.length}
              </p>
              <p className="mt-2 text-xs font-medium text-foreground/75 sm:text-sm">
                Today &amp; upcoming appointments
              </p>
            </div>
            <div className="grid size-11 shrink-0 place-items-center rounded-xl bg-indigo-50 text-indigo-600">
              <Layers className="size-5" aria-hidden="true" />
            </div>
          </div>
        </div>

        <div className="surface flex flex-col justify-between p-5 sm:p-6 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-bold text-foreground">Clinic Distribution</h2>
                <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-semibold text-foreground/75">
                  Share of workload
                </span>
              </div>
              <p className="mt-0.5 text-xs font-medium text-foreground/75 sm:text-sm">
                Appointment allocation across your associated clinics
              </p>
            </div>
            <Link
              to="/admin/clinics"
              className="shrink-0 rounded-lg bg-primary-soft px-3 py-1.5 text-xs font-semibold text-primary transition hover:bg-primary/15"
            >
              Manage Schedules
            </Link>
          </div>

          <div className="mt-5 space-y-4">
            {activeClinics.length === 0 ? (
              <p className="text-sm font-medium text-foreground/75">
                No active clinics configured yet. Add a clinic under Clinics &amp; Schedule.
              </p>
            ) : (
              activeClinics.map((clinic, idx) => {
                const countToday = todaysAppointments.filter(
                  (a) => a.clinicId === clinic.id,
                ).length;
                const totalClinic = upcomingAndTodayAppointments.filter(
                  (a) => a.clinicId === clinic.id,
                ).length;
                const pct = Math.round((totalClinic / totalUpcomingCount) * 100);
                const barColor = BAR_COLORS[idx % BAR_COLORS.length] ?? "bg-primary";

                return (
                  <div key={clinic.id}>
                    <div className="mb-1.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <span className="block truncate text-sm font-semibold text-foreground">
                          {clinic.name}
                        </span>
                        <span className="text-xs font-medium text-foreground/70">
                          {formatTime12h(clinic.openingTime)} – {formatTime12h(clinic.closingTime)}
                        </span>
                      </div>
                      <span className="shrink-0 rounded-lg bg-primary-soft px-2.5 py-1 text-xs font-semibold text-primary">
                        {countToday} today
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="h-4 flex-1 overflow-hidden rounded-md bg-muted p-0.5">
                        <div
                          className={`h-full ${barColor} rounded-sm transition-all duration-500`}
                          style={{ width: `${Math.max(pct, 6)}%` }}
                        />
                      </div>
                      <span className="tabular-nums w-10 text-right text-xs font-bold text-foreground">
                        {pct}%
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Today's Appointments Section */}
      <section className="surface overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-border px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div>
            <h2 className="text-base font-bold text-foreground sm:text-lg">
              Today&apos;s Appointments
            </h2>
            <p className="mt-0.5 text-xs font-medium text-foreground/75 sm:text-sm">
              Examine patients directly or reschedule pending visits to an available slot
            </p>
          </div>
          <div className="flex flex-col items-stretch gap-2.5 sm:flex-row sm:items-center">
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search disease (e.g., fever)..."
              className="h-10 rounded-xl border border-input bg-card px-3.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none sm:text-sm"
            />
            <SelectField
              aria-label="Filter by clinic"
              value={clinicFilter}
              onChange={(e) => setClinicFilter(e.target.value)}
              className="h-10 rounded-xl border border-input bg-card px-3 text-xs font-medium text-foreground sm:w-48 sm:text-sm"
            >
              <option value="all">All Clinics ({todaysAppointments.length})</option>
              {activeClinics.map((c) => {
                const count = todaysAppointments.filter((a) => a.clinicId === c.id).length;
                return (
                  <option key={c.id} value={c.id}>
                    {c.name} ({count})
                  </option>
                );
              })}
            </SelectField>
          </div>
        </div>

        {/* Mobile Card View (< md) */}
        <div className="divide-y divide-border md:hidden">
          {filteredAppointments.length === 0 ? (
            <p className="px-5 py-8 text-center text-sm font-medium text-muted-foreground">
              No appointments scheduled for today.
            </p>
          ) : (
            filteredAppointments.map((apt) => (
              <div key={apt.id} className="space-y-3 p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-foreground">{apt.patientName}</p>
                    <p className="text-xs font-medium text-foreground/75">
                      {formatTime12h(apt.scheduledAt)} &bull; {apt.clinicName}
                    </p>
                    {apt.reason && (
                      <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                        {apt.reason}
                      </p>
                    )}
                  </div>
                  <span
                    className={`inline-flex shrink-0 items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusPillClass(apt.status)}`}
                  >
                    {formatStatusLabel(apt.status)}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {!["completed", "cancelled", "no_show"].includes(apt.status) && (
                    <Btn
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        setRescheduleError("");
                        setRescheduleApt(apt);
                      }}
                      className="flex-1 text-xs"
                    >
                      Reschedule
                    </Btn>
                  )}
                  <Btn
                    type="button"
                    onClick={() =>
                      void navigate({
                        to: "/admin/patients",
                        search: { patientId: apt.patientId, appointmentId: apt.id } as never,
                      })
                    }
                    className="flex-1 text-xs"
                  >
                    Examine &amp; Prescribe
                  </Btn>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Desktop / Tablet Table View (md+) */}
        <div className="hidden overflow-x-auto md:block">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-border bg-muted/40 text-xs font-semibold uppercase tracking-wider text-foreground/75">
                <th className="px-5 py-3">Time</th>
                <th className="px-5 py-3">Patient</th>
                <th className="px-5 py-3">Clinic</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border text-sm">
              {filteredAppointments.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className="px-5 py-8 text-center text-sm font-medium text-muted-foreground"
                  >
                    No appointments scheduled for today.
                  </td>
                </tr>
              ) : (
                filteredAppointments.map((apt) => (
                  <tr key={apt.id} className="transition hover:bg-muted/30">
                    <td className="tabular-nums whitespace-nowrap px-5 py-3.5 font-semibold text-foreground">
                      {formatTime12h(apt.scheduledAt)}
                    </td>
                    <td className="px-5 py-3.5">
                      <p className="font-semibold text-foreground">{apt.patientName}</p>
                      {apt.reason && (
                        <p className="line-clamp-1 max-w-xs text-xs font-medium text-foreground/70">
                          {apt.reason}
                        </p>
                      )}
                    </td>
                    <td className="px-5 py-3.5 text-xs font-medium text-foreground/80">
                      {apt.clinicName}
                    </td>
                    <td className="px-5 py-3.5">
                      <span
                        className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusPillClass(apt.status)}`}
                      >
                        {formatStatusLabel(apt.status)}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-5 py-3.5 text-right space-x-2">
                      {!["completed", "cancelled", "no_show"].includes(apt.status) && (
                        <Btn
                          type="button"
                          variant="secondary"
                          onClick={() => {
                            setRescheduleError("");
                            setRescheduleApt(apt);
                          }}
                          className="h-9 px-3 text-xs font-semibold"
                        >
                          Reschedule
                        </Btn>
                      )}
                      <Btn
                        type="button"
                        onClick={() =>
                          void navigate({
                            to: "/admin/patients",
                            search: { patientId: apt.patientId, appointmentId: apt.id } as never,
                          })
                        }
                        className="h-9 px-3 text-xs font-semibold"
                      >
                        Examine &amp; Prescribe
                      </Btn>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Reschedule Appointment Modal using Patient Panel's AppointmentSlotPicker */}
      <Dialog
        open={rescheduleApt !== null}
        onOpenChange={(open) => {
          if (!open && !rescheduleBusy) setRescheduleApt(null);
        }}
      >
        <DialogContent className="max-h-[90dvh] rounded-2xl">
          {rescheduleApt && (
            <>
              <div className="border-b border-border pb-3 pr-8">
                <DialogTitle className="text-lg font-bold sm:text-xl">
                  Reschedule Appointment
                </DialogTitle>
                <DialogDescription className="mt-0.5 text-xs font-medium text-foreground/75 sm:text-sm">
                  {rescheduleApt.patientName} &bull; {rescheduleApt.clinicName} &bull; Current:{" "}
                  {formatDateOnly(rescheduleApt.scheduledAt)} at{" "}
                  {formatTime12h(rescheduleApt.scheduledAt)}
                </DialogDescription>
              </div>

              <form onSubmit={handleConfirmReschedule} className="space-y-4">
                <AppointmentSlotPicker
                  clinicId={rescheduleApt.clinicId}
                  exclude={rescheduleApt.id}
                  defaultValue={rescheduleApt.scheduledAt}
                  variant="portal"
                />

                {rescheduleError && (
                  <p role="alert" className="text-sm text-destructive">
                    {rescheduleError}
                  </p>
                )}

                <div className="flex flex-wrap justify-end gap-2 pt-2">
                  <Btn
                    type="button"
                    variant="secondary"
                    disabled={rescheduleBusy}
                    onClick={() => setRescheduleApt(null)}
                  >
                    Cancel
                  </Btn>
                  <Btn type="submit" disabled={rescheduleBusy}>
                    {rescheduleBusy ? "Saving…" : "Confirm Reschedule"}
                  </Btn>
                </div>
              </form>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
