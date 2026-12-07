import { randomUUID } from "node:crypto";
import { z } from "zod";
import { atomic, one, many, type Database, type UserRow } from "../db/database.ts";
import { ApiError } from "../middleware/auth.ts";
import { audit, notification, stamp } from "./operations.ts";
import { startVisit, saveVisit, patientRecord } from "./clinical.ts";
import { ensureAppointmentQueue } from "./appointment-tokens.ts";
import { validateSlot } from "./final.ts";
import { rememberSlot } from "./availability.ts";
import { clinicDayKey } from "../../src/domain/queue.js";
import { validatePersonName, validatePhoneNumber } from "../../src/domain/input-validation.ts";

type Row = Record<string, unknown>;
const s = (r: Row, k: string) => (r[k] == null ? "" : String(r[k]));
const num = (r: Row, k: string) => Number(r[k] ?? 0);

const SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const WEEKDAY_OF: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 0 };
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const monthKey = z.string().regex(/^\d{4}-\d{2}$/);

/** Clinic-local (Karachi) calendar day for any stored timestamp. */
function day(value: unknown): string {
  const raw = String(value ?? "");
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const d = new Date(raw);
  return isNaN(+d) ? raw.slice(0, 10) : clinicDayKey(d);
}
/** Mon=0 … Sat=5; Sunday returns null. */
function monSatIndex(date: string): number | null {
  const d = new Date(date + "T12:00:00Z");
  if (isNaN(+d)) return null;
  const idx = (d.getUTCDay() + 6) % 7;
  return idx <= 5 ? idx : null;
}
function genderAge(gender: string, dob: string): string {
  const g = gender ? gender.charAt(0).toUpperCase() + gender.slice(1) : "";
  let age = "";
  if (dob) {
    const d = new Date(dob + "T12:00:00Z");
    if (!isNaN(+d)) {
      const now = new Date(clinicDayKey() + "T12:00:00Z");
      let years = now.getUTCFullYear() - d.getUTCFullYear();
      const months = now.getUTCMonth() - d.getUTCMonth();
      if (months < 0 || (months === 0 && now.getUTCDate() < d.getUTCDate())) years--;
      if (years >= 0) age = String(years);
    }
  }
  return [g, age].filter(Boolean).join(" · ");
}
function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0] ?? "")
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

export interface PanelClinic {
  id: string;
  name: string;
  location: string;
  fee: number;
  days: string[];
  startTime: string;
  endTime: string;
  slotDuration: number;
}

export async function panelClinics(db: Database): Promise<PanelClinic[]> {
  const [rows, windows] = await Promise.all([
    many<Row>(
      db,
      "SELECT c.id,c.name,c.display_name,c.address,COALESCE(c.consultation_fee,0) fee,COALESCE(b.slot_minutes,15) slot_minutes FROM clinics c LEFT JOIN clinic_branding b ON b.clinic_id=c.id ORDER BY c.name",
    ),
    many<Row>(
      db,
      "SELECT clinic_id,weekday,start_time,end_time FROM doctor_availability ORDER BY clinic_id,weekday,start_time",
    ),
  ]);
  const byClinic = new Map<string, Row[]>();
  for (const w of windows) {
    const id = s(w, "clinic_id");
    const list = byClinic.get(id);
    if (list) list.push(w);
    else byClinic.set(id, [w]);
  }
  return rows.map((c) => {
    const id = s(c, "id");
    const wins = byClinic.get(id) ?? [];
    const days = new Set(wins.map((w) => SHORT[(Number(w["weekday"]) + 6) % 7]!));
    const starts = wins.map((w) => s(w, "start_time"));
    const ends = wins.map((w) => s(w, "end_time"));
    return {
      id,
      name: s(c, "name") || s(c, "display_name"),
      location: s(c, "address"),
      fee: num(c, "fee"),
      days: SHORT.filter((d) => days.has(d)),
      startTime: starts.length ? starts.reduce((a, b) => (a < b ? a : b)) : "09:00",
      endTime: ends.length ? ends.reduce((a, b) => (a > b ? a : b)) : "17:00",
      slotDuration: num(c, "slot_minutes") || 15,
    };
  });
}

