import { useEffect, useMemo, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { CalendarCheck, Layers, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { useClinicalData, ClinicalLoading } from "@/components/clinical";
import { useAuth } from "@/providers/auth-provider";
import { useClinicContext } from "@/providers/clinic-provider";
import { clinicTodayKey, formatDateOnly, formatLongGreetingDate, formatTime12h } from "@/domain/date-format";
import { friendlyError } from "@/services/errors";
import type { Appointment, ManagedClinic } from "@/types/local";
import type { TodayState } from "@/types/workflow";

export const Route = createFileRoute("/admin/")({ component: DoctorHomeOverview });

const BAR_COLORS = ["bg-indigo-500", "bg-teal-600", "bg-amber-600", "bg-purple-500"];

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
      return "bg-teal-50 text-teal-700 border-teal-200";
    default:
      return "bg-blue-50 text-blue-700 border-blue-200";
  }
}

function formatStatusLabel(status: string): string {
  return status
    .replaceAll("_", " ")
    .replace(/^\w/, (ch) => ch.toUpperCase());
}

type SlotsResponse = {
  slots: { time: string; label: string; available: boolean }[];
};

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
  const [rescheduleDate, setRescheduleDate] = useState(clinicTodayKey());
  const [rescheduleTime, setRescheduleTime] = useState("");
  const [slots, setSlots] = useState<{ time: string; label: string; available: boolean }[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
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

  // Fetch available slots when reschedule modal date changes
  useEffect(() => {
    if (!rescheduleApt || !rescheduleDate) return;
    let cancelled = false;
    setSlotsLoading(true);
    setRescheduleError("");
    void api<SlotsResponse>(
      `/appointments/available-slots?clinicId=${encodeURIComponent(rescheduleApt.clinicId)}&date=${encodeURIComponent(rescheduleDate)}&exclude=${encodeURIComponent(rescheduleApt.id)}`,
    )
      .then((res) => {
        if (cancelled) return;
        const available = (res.slots ?? []).filter((s) => s.available);
        setSlots(available);
        setRescheduleTime(available[0]?.time ?? "");
      })
      .catch((err) => {
        if (!cancelled) {
          setSlots([]);
          setRescheduleTime("");
          setRescheduleError(friendlyError(err));
        }
      })
      .finally(() => {
        if (!cancelled) setSlotsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [rescheduleApt, rescheduleDate]);

  const todayKey = todayRemote.data?.date ?? clinicTodayKey();
  const clinics = clinicsRemote.data ?? todayRemote.data?.clinics ?? [];
  const activeClinics = clinics.filter((c) => c.active !== false);
  const allAppointments = allApptsRemote.data ?? [];

  const todaysAppointments = useMemo(() => {
    const fromToday = todayRemote.data?.appointments ?? [];
    if (fromToday.length > 0) return fromToday;
    return allAppointments.filter((a) => a.scheduledAt.slice(0, 10) === todayKey);
  }, [todayRemote.data?.appointments, allAppointments, todayKey]);

  const filteredAppointments = useMemo(() => {
    const terms = expandSearchTerms(searchQuery);
    return todaysAppointments
      .filter((apt) => {
        if (clinicFilter !== "all" && apt.clinicId !== clinicFilter) return false;
        if (!terms.length) return true;
        const haystack = `${apt.patientName} ${apt.clinicName} ${apt.reason} ${apt.status}`.toLowerCase();
        return terms.some((t) => haystack.includes(t));
      })
      .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  }, [todaysAppointments, clinicFilter, searchQuery]);

  if (!todayRemote.data && todayRemote.error) {
    return <ClinicalLoading error={todayRemote.error} retry={todayRemote.reload} />;
  }

  const rawDoctorName =
    brandingRemote.data?.doctor?.full_name?.trim() || profile?.fullName || "Doctor";
  const firstName = rawDoctorName.replace(/^Dr\.?\s*/i, "").split(/\s+/)[0] || "Doctor";
  const totalAllCount = allAppointments.length || todaysAppointments.length || 1;

  const openReschedule = (apt: Appointment) => {
    setRescheduleApt(apt);
    setRescheduleDate(apt.scheduledAt.slice(0, 10) || todayKey);
    setRescheduleTime("");
    setRescheduleError("");
  };

  const handleConfirmReschedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rescheduleApt || !rescheduleDate || !rescheduleTime) return;
    setRescheduleBusy(true);
    setRescheduleError("");
    try {
      const scheduledAt = `${rescheduleDate}T${rescheduleTime}`;
      await api(`/appointments/${encodeURIComponent(rescheduleApt.id)}/status`, {
        method: "PUT",
        body: {
          status: "scheduled",
          scheduledAt,
        },
      });
      toast.success(
        `Appointment rescheduled to ${formatDateOnly(rescheduleDate)} at ${formatTime12h(rescheduleTime)}`,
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
        <h2 className="text-2xl font-bold text-slate-900 tracking-tight">
          {greetingPrefix()}, Dr. {firstName}
        </h2>
        <p className="text-sm text-slate-500 mt-0.5">
          {formatLongGreetingDate()} &bull; Daily Clinical Overview
        </p>
      </div>

      {/* Top Row: 2 Stacked KPI Cards on Left + Clinic Distribution on Right */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-5 flex flex-col gap-5">
          <div className="flex-1 bg-white p-6 rounded-2xl border border-slate-200/80 shadow-xs flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                Today&apos;s Appointments
              </p>
              <p className="text-3xl font-bold text-slate-900 mt-2 leading-none tabular-nums">
                {todaysAppointments.length}
              </p>
              <p className="text-xs text-slate-400 mt-2">
                Scheduled for {formatDateOnly(todayKey)}
              </p>
            </div>
            <div className="w-11 h-11 rounded-xl bg-teal-50 text-teal-600 flex items-center justify-center shrink-0">
              <CalendarCheck className="w-5 h-5" />
            </div>
          </div>

          <div className="flex-1 bg-white p-6 rounded-2xl border border-slate-200/80 shadow-xs flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                Total Appointments
              </p>
              <p className="text-3xl font-bold text-slate-900 mt-2 leading-none tabular-nums">
                {allAppointments.length}
              </p>
              <p className="text-xs text-slate-400 mt-2">
                All past, today &amp; upcoming appointments
              </p>
            </div>
            <div className="w-11 h-11 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
              <Layers className="w-5 h-5" />
            </div>
          </div>
        </div>

        <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200/80 shadow-xs p-6 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-bold text-slate-900 text-lg">Clinic Distribution</h3>
                <span className="text-[11px] font-medium text-slate-400 bg-slate-100 px-2 py-0.5 rounded-full">
                  Share of workload
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Appointment allocation across your associated clinics
              </p>
            </div>
            <Link
              to="/admin/clinics"
              className="text-xs font-semibold text-teal-700 hover:text-teal-800 bg-teal-50 px-3 py-1.5 rounded-lg transition shrink-0"
            >
              Manage Schedules
            </Link>
          </div>

          <div className="mt-5 space-y-4">
            {activeClinics.length === 0 ? (
              <p className="text-xs text-slate-400">
                No active clinics configured yet. Add a clinic under Clinics &amp; Schedule.
              </p>
            ) : (
              activeClinics.map((clinic, idx) => {
                const countToday = todaysAppointments.filter((a) => a.clinicId === clinic.id).length;
                const totalClinic = allAppointments.filter((a) => a.clinicId === clinic.id).length;
                const pct = Math.round((totalClinic / totalAllCount) * 100);
                const barColor = BAR_COLORS[idx % BAR_COLORS.length] ?? "bg-teal-600";

                return (
                  <div key={clinic.id} className="group">
                    <div className="flex items-center justify-between gap-3 mb-1.5">
                      <div className="min-w-0">
                        <span className="text-sm font-semibold text-slate-900 block truncate">
                          {clinic.name}
                        </span>
                        <span className="text-[11px] text-slate-400">
                          {formatTime12h(clinic.openingTime)} – {formatTime12h(clinic.closingTime)}
                        </span>
                      </div>
                      <span className="text-xs font-semibold text-teal-700 bg-teal-50 px-2.5 py-1 rounded-lg shrink-0">
                        {countToday} today
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="flex-1 h-4 bg-slate-100 rounded-md overflow-hidden p-0.5">
                        <div
                          className={`h-full ${barColor} rounded-sm transition-all duration-500`}
                          style={{ width: `${Math.max(pct, 6)}%` }}
                        />
                      </div>
                      <span className="text-xs font-bold text-slate-700 w-10 text-right tabular-nums">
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

      {/* Today's Appointments Table */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="font-semibold text-slate-900 text-base">Today&apos;s Appointments</h3>
            <p className="text-xs text-slate-500">
              Examine patients directly or reschedule pending visits to an available slot
            </p>
          </div>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search disease (e.g., fever)..."
              className="text-xs bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2 text-slate-700 placeholder:text-slate-400 focus:outline-none focus:border-teal-500"
            />
            <select
              value={clinicFilter}
              onChange={(e) => setClinicFilter(e.target.value)}
              className="text-xs font-medium bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-slate-700 focus:outline-none focus:border-teal-500"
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
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50/70 border-b border-slate-100 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                <th className="py-3 px-5">Time</th>
                <th className="py-3 px-5">Patient</th>
                <th className="py-3 px-5">Clinic</th>
                <th className="py-3 px-5">Status</th>
                <th className="py-3 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filteredAppointments.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-xs text-slate-400">
                    No appointments scheduled for today.
                  </td>
                </tr>
              ) : (
                filteredAppointments.map((apt) => (
                  <tr key={apt.id} className="hover:bg-slate-50/80 transition">
                    <td className="py-3.5 px-5 font-semibold text-slate-900 whitespace-nowrap tabular-nums">
                      {formatTime12h(apt.scheduledAt)}
                    </td>
                    <td className="py-3.5 px-5">
                      <p className="font-semibold text-slate-900">{apt.patientName}</p>
                      {apt.reason && (
                        <p className="text-xs text-slate-500 line-clamp-1 max-w-xs">{apt.reason}</p>
                      )}
                    </td>
                    <td className="py-3.5 px-5 text-xs text-slate-600">{apt.clinicName}</td>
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
                          className="px-3.5 py-1.5 text-xs font-semibold text-white bg-teal-600 hover:bg-teal-700 rounded-lg transition shadow-xs"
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
                        className="px-3.5 py-1.5 text-xs font-semibold text-white bg-teal-600 hover:bg-teal-700 rounded-lg transition shadow-xs"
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

      {/* Reschedule Appointment Modal */}
      {rescheduleApt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-xl border border-slate-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="font-bold text-slate-900 text-lg">Reschedule Appointment</h3>
                <p className="text-xs text-slate-500">
                  {rescheduleApt.patientName} &bull; Current:{" "}
                  {formatDateOnly(rescheduleApt.scheduledAt)} at{" "}
                  {formatTime12h(rescheduleApt.scheduledAt)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRescheduleApt(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleConfirmReschedule} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">New Date</label>
                <input
                  type="date"
                  min={todayKey}
                  value={rescheduleDate}
                  onChange={(e) => setRescheduleDate(e.target.value)}
                  required
                  className="w-full px-3.5 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:border-teal-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Available Time Slot
                </label>
                <select
                  value={rescheduleTime}
                  onChange={(e) => setRescheduleTime(e.target.value)}
                  disabled={slotsLoading || slots.length === 0}
                  required
                  className="w-full px-3.5 py-2 border border-slate-200 rounded-xl text-sm bg-white focus:outline-none focus:border-teal-500"
                >
                  {slotsLoading ? (
                    <option value="">Loading slots…</option>
                  ) : slots.length === 0 ? (
                    <option value="">No available slots on this date</option>
                  ) : (
                    slots.map((s) => (
                      <option key={s.time} value={s.time}>
                        {s.label}
                      </option>
                    ))
                  )}
                </select>
              </div>
              {rescheduleError && <p className="text-xs text-rose-600">{rescheduleError}</p>}
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRescheduleApt(null)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={rescheduleBusy || !rescheduleTime}
                  className="px-4 py-2 text-xs font-semibold text-white bg-teal-600 hover:bg-teal-700 disabled:opacity-50 rounded-xl shadow-xs transition"
                >
                  {rescheduleBusy ? "Saving…" : "Confirm Reschedule"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
