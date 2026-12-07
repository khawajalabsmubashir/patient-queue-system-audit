import { useState } from "react";
import { MapPin, Plus, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { usePanel } from "../panel-context";
import { Modal, PrimaryButton, SecondaryButton, inputClass, labelClass } from "../panel-ui";
import { ALL_DAYS, formatTime12Hour, generateTimeSlots } from "../helpers";
import type { PanelClinic } from "../types";

type ClinicForm = {
  id: string;
  name: string;
  fee: string;
  location: string;
  days: string[];
  startTime: string;
  endTime: string;
  slotDuration: string;
};

const emptyForm: ClinicForm = {
  id: "",
  name: "",
  fee: "2500",
  location: "",
  days: ["Mon", "Wed", "Fri"],
  startTime: "10:00",
  endTime: "14:00",
  slotDuration: "20",
};

export function ClinicsView() {
  const { clinics, reloadClinics, reloadOverview, reportError } = usePanel();
  const [form, setForm] = useState<ClinicForm | null>(null);
  const [saving, setSaving] = useState(false);

  function openModal(clinic?: PanelClinic) {
    setForm(
      clinic
        ? {
            id: clinic.id,
            name: clinic.name,
            fee: String(clinic.fee),
            location: clinic.location,
            days: clinic.days.length ? clinic.days : ["Mon"],
            startTime: clinic.startTime,
            endTime: clinic.endTime,
            slotDuration: String(clinic.slotDuration),
          }
        : { ...emptyForm, days: [...emptyForm.days] },
    );
  }

  function toggleDay(day: string) {
    setForm((prev) =>
      prev
        ? {
            ...prev,
            days: prev.days.includes(day)
              ? prev.days.filter((d) => d !== day)
              : [...prev.days, day],
          }
        : prev,
    );
  }

  async function save() {
    if (!form) return;
    if (!form.name.trim()) {
      toast.error("Enter a clinic name.");
      return;
    }
    if (form.days.length === 0) {
      toast.error("Select at least one working day.");
      return;
    }
    if (form.startTime >= form.endTime) {
      toast.error("End time must be after start time.");
      return;
    }
    setSaving(true);
    try {
      const body = {
        name: form.name.trim(),
        fee: Number(form.fee) || 0,
        location: form.location.trim(),
        days: form.days,
        startTime: form.startTime,
        endTime: form.endTime,
        slotDuration: Number(form.slotDuration) || 20,
      };
      await api(form.id ? `/panel/clinics/${form.id}` : "/panel/clinics", {
        method: form.id ? "PUT" : "POST",
        body,
      });
      toast.success(form.id ? "Clinic schedule updated" : "New clinic added");
      setForm(null);
      await Promise.all([reloadClinics(), reloadOverview()]);
    } catch (error) {
      reportError(error, "Unable to save this clinic.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fade-in space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Clinics &amp; Availability
          </h2>
          <p className="mt-0.5 text-sm text-slate-500">
            Configure working days, 12-hour time slots, and consultation fees in PKR.
          </p>
        </div>
        <button
          type="button"
          onClick={() => openModal()}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition hover:bg-brand-700"
        >
          <Plus className="h-4 w-4" />
          <span>Add New Clinic</span>
        </button>
      </div>

      {clinics.length === 0 ? (
        <p className="rounded-2xl border border-slate-200/80 bg-white p-6 text-sm text-slate-500 shadow-2xs">
          No clinics configured yet. Add your first clinic to start scheduling appointments.
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          {clinics.map((clinic) => {
            const slots = generateTimeSlots(clinic.startTime, clinic.endTime, clinic.slotDuration);
            return (
              <div
                key={clinic.id}
                className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="font-display text-lg font-bold text-slate-900">{clinic.name}</h3>
                      <p className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500">
                        <MapPin className="h-3.5 w-3.5 text-slate-400" />
                        <span>{clinic.location || "No location set"}</span>
                      </p>
                    </div>
                    <span className="shrink-0 rounded-xl border border-brand-100 bg-brand-50 px-3 py-1 text-xs font-bold text-brand-700">
                      PKR {clinic.fee.toLocaleString()}
                    </span>
                  </div>

                  <div className="mt-4 space-y-2.5 border-t border-slate-100 pt-4 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500">Working Days</span>
                      <span className="font-semibold text-slate-800">
                        {clinic.days.length ? clinic.days.join(", ") : "—"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500">Timings</span>
                      <span className="font-semibold text-slate-800">
                        {formatTime12Hour(clinic.startTime)} – {formatTime12Hour(clinic.endTime)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500">Slot Duration</span>
                      <span className="font-semibold text-slate-800">
                        {clinic.slotDuration} mins ({slots.length} slots/day)
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex justify-end pt-2">
                  <button
                    type="button"
                    onClick={() => openModal(clinic)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-slate-100 px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-200"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    <span>Edit Schedule</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Modal
        open={Boolean(form)}
        onClose={() => setForm(null)}
        size="lg"
        title={form?.id ? "Edit Clinic Schedule" : "Add New Clinic"}
        footer={
          <>
            <SecondaryButton onClick={() => setForm(null)}>Cancel</SecondaryButton>
            <PrimaryButton onClick={save} disabled={saving}>
              {saving ? "Saving…" : "Save Clinic"}
            </PrimaryButton>
          </>
        }
      >
        {form ? (
          <div className="max-h-[70vh] space-y-4 overflow-y-auto p-6">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className={labelClass}>Clinic Name</label>
                <input
                  type="text"
                  value={form.name}
                  onChange={(event) => setForm({ ...form, name: event.target.value })}
                  className={inputClass}
                />
              </div>
              <div>
                <label className={labelClass}>Consultation Fee (PKR)</label>
                <input
                  type="number"
                  min={0}
                  step={100}
                  value={form.fee}
                  onChange={(event) => setForm({ ...form, fee: event.target.value })}
                  className={inputClass}
                />
              </div>
            </div>
            <div>
              <label className={labelClass}>Location</label>
              <input
                type="text"
                value={form.location}
                onChange={(event) => setForm({ ...form, location: event.target.value })}
                className={inputClass}
              />
            </div>
            <div>
              <label className={labelClass}>Working Days</label>
              <div className="flex flex-wrap gap-2">
                {ALL_DAYS.map((day) => {
                  const active = form.days.includes(day);
                  return (
                    <label key={day} className="cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={active}
                        onChange={() => toggleDay(day)}
                        className="peer sr-only"
                      />
                      <span className="inline-block rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 transition peer-checked:border-brand-600 peer-checked:bg-brand-600 peer-checked:text-white">
                        {day}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className={labelClass}>Start Time</label>
                <input
                  type="time"
                  value={form.startTime}
                  onChange={(event) => setForm({ ...form, startTime: event.target.value })}
                  className={inputClass}
                />
              </div>
              <div>
                <label className={labelClass}>End Time</label>
                <input
                  type="time"
                  value={form.endTime}
                  onChange={(event) => setForm({ ...form, endTime: event.target.value })}
                  className={inputClass}
                />
              </div>
              <div>
                <label className={labelClass}>Slot (Mins)</label>
                <select
                  value={form.slotDuration}
                  onChange={(event) => setForm({ ...form, slotDuration: event.target.value })}
                  className={inputClass}
                >
                  <option value="15">15 mins</option>
                  <option value="20">20 mins</option>
                  <option value="30">30 mins</option>
                  <option value="45">45 mins</option>
                </select>
              </div>
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