function mapAppointment(r: Row) {
  const raw = s(r, "status");
  const rescheduled = Number(r["rescheduled"]) === 1;
  const status =
    raw === "completed"
      ? "Completed"
      : raw === "cancelled"
        ? "Cancelled"
        : rescheduled
          ? "Rescheduled"
          : "Scheduled";
  const at = s(r, "scheduled_at");
  return {
    id: s(r, "id"),
    patientId: s(r, "patient_id"),
    patientName: s(r, "patient_name"),
    patientPhone: s(r, "patient_phone"),
    genderAge: genderAge(s(r, "gender"), s(r, "date_of_birth")),
    clinicId: s(r, "clinic_id"),
    clinicName: s(r, "clinic_name"),
    date: at.slice(0, 10),
    time: at.slice(11, 16),
    scheduledAt: at,
    reason: s(r, "reason"),
    status,
  };
}

export async function panelOverview(db: Database, userId: string) {
  const today = clinicDayKey();
  const [rows, clinics, doctor] = await Promise.all([
    many<Row>(
      db,
      "SELECT a.id,a.patient_id,u.full_name patient_name,u.phone patient_phone,p.gender,p.date_of_birth,a.clinic_id,c.name clinic_name,a.scheduled_at,a.status,a.rescheduled,a.reason FROM appointments a JOIN users u ON u.id=a.patient_id JOIN clinics c ON c.id=a.clinic_id LEFT JOIN patient_profiles p ON p.user_id=a.patient_id ORDER BY a.scheduled_at",
    ),
    panelClinics(db),
    panelProfile(db, userId),
  ]);
  const all = rows.map(mapAppointment);
  const todayAppointments = all.filter((a) => a.date === today);
  const maxTotal = Math.max(1, ...clinics.map((c) => all.filter((a) => a.clinicId === c.id).length));
  return {
    today,
    doctor,
    todayCount: todayAppointments.length,
    totalAppointments: all.length,
    clinics: clinics.map((c) => ({
      ...c,
      todayCount: todayAppointments.filter((a) => a.clinicId === c.id).length,
      totalCount: all.filter((a) => a.clinicId === c.id).length,
      pct: Math.round((all.filter((a) => a.clinicId === c.id).length / maxTotal) * 100),
    })),
    appointments: todayAppointments,
  };
}

export async function panelPatients(db: Database) {
  const [patients, encounters, documents, conditions, rxCounts] = await Promise.all([
    many<Row>(
      db,
      "SELECT u.id,u.full_name name,u.phone,p.gender,p.date_of_birth,p.address FROM users u LEFT JOIN patient_profiles p ON p.user_id=u.id WHERE u.role='patient' AND NOT EXISTS(SELECT 1 FROM staff_profiles sp WHERE sp.user_id=u.id) ORDER BY u.full_name LIMIT 500",
    ),
    many<Row>(
      db,
      "SELECT e.patient_id,e.diagnosis,e.reason_for_visit,e.chief_complaint,c.name clinic_name,e.visit_at FROM encounters e JOIN clinics c ON c.id=e.clinic_id ORDER BY e.visit_at DESC",
    ),
    many<Row>(db, "SELECT patient_id,title FROM patient_documents"),
    many<Row>(
      db,
      "SELECT pc.patient_id,co.name FROM patient_conditions pc JOIN conditions co ON co.id=pc.condition_id",
    ),
    many<Row>(
      db,
      "SELECT e.patient_id,COUNT(*) total FROM prescriptions p JOIN encounters e ON e.id=p.encounter_id GROUP BY e.patient_id",
    ),
  ]);
  const diagnoses = new Map<string, Set<string>>();
  const reasons = new Map<string, Set<string>>();
  const lastClinic = new Map<string, string>();
  const lastVisit = new Map<string, string>();
  for (const e of encounters) {
    const id = s(e, "patient_id");
    const add = (map: Map<string, Set<string>>, value: string) => {
      const set = map.get(id) ?? new Set<string>();
      if (value) set.add(value);
      map.set(id, set);
    };
    add(diagnoses, s(e, "diagnosis"));
    add(diagnoses, s(e, "chief_complaint"));
    add(reasons, s(e, "reason_for_visit"));
    if (!lastClinic.has(id)) lastClinic.set(id, s(e, "clinic_name"));
    if (!lastVisit.has(id)) lastVisit.set(id, day(s(e, "visit_at")));
  }
  const reportTitles = new Map<string, Set<string>>();
  for (const d of documents) {
    const id = s(d, "patient_id");
    const set = reportTitles.get(id) ?? new Set<string>();
    set.add(s(d, "title"));
    reportTitles.set(id, set);
  }
  const conditionNames = new Map<string, Set<string>>();
  for (const c of conditions) {
    const id = s(c, "patient_id");
    const set = conditionNames.get(id) ?? new Set<string>();
    set.add(s(c, "name"));
    conditionNames.set(id, set);
  }
  const rx = new Map(rxCounts.map((r) => [s(r, "patient_id"), num(r, "total")]));
  return patients.map((p) => {
    const id = s(p, "id");
    const count = rx.get(id) ?? 0;
    return {
      id,
      name: s(p, "name"),
      phone: s(p, "phone"),
      genderAge: genderAge(s(p, "gender"), s(p, "date_of_birth")),
      address: s(p, "address"),
      clinicName: lastClinic.get(id) ?? "",
      lastVisit: lastVisit.get(id) ?? "",
      rxCount: count,
      status: count ? "Active" : "New",
      diagnoses: [...(diagnoses.get(id) ?? [])],
      reasons: [...(reasons.get(id) ?? [])],
      reportTitles: [...(reportTitles.get(id) ?? [])],
      conditionNames: [...(conditionNames.get(id) ?? [])],
    };
  });
}

