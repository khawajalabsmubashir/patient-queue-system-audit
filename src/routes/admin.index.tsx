import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { CalendarCheck, Layers } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { AppointmentSlotPicker } from "@/components/appointment-slot-picker";
import { ClinicalLoading, useClinicalData, useVisibilityRefresh } from "@/components/clinical";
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
import type { PatientSearchRow, TodayState } from "@/types/workflow";

export const Route = createFileRoute("/admin/")({ component: DoctorHomeOverview });

const BAR_COLORS = ["bg-primary", "bg-sky-500", "bg-amber-600", "bg-violet-500"];
const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const DISPLAY_DAY_ORDER = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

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
      return "bg-primary-soft text-primary border-primary/20";
    default:
      return "bg-blue-50 text-blue-700 border-blue-200";
  }
}

function formatStatusLabel(status: string): string {
  return status.replaceAll("_", " ").replace(/^\w/, (ch) => ch.toUpperCase());
}

type ScheduleWindow = { weekday: number; startTime: string; endTime: string };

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
  const [viewFilter, setViewFilter] = useState<"today" | "upcoming">("today");
  const [searchQuery, setSearchQuery] = useState("");
  const [clinicDays, setClinicDays] = useState<Record<string, string[]>>({});
  const [matchedPatientIds, setMatchedPatientIds] = useState<Set<string> | null>(null);

  // Reschedule modal state
  const [rescheduleApt, setRescheduleApt] = useState<Appointment | null>(null);
  const [rescheduleBusy, setRescheduleBusy] = useState(false);
  const [rescheduleError, setRescheduleError] = useState("");
  const [availabilityTick, setAvailabilityTick] = useState(0);

  const reloadRef = useRef({
    today: todayRemote.reload,
    appts: allApptsRemote.reload,
    clinics: clinicsRemote.reload,
  });
  reloadRef.current = {
    today: todayRemote.reload,
    appts: allApptsRemote.reload,
    clinics: clinicsRemote.reload,
  };
  const syncChannelRef = useRef<BroadcastChannel | null>(null);

  const reloadAppointments = useCallback(() => {
    reloadRef.current.today();
    reloadRef.current.appts();
  }, []);

  const reloadClinicsAndAvailability = useCallback(() => {
    reloadRef.current.clinics();
    setAvailabilityTick((t) => t + 1);
  }, []);

  useVisibilityRefresh(reloadAppointments);

  useEffect(() => {
    const onAppointmentsUpdated = () => reloadAppointments();
    const onClinicsUpdated = () => reloadClinicsAndAvailability();
    window.addEventListener("queuecare:appointments-updated", onAppointmentsUpdated);
    window.addEventListener("queuecare:updated", onAppointmentsUpdated);
    window.addEventListener("queuecare:clinics", onClinicsUpdated);
    let bc: BroadcastChannel | null = null;
    try {
      bc = new BroadcastChannel("queuecare-sync");
      syncChannelRef.current = bc;
      bc.onmessage = (event) => {
        if (event.data === "clinics") {
          onClinicsUpdated();
        } else {
          onAppointmentsUpdated();
        }
      };
    } catch {}
    return () => {
      window.removeEventListener("queuecare:appointments-updated", onAppointmentsUpdated);
      window.removeEventListener("queuecare:updated", onAppointmentsUpdated);
      window.removeEventListener("queuecare:clinics", onClinicsUpdated);
      if (syncChannelRef.current === bc) syncChannelRef.current = null;
      bc?.close();
    };
  }, [reloadAppointments, reloadClinicsAndAvailability]);

  const todayKey = todayRemote.data?.date ?? clinicTodayKey();
  const clinics = clinicsRemote.data ?? todayRemote.data?.clinics ?? [];
  const activeClinics = useMemo(() => clinics.filter((c) => c.active !== false), [clinics]);
  const activeClinicIdsKey = useMemo(
    () => activeClinics.map((c) => c.id).join(","),
    [activeClinics],
  );
  const allAppointments = allApptsRemote.data ?? [];

  // Load working days for each clinic to display in Clinic Distribution
  useEffect(() => {
    const clinicIds = activeClinicIdsKey ? activeClinicIdsKey.split(",") : [];
    if (!clinicIds.length) {
      setClinicDays({});
      return;
    }
    let cancelled = false;
    void Promise.all(
      clinicIds.map(async (clinicId) => {
        try {
          const res = await api<{ windows: ScheduleWindow[] }>(
            `/admin/doctor-availability?clinicId=${encodeURIComponent(clinicId)}`,
          );
          const days = Array.from(
            new Set((res.windows ?? []).map((w) => DAY_LABELS[w.weekday] ?? "Mon")),
          ).sort(
            (a, b) =>
              DISPLAY_DAY_ORDER.indexOf(a as (typeof DISPLAY_DAY_ORDER)[number]) -
              DISPLAY_DAY_ORDER.indexOf(b as (typeof DISPLAY_DAY_ORDER)[number]),
          );
          return [clinicId, days] as const;
        } catch {
          return [clinicId, [] as string[]] as const;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      const map: Record<string, string[]> = {};
      for (const [id, days] of entries) map[id] = days;
      setClinicDays(map);
    });
    return () => {
      cancelled = true;
    };
  }, [activeClinicIdsKey, availabilityTick]);

  // Also query clinical search when user types a disease/keyword
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setMatchedPatientIds(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void api<PatientSearchRow[]>(
        `/admin/patients/search?q=${encodeURIComponent(trimmed)}&clinicId=all&conditionId=&clinical=${encodeURIComponent(trimmed)}`,
      )
        .then((rows) => {
          if (!cancelled) setMatchedPatientIds(new Set(rows.map((r) => r.id)));
        })
        .catch(() => {
          if (!cancelled) setMatchedPatientIds(null);
        });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery]);

  const todaysAppointments = useMemo(() => {
    const fromToday = todayRemote.data?.appointments ?? [];
    const base =
      fromToday.length > 0
        ? fromToday
        : allAppointments.filter((a) => a.scheduledAt.slice(0, 10) === todayKey);
    return base.filter((a) => !["completed", "cancelled", "no_show"].includes(a.status));
  }, [todayRemote.data?.appointments, allAppointments, todayKey]);

  const todayAndUpcomingAppointments = useMemo(
    () =>
      allAppointments.filter(
        (appointment) =>
          appointment.scheduledAt.slice(0, 10) >= todayKey &&
          !["completed", "cancelled", "no_show"].includes(appointment.status),
      ),
    [allAppointments, todayKey],
  );

  const upcomingAppointments = useMemo(
    () =>
      allAppointments.filter(
        (appointment) =>
          appointment.scheduledAt.slice(0, 10) > todayKey &&
          !["completed", "cancelled", "no_show"].includes(appointment.status),
      ),
    [allAppointments, todayKey],
  );

  const scopedAppointments = viewFilter === "upcoming" ? upcomingAppointments : todaysAppointments;

  const filteredAppointments = useMemo(() => {
    const terms = expandSearchTerms(searchQuery);
    return scopedAppointments
      .filter((apt) => {
        if (clinicFilter !== "all" && apt.clinicId !== clinicFilter) return false;
        if (!terms.length) return true;
        if (matchedPatientIds?.has(apt.patientId)) return true;
        const haystack = `${apt.patientName} ${apt.reason} ${apt.status}`.toLowerCase();
        return terms.some((t) => haystack.includes(t));
      })
      .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  }, [scopedAppointments, clinicFilter, searchQuery, matchedPatientIds]);

  if (!todayRemote.data && todayRemote.error) {
    return (
      <ClinicalLoading
        error={todayRemote.error}
        retry={todayRemote.reload}
        label="Loading daily overview…"
      />
    );
  }

  // Prevent "Dr. clinic" ("Clinic Staff") flash on reload
  const clinicsLoaded = clinicsRemote.data !== null || Boolean(clinicsRemote.error);
  const brandingReady =
    clinicsLoaded &&
    (!primaryClinicId || brandingRemote.data !== null || Boolean(brandingRemote.error));
  const doctorFullName = brandingRemote.data?.doctor?.full_name?.trim() ?? "";
  const profileName = profile?.fullName?.trim() ?? "";
  const isGenericAdmin = /^(clinic(\s+\w+)?|administrator|admin|doctor)$/i.test(profileName);
  const resolvedName = doctorFullName || (!isGenericAdmin ? profileName : "");
  const cleanFirstName = resolvedName.replace(/^Dr\.?\s*/i, "").split(/\s+/)[0] ?? "";
  const greetingText = !brandingReady
    ? greetingPrefix()
    : cleanFirstName && !/^clinic$/i.test(cleanFirstName)
      ? `${greetingPrefix()}, Dr. ${cleanFirstName}`
      : `${greetingPrefix()}, Doctor`;

  const openReschedule = (apt: Appointment) => {
    setRescheduleApt(apt);
    setRescheduleError("");
  };

  const handleConfirmReschedule = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!rescheduleApt) return;
    const formData = new FormData(e.currentTarget);
    const scheduledAt = String(formData.get("scheduledAt") ?? "");
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(scheduledAt)) {
      setRescheduleError("Choose an available date and time before confirming.");
      return;
    }
    setRescheduleBusy(true);
    setRescheduleError("");
    try {
      await api(`/operations/appointments/${encodeURIComponent(rescheduleApt.id)}`, {
        method: "PUT",
        body: {
          status: "scheduled",
          scheduledAt,
        },
      });
      toast.success(
        `Appointment rescheduled to ${formatDateOnly(scheduledAt.slice(0, 10))} at ${formatTime12h(scheduledAt.slice(11))}`,
      );
      setRescheduleApt(null);
      window.dispatchEvent(new Event("queuecare:appointments-updated"));
      try {
        syncChannelRef.current?.postMessage("appointments-updated");
      } catch {}
    } catch (err) {
      setRescheduleError(friendlyError(err));
    } finally {
      setRescheduleBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-foreground tracking-tight">{greetingText}</h2>
        <p className="text-sm font-medium text-muted-foreground mt-0.5">
          {formatLongGreetingDate()} &bull; Daily Clinical Overview
        </p>
      </div>

      {/* Top Row: 2 Stacked KPI Cards on Left + Clinic Distribution on Right */}
      {(() => {
        const clinicCount = activeClinics.length;
        const kpiIconBox =
          clinicCount >= 5 ? "w-14 h-14" : clinicCount >= 3 ? "w-12 h-12" : "w-11 h-11";
        const kpiIcon =
          clinicCount >= 5 ? "w-7 h-7" : clinicCount >= 3 ? "w-6 h-6" : "w-5 h-5";
        const kpiLabel =
          clinicCount >= 5 ? "text-sm sm:text-base" : clinicCount >= 3 ? "text-xs sm:text-sm" : "text-xs";
        const kpiValue =
          clinicCount >= 5
            ? "text-5xl sm:text-6xl mt-3"
            : clinicCount >= 3
              ? "text-4xl sm:text-[2.75rem] mt-2.5"
              : "text-3xl mt-2";
        const kpiSub =
          clinicCount >= 5
            ? "text-base sm:text-lg mt-3"
            : clinicCount >= 3
              ? "text-sm sm:text-base mt-2.5"
              : "text-sm mt-2";
        return (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-5 flex flex-col gap-5">
          <div className="flex-1 bg-card p-6 rounded-2xl border border-border shadow-xs flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className={`${kpiLabel} font-semibold text-muted-foreground uppercase tracking-wider`}>
                Today&apos;s Appointments
              </p>
              <p className={`${kpiValue} font-bold text-foreground leading-none tabular-nums`}>
                {todaysAppointments.length}
              </p>
              <p className={`${kpiSub} font-medium text-muted-foreground`}>
                Scheduled for {formatDateOnly(todayKey)}
              </p>
            </div>
            <div className={`${kpiIconBox} rounded-xl bg-primary-soft text-primary flex items-center justify-center shrink-0`}>
              <CalendarCheck className={kpiIcon} />
            </div>
          </div>

          <div className="flex-1 bg-card p-6 rounded-2xl border border-border shadow-xs flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className={`${kpiLabel} font-semibold text-muted-foreground uppercase tracking-wider`}>
                Total Appointments
              </p>
              <p className={`${kpiValue} font-bold text-foreground leading-none tabular-nums`}>
                {todayAndUpcomingAppointments.length}
              </p>
              <p className={`${kpiSub} font-medium text-muted-foreground`}>
                Today and upcoming appointments
              </p>
            </div>
            <div className={`${kpiIconBox} rounded-xl bg-primary-soft text-primary flex items-center justify-center shrink-0`}>
              <Layers className={kpiIcon} />
            </div>
          </div>
        </div>

        <div className="lg:col-span-7 bg-card rounded-2xl border border-border shadow-xs p-6 flex flex-col justify-between">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <h3 className="font-bold text-foreground text-lg">Clinic Distribution</h3>
              <p className="text-sm font-medium text-muted-foreground mt-1">
                Today&apos;s appointments and working schedule across your clinics
              </p>
            </div>
            <Link
              to="/admin/clinics"
              className="inline-flex w-fit items-center justify-center text-xs font-semibold text-primary hover:text-primary-hover bg-primary-soft px-3 py-1.5 rounded-lg transition shrink-0"
            >
              Manage Schedules
            </Link>
          </div>

          <div className="mt-5 space-y-4">
            {activeClinics.length === 0 ? (
              <p className="text-sm font-medium text-muted-foreground">
                No active clinics configured yet. Add a clinic under Clinics &amp; Schedule.
              </p>
            ) : (
              (() => {
                const totalTodayCount = todaysAppointments.length || 1;
                return activeClinics.map((clinic, idx) => {
                  const countToday = todaysAppointments.filter(
                    (a) => a.clinicId === clinic.id,
                  ).length;
                  const barWidth =
                    countToday === 0
                      ? 0
                      : Math.max(Math.round((countToday / totalTodayCount) * 100), 4);
                  const barColor = BAR_COLORS[idx % BAR_COLORS.length] ?? "bg-primary";
                  const days = clinicDays[clinic.id] ?? [];
                  const scheduleText = `${formatTime12h(clinic.openingTime)} – ${formatTime12h(clinic.closingTime)}${
                    days.length ? ` • ${days.join(", ")}` : ""
                  }`;

                  return (
                    <div key={clinic.id} className="group">
                      <div className="flex items-center justify-between gap-3 mb-1.5">
                        <div className="min-w-0">
                          <span className="text-sm font-semibold text-foreground block truncate">
                            {clinic.name}
                          </span>
                          <span className="text-xs font-medium text-muted-foreground block mt-0.5">
                            {scheduleText}
                          </span>
                        </div>
                        <span className="text-xs font-semibold text-primary bg-primary-soft px-2.5 py-1 rounded-lg shrink-0">
                          {countToday} today
                        </span>
                      </div>
                      <div className="h-3.5 bg-muted rounded-md overflow-hidden p-0.5">
                        <div
                          className={`h-full ${barColor} rounded-sm transition-all duration-500`}
                          style={{ width: `${barWidth}%` }}
                        />
                      </div>
                    </div>
                  );
                });
              })()
            )}
          </div>
        </div>
      </div>
        );
      })()}

      {/* Today's Appointments Table */}
      <div className="bg-card rounded-2xl border border-border shadow-xs overflow-hidden">
        <div className="px-4 sm:px-5 py-4 border-b border-border flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3.5">
          <div className="min-w-0">
            <h3 className="font-semibold text-foreground text-base">Appointments</h3>
            <p className="text-sm font-medium text-muted-foreground mt-0.5">
              Examine patients directly or reschedule pending visits to an available slot
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 lg:flex lg:flex-wrap lg:items-center gap-2.5 shrink-0">
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search disease (e.g., fever)..."
              className="w-full lg:w-48 xl:w-52 min-w-0 text-xs bg-muted border border-border rounded-xl px-3.5 py-2 text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-ring"
            />
            <select
              value={viewFilter}
              onChange={(e) => setViewFilter(e.target.value as "today" | "upcoming")}
              aria-label="Filter appointments by today or upcoming"
              className="w-full lg:w-auto min-w-0 text-xs font-medium bg-muted border border-border rounded-xl px-3 py-2 text-foreground focus:outline-none focus:border-ring"
            >
              <option value="today">Today&apos;s Appointments</option>
              <option value="upcoming">Upcoming Appointments</option>
            </select>
            <select
              value={clinicFilter}
              onChange={(e) => setClinicFilter(e.target.value)}
              aria-label="Filter appointments by clinic"
              className="w-full lg:w-auto min-w-0 lg:max-w-[200px] text-xs font-medium bg-muted border border-border rounded-xl px-3 py-2 text-foreground focus:outline-none focus:border-ring"
            >
              <option value="all">All Clinics ({scopedAppointments.length})</option>
              {activeClinics.map((c) => {
                const count = scopedAppointments.filter((a) => a.clinicId === c.id).length;
                return (
                  <option key={c.id} value={c.id}>
                    {c.name} ({count})
                  </option>
                );
              })}
            </select>
          </div>
        </div>

        {/* Mobile Card View */}
        <div className="md:hidden divide-y divide-border">
          {filteredAppointments.length === 0 ? (
            <p className="py-8 px-4 text-center text-xs text-muted-foreground">
              {viewFilter === "upcoming"
                ? "No upcoming appointments scheduled."
                : "No appointments scheduled for today."}
            </p>
          ) : (
            filteredAppointments.map((apt) => (
              <div key={apt.id} className="p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-foreground break-words">
                      {apt.patientName}
                    </p>
                    <p className="text-xs font-medium text-muted-foreground mt-0.5">
                      {formatDateOnly(apt.scheduledAt)} &bull; {apt.clinicName}
                    </p>
                  </div>
                  <span
                    className={`inline-flex shrink-0 items-center px-2.5 py-0.5 rounded-full text-xs font-medium border ${statusPillClass(apt.status)}`}
                  >
                    {formatStatusLabel(apt.status)}
                  </span>
                </div>
                {apt.reason && (
                  <p className="text-xs text-muted-foreground line-clamp-2">{apt.reason}</p>
                )}
                <div className="flex flex-wrap gap-2 pt-0.5">
                  {!["completed", "cancelled", "no_show"].includes(apt.status) && (
                    <button
                      type="button"
                      onClick={() => openReschedule(apt)}
                      className="flex-1 min-w-[120px] px-3 py-2 text-xs font-semibold text-white bg-primary hover:bg-primary-hover rounded-lg transition shadow-xs"
                    >
                      Reschedule
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      void navigate({
                        to: "/admin/patients",
                        search: { patientId: apt.patientId, appointmentId: apt.id } as never,
                      })
                    }
                    className="flex-1 min-w-[140px] px-3 py-2 text-xs font-semibold text-white bg-primary hover:bg-primary-hover rounded-lg transition shadow-xs"
                  >
                    Examine &amp; Prescribe
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-muted/70 border-b border-border text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                <th className="py-3 px-5">Date</th>
                <th className="py-3 px-5">Patient</th>
                <th className="py-3 px-5">Clinic</th>
                <th className="py-3 px-5">Status</th>
                <th className="py-3 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border text-sm">
              {filteredAppointments.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-xs text-muted-foreground">
                    {viewFilter === "upcoming"
                      ? "No upcoming appointments scheduled."
                      : "No appointments scheduled for today."}
                  </td>
                </tr>
              ) : (
                filteredAppointments.map((apt) => (
                  <tr key={apt.id} className="hover:bg-muted/80 transition">
                    <td className="py-3.5 px-5 font-semibold text-foreground whitespace-nowrap tabular-nums">
                      {formatDateOnly(apt.scheduledAt)}
                    </td>
                    <td className="py-3.5 px-5">
                      <p className="font-semibold text-foreground">{apt.patientName}</p>
                      {apt.reason && (
                        <p className="text-xs text-muted-foreground line-clamp-1 max-w-xs">
                          {apt.reason}
                        </p>
                      )}
                    </td>
                    <td className="py-3.5 px-5 text-sm font-medium text-foreground">
                      {apt.clinicName}
                    </td>
                    <td className="py-3.5 px-5">
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border ${statusPillClass(apt.status)}`}
                      >
                        {formatStatusLabel(apt.status)}
                      </span>
                    </td>
                    <td className="py-3.5 px-5 text-right whitespace-nowrap space-x-1.5">
                      {!["completed", "cancelled", "no_show"].includes(apt.status) && (
                        <button
                          type="button"
                          onClick={() => openReschedule(apt)}
                          className="px-3.5 py-1.5 text-xs font-semibold text-white bg-primary hover:bg-primary-hover rounded-lg transition shadow-xs"
                        >
                          Reschedule
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          void navigate({
                            to: "/admin/patients",
                            search: { patientId: apt.patientId, appointmentId: apt.id } as never,
                          })
                        }
                        className="px-3.5 py-1.5 text-xs font-semibold text-white bg-primary hover:bg-primary-hover rounded-lg transition shadow-xs"
                      >
                        Examine &amp; Prescribe
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Reschedule Modal with vertically stacked Date and Time pickers */}
      <Dialog
        open={!!rescheduleApt}
        onOpenChange={(open) => {
          if (!open) {
            setRescheduleApt(null);
            setRescheduleError("");
          }
        }}
      >
        <DialogContent className="w-[calc(100%-2rem)] max-w-md overflow-visible rounded-2xl">
          <DialogTitle>Reschedule Appointment</DialogTitle>
          <DialogDescription>
            {rescheduleApt && (
              <>
                {rescheduleApt.patientName} &middot; Current appointment:{" "}
                {formatDateOnly(rescheduleApt.scheduledAt)}
              </>
            )}
          </DialogDescription>
          {rescheduleApt && (
            <form onSubmit={handleConfirmReschedule} className="space-y-4">
              <AppointmentSlotPicker
                key={rescheduleApt.id}
                clinicId={rescheduleApt.clinicId}
                exclude={rescheduleApt.id}
                defaultValue={rescheduleApt.scheduledAt}
                variant="default"
              />
              {rescheduleError && (
                <p role="alert" className="text-sm font-medium text-destructive">
                  {rescheduleError}
                </p>
              )}
              <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  onClick={() => setRescheduleApt(null)}
                  disabled={rescheduleBusy}
                  className="rounded-xl border border-border bg-card px-4 py-2 text-xs font-semibold text-foreground hover:bg-muted transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={rescheduleBusy}
                  className="rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-white hover:bg-primary-hover transition disabled:opacity-50"
                >
                  {rescheduleBusy ? "Rescheduling…" : "Confirm Reschedule"}
                </button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
