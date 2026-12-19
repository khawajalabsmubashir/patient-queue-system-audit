import { useEffect, useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { MapPin, Plus, SlidersHorizontal, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { ClinicalLoading, invalidateClinicalCache, useClinicalData } from "@/components/clinical";
import { formatTime12h } from "@/domain/date-format";
import { useAuth } from "@/providers/auth-provider";
import { friendlyError } from "@/services/errors";
import type { ManagedClinic } from "@/types/local";

export const Route = createFileRoute("/admin/clinics")({ component: ClinicsAndSchedule });

const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const DISPLAY_DAY_ORDER = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

type AvailabilityWindow = { weekday: number; startTime: string; endTime: string };
type ClinicScheduleInfo = {
  windows: AvailabilityWindow[];
  slotMinutes: number;
};

function countSlots(startTime: string, endTime: string, durationMins: number): number {
  const [sh, sm] = startTime.split(":").map(Number);
  const [eh, em] = endTime.split(":").map(Number);
  if (sh === undefined || sm === undefined || eh === undefined || em === undefined) return 0;
  const start = sh * 60 + sm;
  const end = eh * 60 + em;
  if (end <= start || durationMins <= 0) return 0;
  return Math.floor((end - start) / durationMins);
}

function ClinicsAndSchedule() {
  const { profile } = useAuth();
  const clinicsRemote = useClinicalData<ManagedClinic[]>("/admin/clinics");
  const [schedules, setSchedules] = useState<Record<string, ClinicScheduleInfo>>({});

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingClinic, setEditingClinic] = useState<ManagedClinic | null>(null);
  const [name, setName] = useState("");
  const [fee, setFee] = useState("2500");
  const [location, setLocation] = useState("");
  const [selectedDays, setSelectedDays] = useState<string[]>(["Mon", "Wed", "Fri"]);
  const [startTime, setStartTime] = useState("09:00");
  const [endTime, setEndTime] = useState("13:00");
  const [slotDuration, setSlotDuration] = useState("20");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [deletingClinic, setDeletingClinic] = useState<ManagedClinic | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [scheduleVersion, setScheduleVersion] = useState(0);

  useEffect(() => {
    if (!modalOpen && !deletingClinic) return;
    const root = document.documentElement;
    const prevOverflow = document.body.style.overflow;
    root.classList.add("dialog-scroll-locked");
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
      if (!root.getAttribute("data-modal-lock-count")) {
        root.classList.remove("dialog-scroll-locked");
      }
    };
  }, [modalOpen, deletingClinic]);

  const handleDeleteClinic = async () => {
    if (!deletingClinic) return;
    setDeleteBusy(true);
    try {
      try {
        await api(`/admin/clinics/${encodeURIComponent(deletingClinic.id)}`, {
          method: "DELETE",
        });
      } catch {
        // Fallback archive if clinic has existing visits/appointments
        await api(`/admin/clinics/${encodeURIComponent(deletingClinic.id)}?archive=1`, {
          method: "DELETE",
        });
      }
      toast.success(`${deletingClinic.name} deleted`);
      setDeletingClinic(null);
      invalidateClinicalCache("/admin/clinics");
      clinicsRemote.reload();
      setScheduleVersion((v) => v + 1);
      window.dispatchEvent(new Event("queuecare:clinics"));
      window.dispatchEvent(new Event("queuecare:updated"));
      try {
        const bc = new BroadcastChannel("queuecare-sync");
        bc.postMessage("clinics");
        bc.close();
      } catch { }
    } catch (err) {
      toast.error(friendlyError(err));
    } finally {
      setDeleteBusy(false);
    }
  };

  const clinics = useMemo(
    () => (clinicsRemote.data ?? []).filter((c) => c.active !== false),
    [clinicsRemote.data],
  );
  const activeClinicIdsKey = useMemo(() => clinics.map((c) => c.id).join(","), [clinics]);

  useEffect(() => {
    const clinicIds = activeClinicIdsKey ? activeClinicIdsKey.split(",") : [];
    if (!clinicIds.length) {
      setSchedules({});
      return;
    }
    let cancelled = false;
    const emptySchedule: ClinicScheduleInfo = { windows: [], slotMinutes: 20 };
    void Promise.all(
      clinicIds.map(async (clinicId) => {
        try {
          const data = await api<ClinicScheduleInfo>(
            `/admin/doctor-availability?clinicId=${encodeURIComponent(clinicId)}`,
          );
          return [clinicId, data] as const;
        } catch {
          return [clinicId, emptySchedule] as const;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      const map: Record<string, ClinicScheduleInfo> = {};
      for (const [id, info] of entries) map[id] = info;
      setSchedules(map);
    });
    return () => {
      cancelled = true;
    };
  }, [activeClinicIdsKey, scheduleVersion]);

  const openModal = (clinic?: ManagedClinic) => {
    setError("");
    if (clinic) {
      const sched = schedules[clinic.id];
      const daysFromWindows = Array.from(
        new Set(
          (sched?.windows ?? []).map((w) => DAY_LABELS[w.weekday] ?? "Mon"),
        ),
      );
      setEditingClinic(clinic);
      setName(clinic.name);
      setFee(String(clinic.consultationFee ?? 2500));
      setLocation(clinic.address || [clinic.area, clinic.city].filter(Boolean).join(", "));
      setSelectedDays(daysFromWindows.length ? daysFromWindows : ["Mon", "Wed", "Fri"]);
      setStartTime(sched?.windows[0]?.startTime || clinic.openingTime || "09:00");
      setEndTime(sched?.windows[0]?.endTime || clinic.closingTime || "13:00");
      setSlotDuration(String(sched?.slotMinutes || 20));
    } else {
      setEditingClinic(null);
      setName("");
      setFee("2500");
      setLocation("");
      setSelectedDays(["Mon", "Wed", "Fri"]);
      setStartTime("10:00");
      setEndTime("14:00");
      setSlotDuration("20");
    }
    setModalOpen(true);
  };

  const toggleDay = (day: string) => {
    setSelectedDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day],
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (selectedDays.length === 0) {
      setError("Select at least one working day.");
      return;
    }
    if (startTime >= endTime) {
      setError("End time must be after start time.");
      return;
    }
    setBusy(true);
    try {
      const cleanName = name.trim();
      const cleanLocation = location.trim();
      const parts = cleanLocation.split(",").map((s) => s.trim()).filter(Boolean);
      const city = editingClinic?.city || parts[parts.length - 1] || "Karachi";
      const area = editingClinic?.area || (parts.length > 1 ? parts[0] : "") || "";

      const clinicPayload = {
        city,
        area,
        name: cleanName,
        publicName: editingClinic?.publicDisplayName || cleanName,
        address: cleanLocation,
        phone: editingClinic?.phone || profile?.phone || "03000000000",
        department: editingClinic?.department || "General",
        doctor: editingClinic?.doctorName || profile?.fullName || "Doctor",
        opening: startTime,
        closing: endTime,
        showNext: editingClinic?.publicDisplayShowNext ?? true,
        active: true,
        consultationFee: Number(fee) || 0,
      };

      const saved = editingClinic
        ? await api<ManagedClinic>(`/admin/clinics/${encodeURIComponent(editingClinic.id)}`, {
          method: "PUT",
          body: clinicPayload,
        })
        : await api<ManagedClinic>("/admin/clinics", {
          method: "POST",
          body: clinicPayload,
        });

      const windows: AvailabilityWindow[] = selectedDays.map((d) => ({
        weekday: DAY_LABELS.indexOf(d as (typeof DAY_LABELS)[number]),
        startTime,
        endTime,
      }));

      await api(`/admin/doctor-availability?clinicId=${encodeURIComponent(saved.id)}`, {
        method: "PUT",
        body: {
          slotMinutes: Number(slotDuration) || 20,
          windows,
        },
      });

      toast.success(editingClinic ? "Clinic schedule updated" : "New clinic added");
      setModalOpen(false);
      invalidateClinicalCache("/admin/clinics");
      clinicsRemote.reload();
      setScheduleVersion((v) => v + 1);
      window.dispatchEvent(new Event("queuecare:clinics"));
      window.dispatchEvent(new Event("queuecare:updated"));
      try {
        const bc = new BroadcastChannel("queuecare-sync");
        bc.postMessage("clinics");
        bc.close();
      } catch { }
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  };

  if (!clinicsRemote.data) {
    return (
      <ClinicalLoading
        error={clinicsRemote.error}
        retry={clinicsRemote.reload}
        label="Loading clinics & schedules…"
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900 tracking-tight">
            Clinics &amp; Availability
          </h2>
          <p className="text-sm font-medium text-slate-600 mt-1">
            Configure working days, 12-hour time slots, and consultation fees in PKR.
          </p>
        </div>
        <button
          type="button"
          onClick={() => openModal()}
          className="inline-flex w-full sm:w-auto items-center justify-center gap-2 bg-teal-600 hover:bg-teal-700 text-white text-sm font-semibold px-4 py-2.5 rounded-xl shadow-xs transition"
        >
          <Plus className="w-4 h-4" />
          <span>Add New Clinic</span>
        </button>
      </div>

      {clinics.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200/80 p-8 text-center">
          <p className="text-sm text-slate-500">
            No clinics configured yet. Click &ldquo;Add New Clinic&rdquo; to set up your first practice location.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {clinics.map((clinic) => {
            const sched = schedules[clinic.id];
            const daysList = Array.from(
              new Set(
                (sched?.windows ?? []).map((w) => DAY_LABELS[w.weekday] ?? "Mon"),
              ),
            ).sort(
              (a, b) =>
                DISPLAY_DAY_ORDER.indexOf(a as (typeof DISPLAY_DAY_ORDER)[number]) -
                DISPLAY_DAY_ORDER.indexOf(b as (typeof DISPLAY_DAY_ORDER)[number]),
            );
            const start = sched?.windows[0]?.startTime || clinic.openingTime;
            const end = sched?.windows[0]?.endTime || clinic.closingTime;
            const slotMins = sched?.slotMinutes || 20;
            const totalSlots = countSlots(start, end, slotMins);
            const feeValue = clinic.consultationFee ?? 0;

            return (
              <div
                key={clinic.id}
                className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-6 flex flex-col justify-between gap-4"
              >
                <div>
                  <div>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <h3 className="min-w-0 flex-1 font-bold text-slate-900 text-lg leading-snug">
                        {clinic.name}
                      </h3>
                      <span className="text-xs font-bold text-teal-700 bg-teal-50 px-3 py-1 rounded-xl border border-teal-100 shrink-0">
                        PKR {feeValue.toLocaleString()}
                      </span>
                    </div>
                    <p className="mt-1.5 w-full text-xs font-medium text-slate-600 leading-relaxed flex items-start gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-0.5" />
                      <span className="min-w-0 flex-1 break-words">
                        {clinic.address || [clinic.area, clinic.city].filter(Boolean).join(", ")}
                      </span>
                    </p>
                  </div>

                  <div className="mt-4 rounded-xl bg-teal-50/70 border border-teal-100/80 px-4 py-3.5 space-y-2.5 text-xs">
                    <div className="flex items-start justify-between gap-4">
                      <span className="font-medium text-slate-600 shrink-0">Working Days</span>
                      <span className="font-semibold text-slate-800 text-right">
                        {daysList.length ? daysList.join(", ") : "Not configured"}
                      </span>
                    </div>
                    <div className="flex items-start justify-between gap-4">
                      <span className="font-medium text-slate-600 shrink-0">Timings</span>
                      <span className="font-semibold text-slate-800 text-right tabular-nums">
                        {formatTime12h(start)} – {formatTime12h(end)}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="pt-2 flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setDeletingClinic(clinic)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200/70 rounded-xl transition"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Clinic</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openModal(clinic)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl transition"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    <span>Edit Schedule</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Delete Clinic Confirmation Modal */}
      {deletingClinic && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4 overscroll-contain">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-xl border border-slate-200 overflow-hidden p-5 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-bold text-slate-900 text-lg">Delete Clinic?</h3>
                <p className="text-xs font-medium text-slate-600 mt-1 leading-relaxed">
                  Are you sure you want to remove{" "}
                  <span className="font-semibold text-slate-900">{deletingClinic.name}</span> from
                  your active clinics?
                </p>
              </div>
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => setDeletingClinic(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="pt-1 flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => setDeletingClinic(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => void handleDeleteClinic()}
                className="px-4 py-2 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 disabled:opacity-50 rounded-xl shadow-xs transition"
              >
                {deleteBusy ? "Deleting…" : "Yes, Delete Clinic"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add / Edit Clinic & Schedule Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4 overscroll-contain">
          <div className="bg-white rounded-2xl max-w-lg w-full shadow-xl border border-slate-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="font-bold text-slate-900 text-lg">
                {editingClinic ? "Edit Clinic Schedule" : "Add New Clinic"}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSave} className="p-6 space-y-4 max-h-[82vh] overflow-y-auto overscroll-contain">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Clinic Name
                  </label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full px-3.5 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:border-teal-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Consultation Fee (PKR)
                  </label>
                  <input
                    type="number"
                    min={0}
                    step={100}
                    required
                    value={fee}
                    onChange={(e) => setFee(e.target.value)}
                    className="w-full px-3.5 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:border-teal-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Location</label>
                <input
                  type="text"
                  required
                  placeholder="e.g., Block 4, Clifton, Karachi"
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  className="w-full px-3.5 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:border-teal-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Working Days
                </label>
                <div className="flex flex-wrap gap-2">
                  {DISPLAY_DAY_ORDER.map((day) => {
                    const active = selectedDays.includes(day);
                    return (
                      <button
                        key={day}
                        type="button"
                        onClick={() => toggleDay(day)}
                        className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition ${active
                            ? "bg-teal-600 text-white border-teal-600"
                            : "border-slate-200 text-slate-600 hover:bg-slate-50"
                          }`}
                      >
                        {day}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Start Time
                  </label>
                  <input
                    type="time"
                    required
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                    className="h-10 w-full px-3.5 bg-slate-50/70 border border-slate-200 rounded-xl text-sm font-medium text-slate-800 shadow-2xs transition hover:border-slate-300 focus:bg-white focus:outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-500/15"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    End Time
                  </label>
                  <input
                    type="time"
                    required
                    value={endTime}
                    onChange={(e) => setEndTime(e.target.value)}
                    className="h-10 w-full px-3.5 bg-slate-50/70 border border-slate-200 rounded-xl text-sm font-medium text-slate-800 shadow-2xs transition hover:border-slate-300 focus:bg-white focus:outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-500/15"
                  />
                </div>
              </div>

              {error && <p className="text-xs text-rose-600">{error}</p>}

              <div className="pt-2 flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 text-xs font-semibold text-white bg-teal-600 hover:bg-teal-700 disabled:opacity-50 rounded-xl shadow-xs transition"
                >
                  {busy ? "Saving…" : "Save Clinic"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