export async function panelPatientDetail(db: Database, id: string) {
  const [record, reports, appointment] = await Promise.all([
    patientRecord(db, id),
    many<Row>(
      db,
      "SELECT d.id,d.title,d.created_at,d.document_type,d.mime_type,u.full_name uploaded_by FROM patient_documents d JOIN users u ON u.id=d.uploaded_by WHERE d.patient_id=? ORDER BY d.created_at DESC",
      id,
    ),
    one<Row>(
      db,
      "SELECT a.id,a.clinic_id,c.name clinic_name,a.scheduled_at,a.reason FROM appointments a JOIN clinics c ON c.id=a.clinic_id WHERE a.patient_id=? AND a.status='scheduled' ORDER BY a.scheduled_at LIMIT 1",
      id,
    ),
  ]);
  const profile = record.profile;
  type LooseVisit = {
    id: string;
    visitAt: string;
    clinicName: string;
    diagnosis?: string | null;
    followUpDate?: string | null;
    followUpInstructions?: string;
    prescription?: {
      instructions?: string;
      items?: { medicine: string; dose: string; frequency: string; duration: string; instructions: string }[];
    };
  };
  const prescriptions = (record.visits as unknown as LooseVisit[])
    .map((v) => ({
      id: v.id,
      date: day(v.visitAt),
      clinicName: v.clinicName,
      diagnosis: v.diagnosis ?? "",
      notes: [
        ...(v.prescription?.items ?? []).map((i) =>
          [i.medicine, i.dose, i.frequency, i.duration, i.instructions].filter(Boolean).join(" — "),
        ),
        v.prescription?.instructions ?? "",
      ]
        .filter(Boolean)
        .join("\n"),
      followUp: v.followUpDate ? day(v.followUpDate) : (v.followUpInstructions ?? ""),
    }))
    .filter((v) => v.diagnosis || v.notes);
  return {
    patient: {
      id: profile.id,
      name: profile.fullName,
      email: profile.email,
      phone: profile.phone,
      genderAge: genderAge(profile.gender, profile.dateOfBirth ?? ""),
      address: profile.address,
      bloodGroup: profile.bloodGroup,
      allergies: profile.allergies,
      chronicConditions: profile.chronicConditions,
      currentMedications: profile.currentMedications,
    },
    prescriptions,
    reports: reports.map((d) => ({
      id: s(d, "id"),
      title: s(d, "title"),
      date: day(s(d, "created_at")),
      uploadedBy: s(d, "uploaded_by"),
      fileType: s(d, "mime_type").includes("pdf") ? "PDF" : "Image",
    })),
    appointment: appointment
      ? {
          id: s(appointment, "id"),
          clinicId: s(appointment, "clinic_id"),
          clinicName: s(appointment, "clinic_name"),
          date: s(appointment, "scheduled_at").slice(0, 10),
          time: s(appointment, "scheduled_at").slice(11, 16),
          reason: s(appointment, "reason"),
        }
      : null,
  };
}

