import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { MapPin, Plus, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { ClinicalLoading, invalidateClinicalCache, useClinicalData } from "@/components/clinical";
import { SelectField } from "@/components/form-controls";
import { Btn, Field, PageHeader } from "@/components/qc";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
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

  const clinics = (clinicsRemote.data ?? []).filter((c) => c.active !== false);

  useEffect(() => {
    if (!clinics.length) return;
    let cancelled = false;
    void Promise.all(
      clinics.map(async (c) => {
        try {
          const data = await api<ClinicScheduleInfo>(
            `/admin/doctor-availability?clinicId=${encodeURIComponent(c.id)}`,
          );
          return [c.id, data] as const;
        } catch {
          return [c.id, { windows: [], slotMinutes: 20 }] as const;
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
  }, [clinicsRemote.data]);

  const openModal = (clinic?: ManagedClinic) => {
    setError("");
    if (clinic) {
      const sched = schedules[clinic.id];
      const daysFromWindows = Array.from(
        new Set((sched?.windows ?? []).map((w) => DAY_LABELS[w.weekday] ?? "Mon")),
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
      const parts = cleanLocation
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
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
      window.dispatchEvent(new Event("queuecare:clinics"));
      window.dispatchEvent(new Event("queuecare:updated"));
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  };

  if (!clinicsRemote.data) {
    return <ClinicalLoading error={clinicsRemote.error} retry={clinicsRemote.reload} />;
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Clinics & Availability"
        sub="Configure working days, 12-hour time slots, and consultation fees in PKR."
        right={
          <Btn onClick={() => openModal()} className="w-full sm:w-auto">
            <Plus className="size-4" aria-hidden="true" />
            <span>Add New Clinic</span>
          </Btn>
        }
      />

      {clinics.length === 0 ? (
        <div className="surface p-8 text-center">
          <p className="text-sm font-medium text-foreground/75">
            No clinics configured yet. Click &ldquo;Add New Clinic&rdquo; to set up your first practice location.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          {clinics.map((clinic) => {
            const sched = schedules[clinic.id];
            const daysList = Array.from(
              new Set((sched?.windows ?? []).map((w) => DAY_LABELS[w.weekday] ?? "Mon")),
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
                className="surface flex flex-col justify-between gap-4 p-5 sm:p-6"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2 className="text-lg font-bold text-foreground">{clinic.name}</h2>
                      <p className="mt-1 flex items-center gap-1.5 text-xs font-medium text-foreground/75 sm:text-sm">
                        <MapPin className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                        <span className="truncate">
                          {clinic.address || [clinic.area, clinic.city].filter(Boolean).join(", ")}
                        </span>
                      </p>
                    </div>
                    <span className="shrink-0 rounded-xl border border-primary/20 bg-primary-soft px-3 py-1 text-xs font-bold text-primary">
                      PKR {feeValue.toLocaleString()}
                    </span>
                  </div>

                  <div className="mt-4 space-y-2.5 border-t border-border pt-4 text-xs sm:text-sm">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-foreground/75">Working Days</span>
                      <span className="font-semibold text-foreground">
                        {daysList.length ? daysList.join(", ") : "Not configured"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-foreground/75">Timings</span>
                      <span className="font-semibold text-foreground">
                        {formatTime12h(start)} – {formatTime12h(end)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-foreground/75">Slot Duration</span>
                      <span className="font-semibold text-foreground">
                        {slotMins} mins ({totalSlots} slots/day)
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex justify-end pt-2">
                  <Btn type="button" variant="secondary" onClick={() => openModal(clinic)}>
                    <SlidersHorizontal className="size-3.5" aria-hidden="true" />
                    <span>Edit Schedule</span>
                  </Btn>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Add / Edit Clinic & Schedule Dialog */}
      <Dialog
        open={modalOpen}
        onOpenChange={(open) => {
          if (!open && !busy) setModalOpen(false);
        }}
      >
        <DialogContent className="max-h-[90dvh] rounded-2xl">
          <div className="border-b border-border pb-3 pr-8">
            <DialogTitle className="text-lg font-bold sm:text-xl">
              {editingClinic ? "Edit Clinic Schedule" : "Add New Clinic"}
            </DialogTitle>
            <DialogDescription className="mt-0.5 text-xs font-medium text-foreground/75 sm:text-sm">
              Set clinic location, consultation fee, working days, and slot duration.
            </DialogDescription>
          </div>

          <form onSubmit={handleSave} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field
                label="Clinic Name *"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <Field
                label="Consultation Fee (PKR) *"
                type="number"
                min={0}
                step={100}
                required
                value={fee}
                onChange={(e) => setFee(e.target.value)}
              />
            </div>

            <Field
              label="Location *"
              required
              placeholder="e.g., Block 4, Clifton, Karachi"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
            />

            <div>
              <span className="mb-1.5 block text-sm font-medium">Working Days *</span>
              <div className="flex flex-wrap gap-2">
                {DISPLAY_DAY_ORDER.map((day) => {
                  const active = selectedDays.includes(day);
                  return (
                    <button
                      key={day}
                      type="button"
                      onClick={() => toggleDay(day)}
                      className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                        active
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-card text-foreground hover:bg-muted"
                      }`}
                    >
                      {day}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Field
                label="Start Time *"
                type="time"
                required
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
              />
              <Field
                label="End Time *"
                type="time"
                required
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
              />
              <div className="block">
                <label className="mb-1.5 block text-sm font-medium">Slot (Mins)</label>
                <SelectField
                  value={slotDuration}
                  onChange={(e) => setSlotDuration(e.target.value)}
                  className="h-11 w-full rounded-lg border border-input bg-card px-3 text-sm"
                >
                  <option value="15">15 mins</option>
                  <option value="20">20 mins</option>
                  <option value="30">30 mins</option>
                  <option value="45">45 mins</option>
                </SelectField>
              </div>
            </div>

            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Btn
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => setModalOpen(false)}
              >
                Cancel
              </Btn>
              <Btn type="submit" disabled={busy}>
                {busy ? "Saving…" : "Save Clinic"}
              </Btn>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
