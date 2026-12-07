import { useMemo, useState } from "react";
import { CalendarCheck, Layers } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { usePanel } from "../panel-context";
import {
  Modal,
  PrimaryButton,
  SecondaryButton,
  StatusBadge,
  inputClass,
  labelClass,
} from "../panel-ui";
import {
  formatDisplayDate,
  formatLongDate,
  formatTime12Hour,
  generateTimeSlots,
  getExpandedSearchTerms,
  greetingFor,
  matchesTerms,
} from "../helpers";
import type { PanelAppointment } from "../types";

const barColors = ["bg-indigo-500", "bg-brand-600", "bg-amber-600", "bg-purple-500"];

export function HomeView() {
  const { overview, profile, clinics, openConsultation, setTab, reloadOverview, reportError } =
    usePanel();
  const [search, setSearch] = useState("");
  const [clinicFilter, setClinicFilter] = useState("all");
  const [reschedule, setReschedule] = useState<PanelAppointment | null>(null);
  const [newDate, setNewDate] = useState("");
  const [newTime, setNewTime] = useState("");
  const [saving, setSaving] = useState(false);

  const todayAppointments = overview?.appointments ?? [];
  const doctor = overview?.doctor ?? profile;

  const slots = useMemo(() => {
    if (!reschedule) return [];
    const clinic = clinics.find((c) => c.id === reschedule.clinicId);
    if (!clinic) return [];
    return generateTimeSlots(clinic.startTime, clinic.endTime, clinic.slotDuration);
  }, [reschedule, clinics]);

  const filtered = useMemo(() => {
    const terms = getExpandedSearchTerms(search);
    return todayAppointments
      .filter((apt) => clinicFilter === "all" || apt.clinicId === clinicFilter)
      .filter((apt) =>
        matchesTerms([apt.reason, apt.patientName, apt.genderAge, apt.clinicName], terms),
      )
      .sort((a, b) => a.time.localeCompare(b.time));
  }, [todayAppointments, clinicFilter, search]);

  function openReschedule(apt: PanelAppointment) {
    setReschedule(apt);
    setNewDate(apt.date);
    const clinic = clinics.find((c) => c.id === apt.clinicId);
    const first = clinic
      ? generateTimeSlots(clinic.startTime, clinic.endTime, clinic.slotDuration)[0]
      : "";
    setNewTime(first ?? apt.time);
  }

  async function confirmReschedule() {
    if (!reschedule) return;
    if (!newDate || !newTime) {
      toast.error("Choose a date and time slot.");
      return;
    }
    setSaving(true);
    try {
      await api(`/panel/appointments/${reschedule.id}`, {
        method: "PUT",
        body: { date: newDate, time: newTime },
      });
      toast.success(
        `Appointment rescheduled to ${formatDisplayDate(newDate)} at ${formatTime12Hour(newTime)}`,
      );
      setReschedule(null);
      await reloadOverview();
    } catch (error) {
      reportError(error, "Unable to reschedule this appointment.");
    } finally {
      setSaving(false);
    }
  }

  if (!overview || !doctor) {
    return <p className="text-sm text-slate-500">Loading today&apos;s overview…</p>;
  }

  return (
    <div className="fade-in space-y-6">
      <div>
        <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
          {greetingFor(doctor.name)}
        </h2>
        <p className="mt-0.5 text-sm text-slate-500">
          {formatLongDate(overview.today)} • Daily Clinical Overview
        </p>
      </div>

      <div className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-12">
        <div className="flex flex-col gap-5 lg:col-span-5">
          <div className="flex flex-1 items-center justify-between gap-4 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs">
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Today&apos;s Appointments
              </p>
              <p className="font-display mt-2 text-3xl font-bold leading-none text-slate-900">
                {overview.todayCount}
              </p>
              <p className="mt-2 text-xs text-slate-400">
                Scheduled for {formatDisplayDate(overview.today)}
              </p>
            </div>
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
              <CalendarCheck className="h-5 w-5" />
            </div>
          </div>

          <div className="flex flex-1 items-center justify-between gap-4 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs">
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Total Appointments
              </p>
              <p className="font-display mt-2 text-3xl font-bold leading-none text-slate-900">
                {overview.totalAppointments}
              </p>
              <p className="mt-2 text-xs text-slate-400">
                All past, today &amp; upcoming appointments
              </p>
            </div>
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
              <Layers className="h-5 w-5" />
            </div>
          </div>
        </div>

        <div className="flex flex-col justify-between rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs lg:col-span-7">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-display text-lg font-bold text-slate-900">
                  Clinic Distribution
                </h3>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-400">
                  Share of workload
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                Appointment allocation across your associated clinics
              </p>
            </div>
            <button
              type="button"
              onClick={() => setTab("clinics")}
              className="shrink-0 rounded-lg bg-brand-50 px-3 py-1.5 text-xs font-semibold text-brand-700 transition hover:text-brand-800"
            >
              Manage Schedules
            </button>
          </div>
          <div className="mt-5 space-y-4">
            {overview.clinics.length === 0 ? (
              <p className="text-xs text-slate-400">No clinics configured yet.</p>
            ) : (
              overview.clinics.map((clinic, idx) => (
                <div key={clinic.id}>
                  <div className="mb-1.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <span className="block truncate text-sm font-semibold text-slate-900">
                        {clinic.name}
                      </span>
                      <span className="text-[11px] text-slate-400">
                        {clinic.days.join(", ")} • {formatTime12Hour(clinic.startTime)} –{" "}
                        {formatTime12Hour(clinic.endTime)}
                      </span>
                    </div>
                    <span className="shrink-0 rounded-lg bg-brand-50 px-2.5 py-1 text-xs font-semibold text-brand-700">
                      {clinic.todayCount} today
                    </span>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="h-4 flex-1 overflow-hidden rounded-md bg-slate-100 p-0.5">
                      <div
                        className={`h-full rounded-sm transition-all duration-500 ${barColors[idx % barColors.length]}`}
                        style={{ width: `${Math.max(clinic.pct, 6)}%` }}
                      />
                    </div>
                    <span className="w-10 text-right text-xs font-bold tabular-nums text-slate-700">
                      {clinic.pct}%
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-2xs">
        <div className="flex flex-col gap-3 border-b border-slate-100 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="font-display text-base font-semibold text-slate-900">
              Today&apos;s Appointments
            </h3>
            <p className="text-xs text-slate-500">
              Examine patients directly or reschedule pending visits to the next available day
            </p>
          </div>
          <div className="flex flex-col items-stretch gap-2.5 sm:flex-row sm:items-center">
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search disease (e.g., fever)..."
              className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-700 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none"
            />
            <select
              value={clinicFilter}
              onChange={(event) => setClinicFilter(event.target.value)}
              className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 focus:border-brand-500 focus:outline-none"
            >
              <option value="all">All Clinics ({todayAppointments.length})</option>
              {overview.clinics.map((clinic) => (
                <option key={clinic.id} value={clinic.id}>
                  {clinic.name} ({clinic.todayCount})
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/70 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="px-5 py-3">Time</th>
                <th className="px-5 py-3">Patient</th>
                <th className="px-5 py-3">Clinic</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-xs text-slate-400">
                    No appointments scheduled for today.
                  </td>
                </tr>
              ) : (
                filtered.map((apt) => (
                  <tr key={apt.id} className="transition hover:bg-slate-50/80">
                    <td className="whitespace-nowrap px-5 py-3.5 font-semibold text-slate-900">
                      {formatTime12Hour(apt.time)}
                    </td>
                    <td className="px-5 py-3.5">
                      <p className="font-semibold text-slate-900">{apt.patientName}</p>
                      <p className="line-clamp-1 max-w-xs text-xs text-slate-500">{apt.reason}</p>
                    </td>
                    <td className="px-5 py-3.5 text-xs text-slate-600">{apt.clinicName}</td>
                    <td className="px-5 py-3.5">
                      <StatusBadge status={apt.status} />
                    </td>
                    <td className="space-x-1.5 whitespace-nowrap px-5 py-3.5 text-right">
                      {apt.status !== "Completed" ? (
                        <button
                          type="button"
                          onClick={() => openReschedule(apt)}
                          className="rounded-lg bg-brand-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-2xs transition hover:bg-brand-700"
                        >
                          Reschedule
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => openConsultation(apt.patientId, apt.id)}
                        className="rounded-lg bg-brand-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-2xs transition hover:bg-brand-700"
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

      <Modal
        open={Boolean(reschedule)}
        onClose={() => setReschedule(null)}
        size="sm"
        title="Reschedule Appointment"
        subtitle={
          reschedule
            ? `${reschedule.patientName} • Current: ${formatDisplayDate(reschedule.date)} at ${formatTime12Hour(reschedule.time)}`
            : undefined
        }
        footer={
          <>
            <SecondaryButton onClick={() => setReschedule(null)}>Cancel</SecondaryButton>
            <PrimaryButton onClick={confirmReschedule} disabled={saving}>
              {saving ? "Saving…" : "Confirm Reschedule"}
            </PrimaryButton>
          </>
        }
      >
        <div className="space-y-4 p-6">
          <div>
            <label className={labelClass}>New Date</label>
            <input
              type="date"
              value={newDate}
              onChange={(event) => setNewDate(event.target.value)}
              className={inputClass}
            />
          </div>
          <div>
            <label className={labelClass}>Available Time Slot</label>
            <select
              value={newTime}
              onChange={(event) => setNewTime(event.target.value)}
              className={inputClass}
            >
              {slots.length === 0 ? <option value="">No slots available</option> : null}
              {slots.map((slot) => (
                <option key={slot} value={slot}>
                  {formatTime12Hour(slot)}
                </option>
              ))}
            </select>
          </div>
        </div>
      </Modal>
    </div>
  );
}