export async function submitPanelPrescription(
  db: Database,
  patientId: string,
  doctorId: string,
  input: unknown,
) {
  const c = z
    .object({
      clinicId: z.string().min(1).max(100),
      appointmentId: z.string().min(1).max(100).optional(),
      diagnosis: z.string().trim().max(2000).default(""),
      notes: z.string().trim().max(4000).default(""),
      followUp: z.string().trim().max(200).default(""),
    })
    .strict()
    .parse(input);
  const items = c.notes
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 20)
    .map((line) => ({
      medicine: line.slice(0, 160),
      dose: "",
      frequency: "",
      duration: "",
      instructions: "",
    }));
  const followUpDate = /^\d{4}-\d{2}-\d{2}$/.test(c.followUp)
    ? c.followUp
    : c.followUp && !isNaN(+new Date(c.followUp))
      ? new Date(c.followUp).toISOString().slice(0, 10)
      : null;
  const record = {
    reasonForVisit: "",
    chiefComplaint: "",
    historyNotes: "",
    examinationNotes: "",
    diagnosis: c.diagnosis,
    releaseDiagnosis: true,
    treatmentPlan: "",
    followUpInstructions: followUpDate ? "" : c.followUp,
    followUpDate,
    privateNotes: "",
    patientSummary: "",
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
    prescription: { instructions: "", items },
  };
  return atomic(db, async () => {
    const visit = await startVisit(db, patientId, doctorId, {
      clinicId: c.clinicId,
      ...(c.appointmentId ? { appointmentId: c.appointmentId } : {}),
    });
    const saved = await saveVisit(db, (visit as { id: string }).id, record, true);
    return { id: (saved as { id: string }).id };
  });
}

export async function attachPanelReport(
  db: Database,
  patientId: string,
  actorId: string,
  input: unknown,
) {
  const c = z
    .object({
      title: z.string().trim().min(1).max(160),
      clinicId: z.string().min(1).max(100).optional(),
      visible: z.boolean().optional(),
    })
    .strict()
    .parse(input);
  const clinic =
    c.clinicId ??
    (await one<{ id: string }>(db, "SELECT id FROM clinics ORDER BY name LIMIT 1"))?.id;
  if (!clinic) throw new ApiError(400, "NO_CLINIC", "Create a clinic before attaching reports.");
  const id = randomUUID();
  const now = stamp();
  await atomic(db, async () => {
    await db
      .prepare(
        "INSERT INTO patient_documents (id,patient_id,clinic_id,visit_id,uploaded_by,document_type,title,description,storage_path,original_filename,mime_type,file_size,patient_visible,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        id,
        patientId,
        clinic,
        null,
        actorId,
        "other",
        c.title,
        "",
        "panel/" + id,
        c.title.slice(0, 120) + ".pdf",
        "application/pdf",
        1,
        c.visible ? 1 : 0,
        "ready",
        now,
        now,
      );
    await audit(db, actorId, "document.attached", "patient", patientId, clinic);
  });
  return { id };
}

export async function reschedulePanelAppointment(
  db: Database,
  id: string,
  actorId: string,
  input: unknown,
) {
  const c = z
    .object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), time: clock })
    .strict()
    .parse(input);
  const scheduledAt = c.date + "T" + c.time;
  await atomic(db, async () => {
    const a = await one<Row>(db, "SELECT * FROM appointments WHERE id=?", id);
    if (!a) throw new ApiError(404, "NOT_FOUND", "Appointment not found.");
    if (s(a, "status") === "completed")
      throw new ApiError(409, "CLOSED", "Completed appointments cannot be rescheduled.");
    if (
      await one(
        db,
        "SELECT id FROM tokens WHERE appointment_id=? AND status IN ('serving','completed')",
        id,
      )
    )
      throw new ApiError(409, "CLOSED", "This appointment can no longer be rescheduled.");
    const clinicId = s(a, "clinic_id");
    const slot = await validateSlot(db, clinicId, scheduledAt, id);
    await ensureAppointmentQueue(db, clinicId, c.date, actorId);
    await rememberSlot(db, id, slot);
    const now = stamp();
    await db
      .prepare("UPDATE appointments SET status='scheduled',scheduled_at=?,rescheduled=1,updated_at=? WHERE id=?")
      .run(scheduledAt, now, id);
    await db
      .prepare(
        "INSERT INTO appointment_workflow VALUES (?,?,?) ON CONFLICT(appointment_id) DO UPDATE SET status=excluded.status,updated_at=excluded.updated_at",
      )
      .run(id, "scheduled", now);
    await audit(db, actorId, "appointment.rescheduled", "appointment", id, clinicId);
    await notification(
      db,
      s(a, "patient_id"),
      "appointment.rescheduled." + now,
      "Appointment rescheduled",
      "Open MedFlow to view your appointment.",
      "appointment",
      id,
      clinicId,
    );
  });
  return { id, scheduledAt };
}

function monthBounds(month: string) {
  const m = monthKey.parse(month).match(/^(\d{4})-(\d{2})$/)!;
  const year = Number(m[1]);
  const mon = Number(m[2]);
  const pad = (x: number) => String(x).padStart(2, "0");
  const start = `${m[1]}-${m[2]}-01`;
  const lastDay = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  const end = `${m[1]}-${m[2]}-${pad(lastDay)}`;
  const label = new Intl.DateTimeFormat("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, mon - 1, 1)));
  return { start, end, label, month };
}
function lastMonths(month: string, count: number) {
  const [y, m] = month.split("-").map(Number);
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y!, m! - 1 - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

export async function panelAnalytics(db: Database, month: string) {
  const range = monthBounds(month);
  const [visitRows, apptRows, clinics, expenseRows] = await Promise.all([
    many<Row>(db, "SELECT patient_id,clinic_id,visit_at FROM encounters WHERE status='completed'"),
    many<Row>(db, "SELECT clinic_id,patient_id,scheduled_at,status,rescheduled FROM appointments"),
    panelClinics(db),
    many<Row>(db, "SELECT clinic_id,amount FROM clinic_expenses WHERE month=?", range.month),
  ]);
  const inMonth = (value: unknown) => {
    const d = day(value);
    return d >= range.start && d <= range.end;
  };
  const completed = visitRows.filter((v) => inMonth(v["visit_at"]));
  const monthAppointments = apptRows.filter((a) => inMonth(a["scheduled_at"]));
  const rescheduled = monthAppointments.filter((a) => Number(a["rescheduled"]) === 1);
  const weekOf = (value: unknown) => Math.min(3, Math.floor((Number(day(value).slice(8, 10)) - 1) / 7));
  const bucket = () => [
    [0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0],
  ];
  const completedByWeek = bucket();
  const rescheduledByWeek = bucket();
  const flowByWeek = [0, 1, 2, 3].map(() => [new Set<string>(), new Set<string>(), new Set<string>(), new Set<string>(), new Set<string>(), new Set<string>()]);
  const add = (grid: number[][], value: unknown) => {
    const idx = monSatIndex(day(value));
    if (idx === null) return;
    grid[weekOf(value)]![idx]! += 1;
  };
  for (const v of completed) {
    add(completedByWeek, v["visit_at"]);
    const idx = monSatIndex(day(v["visit_at"]));
    if (idx !== null) flowByWeek[weekOf(v["visit_at"])]![idx]!.add(s(v, "patient_id"));
  }
  for (const a of rescheduled) add(rescheduledByWeek, a["scheduled_at"]);
  const sum = (grid: number[][], week: number) => grid[week]!.reduce((t, x) => t + x, 0);
  const perf: Record<string, { completedVisits: number; revenue: number; expenses: number | null }> = {};
  for (const c of clinics)
    perf[c.id] = {
      completedVisits: completed.filter((v) => s(v, "clinic_id") === c.id).length,
      revenue: 0,
      expenses: null,
    };
  for (const c of clinics) {
    perf[c.id]!.revenue = perf[c.id]!.completedVisits * c.fee;
  }
  for (const e of expenseRows) {
    const id = s(e, "clinic_id");
    if (perf[id]) perf[id]!.expenses = num(e, "amount");
  }
  const monthlyIncome = clinics.reduce((t, c) => t + (perf[c.id]?.revenue ?? 0), 0);
  const expensesTotal = clinics.reduce((t, c) => t + (perf[c.id]?.expenses ?? 0), 0);
  const months = lastMonths(range.month, 6);
  const revenueSeries = months.map((m) => {
    const bounds = monthBounds(m);
    let total = 0;
    for (const c of clinics) {
      const visits = visitRows.filter(
        (v) => s(v, "clinic_id") === c.id && day(v["visit_at"]) >= bounds.start && day(v["visit_at"]) <= bounds.end,
      ).length;
      total += visits * c.fee;
    }
    return total;
  });
  return {
    monthKey: range.month,
    label: range.label,
    months,
    appointments: monthAppointments.length,
    completed: completed.length,
    completionRate: monthAppointments.length
      ? Math.round((completed.length / monthAppointments.length) * 100)
      : 0,
    rescheduled: rescheduled.length,
    pendingRescheduled: rescheduled.filter((a) => s(a, "status") !== "completed").length,
    monthlyIncome,
    expenses: expensesTotal,
    netProfit: monthlyIncome - expensesTotal,
    weeklyCompleted: [0, 1, 2, 3].map((w) => sum(completedByWeek, w)),
    weeklyRescheduled: [0, 1, 2, 3].map((w) => sum(rescheduledByWeek, w)),
    dailyBreakdownByWeek: {
      w1: { completed: completedByWeek[0], rescheduled: rescheduledByWeek[0] },
      w2: { completed: completedByWeek[1], rescheduled: rescheduledByWeek[1] },
      w3: { completed: completedByWeek[2], rescheduled: rescheduledByWeek[2] },
      w4: { completed: completedByWeek[3], rescheduled: rescheduledByWeek[3] },
    },
    patientFlow: {
      current: [0, 1, 2, 3, 4, 5].map((i) => flowByWeek[3]![i]!.size),
      prev1: [0, 1, 2, 3, 4, 5].map((i) => flowByWeek[2]![i]!.size),
      prev2: [0, 1, 2, 3, 4, 5].map((i) => flowByWeek[1]![i]!.size),
      prev3: [0, 1, 2, 3, 4, 5].map((i) => flowByWeek[0]![i]!.size),
    },
    clinicPerformance: perf,
    revenueSeries,
    missingExpenses: clinics
      .filter((c) => (perf[c.id]?.completedVisits ?? 0) > 0 && perf[c.id]?.expenses === null)
      .map((c) => c.name),
  };
}

export async function savePanelExpenses(db: Database, actorId: string, input: unknown) {
  const c = z
    .object({
      month: monthKey,
      entries: z
        .array(
          z
            .object({
              clinicId: z.string().min(1).max(100),
              amount: z.coerce.number().int().min(0).max(1000000000).nullable(),
            })
            .strict(),
        )
        .max(100),
    })
    .strict()
    .parse(input);
  await atomic(db, async () => {
    for (const entry of c.entries) {
      if (entry.amount === null)
        await db
          .prepare("DELETE FROM clinic_expenses WHERE clinic_id=? AND month=?")
          .run(entry.clinicId, c.month);
      else
        await db
          .prepare(
            "INSERT INTO clinic_expenses (clinic_id,month,amount,updated_at) VALUES (?,?,?,?) ON CONFLICT(clinic_id,month) DO UPDATE SET amount=excluded.amount,updated_at=excluded.updated_at",
          )
          .run(entry.clinicId, c.month, entry.amount, stamp());
    }
    await audit(db, actorId, "clinic.expenses_saved", "month", c.month);
  });
  return { saved: true };
}

export async function panelProfile(db: Database, userId: string) {
  const r = await one<Row>(
    db,
    "SELECT u.full_name,u.email,u.phone,COALESCE(d.specialty,'') specialty FROM users u LEFT JOIN doctor_profiles d ON d.user_id=u.id WHERE u.id=?",
    userId,
  );
  if (!r) throw new ApiError(404, "NOT_FOUND", "Account not found.");
  const name = s(r, "full_name");
  return {
    name,
    specialty: s(r, "specialty"),
    email: s(r, "email"),
    phone: s(r, "phone"),
    initials: initials(name),
  };
}

export async function savePanelProfile(db: Database, userId: string, input: unknown) {
  const c = z
    .object({
      name: z
        .string()
        .superRefine((val, ctx) => {
          const check = validatePersonName(val, "Full name");
          if (!check.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, message: check.error });
        })
        .transform((val) => val.trim().replace(/\s+/g, " ")),
      phone: z
        .string()
        .superRefine((val, ctx) => {
          const check = validatePhoneNumber(val);
          if (!check.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, message: check.error });
        })
        .transform((val) => val.trim()),
      email: z.string().trim().email().max(254).transform((val) => val.toLowerCase()),
      specialty: z.string().trim().max(120),
    })
    .strict()
    .parse(input);
  await atomic(db, async () => {
    await db
      .prepare("UPDATE users SET full_name=?,phone=?,email=?,updated_at=? WHERE id=?")
      .run(c.name, c.phone, c.email, stamp(), userId);
    await db
      .prepare(
        "INSERT INTO doctor_profiles(user_id,full_name,specialty,phone,email,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET full_name=excluded.full_name,specialty=excluded.specialty,phone=excluded.phone,email=excluded.email,updated_at=excluded.updated_at",
      )
      .run(userId, c.name, c.specialty, c.phone, c.email, stamp());
    await audit(db, userId, "account.profile_updated", "user", userId);
  });
  return panelProfile(db, userId);
}

const clinicInput = z
  .object({
    name: z.string().trim().min(1).max(120),
    fee: z.coerce.number().int().min(0).max(10000000).optional(),
    location: z.string().trim().max(250).optional(),
    days: z.array(z.enum(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"])).min(1).max(7),
    startTime: clock,
    endTime: clock,
    slotDuration: z.coerce.number().int().min(5).max(120),
  })
  .strict()
  .refine((c) => c.startTime < c.endTime, { message: "Closing time must be after opening time." });

function prefixFor(name: string) {
  const letters = name.toUpperCase().replace(/[^A-Z]/g, "");
  return letters.slice(0, 2) || "CL";
}

export async function savePanelClinic(
  db: Database,
  actorId: string,
  input: unknown,
  id?: string,
) {
  const c = clinicInput.parse(input);
  return atomic(db, async () => {
    const doctor = await one<Row>(
      db,
      "SELECT u.full_name,d.phone FROM users u LEFT JOIN doctor_profiles d ON d.user_id=u.id WHERE u.id=?",
      actorId,
    );
    const doctorName = s(doctor ?? {}, "full_name") || "Doctor";
    const now = stamp();
    let clinicId = id ?? "";
    if (id) {
      if (!(await one(db, "SELECT id FROM clinics WHERE id=?", id)))
        throw new ApiError(404, "NOT_FOUND", "Clinic not found.");
      await db
        .prepare(
          "UPDATE clinics SET name=?,display_name=?,address=?,consultation_fee=?,opening_time=?,closing_time=?,average_consultation_minutes=?,updated_at=? WHERE id=?",
        )
        .run(
          c.name,
          c.name,
          c.location ?? "",
          c.fee ?? 0,
          c.startTime,
          c.endTime,
          c.slotDuration,
          now,
          id,
        );
    } else {
      const base =
        c.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 40) || "clinic";
      clinicId = base;
      let suffix = 2;
      while (await one(db, "SELECT id FROM clinics WHERE id=?", clinicId))
        clinicId = `${base}-${suffix++}`;
      await db
        .prepare(
          "INSERT INTO clinics (id,name,display_name,address,phone,department,doctor_name,opening_time,closing_time,average_consultation_minutes,token_prefix,public_display_show_next,created_at,updated_at,active,consultation_fee,city,area) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        )
        .run(
          clinicId,
          c.name,
          c.name,
          c.location ?? "",
          s(doctor ?? {}, "phone") || "",
          "General",
          doctorName,
          c.startTime,
          c.endTime,
          c.slotDuration,
          prefixFor(c.name),
          1,
          now,
          now,
          1,
          c.fee ?? 0,
          null,
          null,
        );
    }
    await db
      .prepare(
        "INSERT INTO clinic_branding (clinic_id,slot_minutes,updated_at) VALUES (?,?,?) ON CONFLICT(clinic_id) DO UPDATE SET slot_minutes=excluded.slot_minutes,updated_at=excluded.updated_at",
      )
      .run(clinicId, c.slotDuration, now);
    await db
      .prepare("DELETE FROM doctor_availability WHERE clinic_id=? AND doctor_user_id=?")
      .run(clinicId, actorId);
    for (const d of c.days)
      await db
        .prepare(
          "INSERT INTO doctor_availability (id,doctor_user_id,clinic_id,weekday,start_time,end_time,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)",
        )
        .run(randomUUID(), actorId, clinicId, WEEKDAY_OF[d]!, c.startTime, c.endTime, now, now);
    await audit(db, actorId, id ? "clinic.updated" : "clinic.created", "clinic", clinicId, clinicId);
    return clinicId;
  });
}

export type PanelUser = UserRow;
