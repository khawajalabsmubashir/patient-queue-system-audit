import { appointmentToken } from "./appointment-tokens.ts";
import { rememberSlot } from "./availability.ts";
import { validateSlot } from "./final.ts";
import { audit, notification } from "./operations.ts";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { atomic, one, many, type Database } from "../db/database.ts";
import { ApiError } from "../middleware/auth.ts";
import { clinicDayKey } from "../../src/domain/queue.js";
import { clinicValue } from "./queueService.ts";
import type { ManagedClinic, AllClinicsState, Appointment } from "../../src/types/local.ts";

export async function listClinics(db: Database, includeInactive = false): Promise<ManagedClinic[]> {
  const [rows, durations] = await Promise.all([
    many<{
      id: string;
      city: string | null;
      area: string | null;
      active: number;
      consultation_fee: number | null;
      name: string;
      display_name: string;
      address: string;
      phone: string;
      department: string;
      doctor_name: string;
      opening_time: string;
      closing_time: string;
      token_prefix: string;
      public_display_show_next: number;
    }>(
      db,
      `SELECT * FROM clinics ${includeInactive ? "" : "WHERE active=1"} ORDER BY created_at,id`,
    ),
    many<{ clinic_id: string; called_at: string; completed_at: string }>(
      db,
      "SELECT clinic_id,called_at,completed_at FROM (SELECT q.clinic_id,t.called_at,t.completed_at,ROW_NUMBER() OVER(PARTITION BY q.clinic_id ORDER BY t.completed_at DESC) rn FROM tokens t JOIN daily_queues q ON q.id=t.queue_id WHERE t.status='completed' AND t.called_at IS NOT NULL AND t.completed_at IS NOT NULL AND t.skipped_at IS NULL) ranked WHERE rn<=30",
    ),
  ]);
  const byClinic = new Map<string, number[]>();
  for (const r of durations) {
    const m = (Date.parse(r.completed_at) - Date.parse(r.called_at)) / 60000;
    if (!Number.isFinite(m) || m < 0.5 || m > 120) continue;
    const list = byClinic.get(r.clinic_id) ?? [];
    list.push(m);
    byClinic.set(r.clinic_id, list);
  }
  const estimateFor = (clinicId: string) => {
    const minutes = (byClinic.get(clinicId) ?? []).sort((a, b) => a - b);
    if (minutes.length < 5) return 5;
    const mid = Math.floor(minutes.length / 2);
    const median = minutes.length % 2 ? minutes[mid]! : (minutes[mid - 1]! + minutes[mid]!) / 2;
    return Math.min(30, Math.max(2, Math.round(median)));
  };
  return rows.map((c) => ({
    id: c.id,
    city: c.city,
    area: c.area,
    active: Boolean(c.active),
    consultationFee: c.consultation_fee,
    name: c.name,
    publicDisplayName: c.display_name,
    address: c.address,
    phone: c.phone,
    department: c.department,
    doctorName: c.doctor_name,
    openingTime: c.opening_time,
    closingTime: c.closing_time,
    averageConsultationMinutes: estimateFor(c.id),
    tokenPrefix: c.token_prefix,
    publicDisplayShowNext: Boolean(c.public_display_show_next),
  }));
}
const clinicSchema = z
  .object({
    city: z.string().trim().max(120).optional(),
    area: z.string().trim().max(120).optional(),
    name: z.string().trim().min(1).max(120),
    publicName: z.string().trim().min(1).max(120),
    address: z.string().trim().min(1).max(250),
    phone: z.string().trim().min(1).max(30),
    department: z.string().trim().min(1).max(120),
    doctor: z.string().trim().min(1).max(120),
    opening: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    closing: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    prefix: z.string().optional(),
    showNext: z.boolean(),
    avgMin: z.number().int().min(1).max(120).optional(),
    active: z.boolean(),
    consultationFee: z.coerce.number().int().min(0).max(10000000).nullable().optional(),
  })
  .strict()
  .refine((c) => c.opening < c.closing, { message: "Closing time must be after opening time." });
export async function saveClinic(
  db: Database,
  input: unknown,
  id?: string,
): Promise<ManagedClinic> {
  const c = clinicSchema.parse(input);
  return atomic(db, async () => {
    const stamp = new Date().toISOString(),
      clinicId = id ?? randomUUID();
    const existing = id ? await clinicValue(db, id) : null;
    if (!id && !c.city)
      throw new ApiError(400, "LOCATION_REQUIRED", "City is required for a new clinic.");
    const prefix = existing?.tokenPrefix ?? (await uniquePrefix(db, c.name));
    const legacyAverage = id
      ? (await one<{ average_consultation_minutes: number }>(
          db,
          "SELECT average_consultation_minutes FROM clinics WHERE id=?",
          id,
        ))!.average_consultation_minutes
      : 5;
    if (id)
      await db
        .prepare(
          "UPDATE clinics SET name=?,display_name=?,address=?,phone=?,department=?,doctor_name=?,opening_time=?,closing_time=?,average_consultation_minutes=?,token_prefix=?,public_display_show_next=?,active=?,consultation_fee=?,updated_at=? WHERE id=?",
        )
        .run(
          c.name,
          c.publicName,
          c.address,
          c.phone,
          c.department,
          c.doctor,
          c.opening,
          c.closing,
          legacyAverage,
          prefix,
          c.showNext ? 1 : 0,
          c.active ? 1 : 0,
          c.consultationFee,
          stamp,
          id,
        );
    else
      await db
        .prepare(
          "INSERT INTO clinics (id,name,display_name,address,phone,department,doctor_name,opening_time,closing_time,average_consultation_minutes,token_prefix,public_display_show_next,active,consultation_fee,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        )
        .run(
          clinicId,
          c.name,
          c.publicName,
          c.address,
          c.phone,
          c.department,
          c.doctor,
          c.opening,
          c.closing,
          legacyAverage,
          prefix,
          c.showNext ? 1 : 0,
          c.active ? 1 : 0,
          c.consultationFee,
          stamp,
          stamp,
        );
    await db
      .prepare("UPDATE clinics SET city=?,area=? WHERE id=?")
      .run(
        c.city === undefined ? (existing?.city ?? null) : c.city || null,
        c.area === undefined ? (existing?.area ?? null) : c.area || null,
        clinicId,
      );
    const doctor = await one<{ id: string }>(
      db,
      "SELECT id FROM users WHERE role IN ('admin', 'doctor') ORDER BY created_at,id LIMIT 1",
    );
    if (doctor) {
      await db
        .prepare("DELETE FROM doctor_availability WHERE doctor_user_id=? AND clinic_id=?")
        .run(doctor.id, clinicId);
      for (let weekday = 0; weekday < 7; weekday++) {
        await db
          .prepare(
            "INSERT INTO doctor_availability (id,doctor_user_id,clinic_id,weekday,start_time,end_time,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)",
          )
          .run(randomUUID(), doctor.id, clinicId, weekday, c.opening, c.closing, stamp, stamp);
      }
    }
    return (await clinicValue(db, clinicId)) as ManagedClinic;
  });
}
export async function allClinicsState(db: Database): Promise<AllClinicsState> {
  const day = clinicDayKey();
  const [clinicList, queues, liveTokens, tokenCounts, apptCounts, distinct] = await Promise.all([
    listClinics(db, true),
    many<{ clinic_id: string; status: "open" | "paused" | "closed" }>(
      db,
      "SELECT clinic_id, status FROM daily_queues WHERE queue_date=?",
      day,
    ),
    many<{ clinic_id: string; status: string; token_code: string }>(
      db,
      "SELECT q.clinic_id, t.status, t.token_code FROM tokens t JOIN daily_queues q ON q.id=t.queue_id JOIN appointments a ON a.id=t.appointment_id JOIN clinics c ON c.id=a.clinic_id WHERE q.queue_date=? AND t.status IN ('waiting','serving') AND a.status='scheduled' AND c.active=1",
      day,
    ),
    many<{ clinic_id: string; patients: number; completed: number }>(
      db,
      "SELECT q.clinic_id, CAST(COUNT(DISTINCT t.patient_id) AS INTEGER) patients, CAST(COALESCE(SUM(CASE WHEN t.status='completed' THEN 1 ELSE 0 END),0) AS INTEGER) completed FROM tokens t JOIN daily_queues q ON q.id=t.queue_id WHERE q.queue_date=? GROUP BY q.clinic_id",
      day,
    ),
    many<{ clinic_id: string; n: number }>(
      db,
      "SELECT clinic_id, CAST(COUNT(*) AS INTEGER) n FROM appointments WHERE substr(scheduled_at,1,10)=? AND status<>'cancelled' GROUP BY clinic_id",
      day,
    ),
    one<{ n: number }>(
      db,
      "SELECT CAST(COUNT(DISTINCT t.patient_id) AS INTEGER) n FROM tokens t JOIN daily_queues q ON q.id=t.queue_id WHERE q.queue_date=?",
      day,
    ),
  ]);
  const queueStatusByClinic = new Map(queues.map((q) => [q.clinic_id, q.status]));
  const waitingByClinic = new Map<string, number>();
  const servingByClinic = new Map<string, string>();
  for (const row of liveTokens) {
    if (row.status === "waiting") {
      waitingByClinic.set(row.clinic_id, (waitingByClinic.get(row.clinic_id) ?? 0) + 1);
    } else if (row.status === "serving" && !servingByClinic.has(row.clinic_id)) {
      servingByClinic.set(row.clinic_id, row.token_code);
    }
  }
  const countsByClinic = new Map(tokenCounts.map((r) => [r.clinic_id, r]));
  const apptsByClinic = new Map(apptCounts.map((r) => [r.clinic_id, r.n]));
  const clinics = clinicList.map((clinic) => {
    const cCounts = countsByClinic.get(clinic.id);
    const status = clinic.active === false ? "unavailable" : (queueStatusByClinic.get(clinic.id) ?? "unavailable");
    return {
      clinic,
      status,
      waiting: waitingByClinic.get(clinic.id) ?? 0,
      currentToken: servingByClinic.get(clinic.id) ?? null,
      appointments: apptsByClinic.get(clinic.id) ?? 0,
      completed: cCounts?.completed ?? 0,
      patients: cCounts?.patients ?? 0,
    };
  });
  return {
    clinics,
    totals: {
      clinics: clinics.length,
      patients: distinct?.n ?? 0,
      waiting: clinics.reduce((sum, c) => sum + c.waiting, 0),
      appointments: clinics.reduce((sum, c) => sum + c.appointments, 0),
      completed: clinics.reduce((sum, c) => sum + c.completed, 0),
    },
  };
}

let lastStalePruneAt = 0;

function shiftDayKey(dayKey: string, deltaDays: number): string {
  const d = new Date(dayKey + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

export async function pruneStaleUnrespondedAppointments(db: Database, force = false): Promise<number> {
  const now = Date.now();
  if (!force && now - lastStalePruneAt < 60_000) return 0;
  lastStalePruneAt = now;
  try {
    const cutoffDate = shiftDayKey(clinicDayKey(), -2);
    const stale = await many<{ id: string }>(
      db,
      `SELECT a.id FROM appointments a
       LEFT JOIN appointment_workflow w ON w.appointment_id=a.id
       WHERE substr(a.scheduled_at,1,10)<=?
         AND a.status='scheduled'
         AND COALESCE(w.status,a.status) IN ('scheduled','confirmed','checked_in')
         AND NOT EXISTS(SELECT 1 FROM encounters e WHERE e.appointment_id=a.id)
         AND NOT EXISTS(SELECT 1 FROM invoices i WHERE i.appointment_id=a.id)
         AND NOT EXISTS(SELECT 1 FROM tokens t JOIN encounters e ON e.token_id=t.id WHERE t.appointment_id=a.id)`,
      cutoffDate,
    );
    if (!stale.length) return 0;
    const ids = stale.map((r) => r.id);
    const placeholders = ids.map(() => "?").join(",");
    await atomic(db, async () => {
      await db.prepare(`UPDATE follow_up_actions SET appointment_id=NULL WHERE appointment_id IN (${placeholders})`).run(...ids);
      await db.prepare(`DELETE FROM tokens WHERE appointment_id IN (${placeholders})`).run(...ids);
      await db.prepare(`DELETE FROM appointment_workflow WHERE appointment_id IN (${placeholders})`).run(...ids);
      await db.prepare(`DELETE FROM appointment_attachments WHERE appointment_id IN (${placeholders})`).run(...ids);
      await db.prepare(`DELETE FROM appointment_slots WHERE appointment_id IN (${placeholders})`).run(...ids);
      await db.prepare(`DELETE FROM appointment_context WHERE appointment_id IN (${placeholders})`).run(...ids);
      await db.prepare(`DELETE FROM appointment_attention_tags WHERE appointment_id IN (${placeholders})`).run(...ids);
      await db.prepare(`DELETE FROM appointment_attention WHERE appointment_id IN (${placeholders})`).run(...ids);
      await db.prepare(`DELETE FROM appointments WHERE id IN (${placeholders})`).run(...ids);
    });
    return ids.length;
  } catch (err) {
    console.error("pruneStaleUnrespondedAppointments failed:", err);
    return 0;
  }
}

export async function appointments(
  db: Database,
  clinicId?: string,
  date?: string,
): Promise<Appointment[]> {
  await pruneStaleUnrespondedAppointments(db);
  if (clinicId) await clinicValue(db, clinicId);
  const rows = await many<{
    id: string;
    clinic_id: string;
    clinic_name: string;
    patient_id: string;
    full_name: string;
    scheduled_at: string;
    status: Appointment["status"];
    reason: string;
  }>(
    db,
    `SELECT a.*,COALESCE(NULLIF(a.reason,''),ctx.patient_notes,'') reason,CASE WHEN a.status='completed' THEN 'completed' ELSE COALESCE(w.status,a.status) END status,c.name clinic_name,COALESCE(NULLIF(TRIM(ctx.patient_name),''),u.full_name) full_name FROM appointments a JOIN clinics c ON c.id=a.clinic_id JOIN users u ON u.id=a.patient_id LEFT JOIN appointment_workflow w ON w.appointment_id=a.id LEFT JOIN appointment_context ctx ON ctx.appointment_id=a.id WHERE (?='' OR a.clinic_id=?) AND (?='' OR substr(a.scheduled_at,1,10)=?) ORDER BY a.scheduled_at DESC LIMIT 200`,
    clinicId ?? "",
    clinicId ?? "",
    date ?? "",
    date ?? "",
  );
  return rows.map((a) => ({
    id: a.id,
    clinicId: a.clinic_id,
    clinicName: a.clinic_name,
    patientId: a.patient_id,
    patientName: a.full_name,
    scheduledAt: a.scheduled_at,
    status: a.status,
    reason: a.reason,
  }));
}
export async function createAppointment(
  db: Database,
  clinicId: string,
  adminId: string,
  input: unknown,
) {
  const c = z
    .object({
      patientId: z.string().min(1).max(100),
      scheduledAt: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
        .refine((s) => {
          const d = new Date(s + ":00Z");
          return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 16) === s;
        }),
      patientName: z.string().trim().max(120).optional(),
      patientAge: z.number().int().min(0).max(120).nullable().optional(),
      patientNotes: z.string().trim().max(2000).optional(),
      reason: z.string().trim().max(300),
    })
    .strict()
    .parse(input);
  return atomic(db, async () => {
    const clinic = await clinicValue(db, clinicId);
    const previous = await one<{ id: string }>(
      db,
      `SELECT a.id FROM appointments a
       LEFT JOIN appointment_workflow w ON w.appointment_id=a.id
       WHERE a.patient_id=? AND a.clinic_id=? AND a.scheduled_at=?
         AND a.status NOT IN ('cancelled','completed')
         AND COALESCE(w.status,a.status) NOT IN ('cancelled','completed','no_show')`,
      c.patientId,
      clinicId,
      c.scheduledAt,
    );
    if (previous) return { id: previous.id, token: await appointmentToken(db, previous.id) };
    const slot = await validateSlot(db, clinicId, c.scheduledAt);
    if (!clinic.active) throw new ApiError(409, "CLINIC_INACTIVE", "This clinic is inactive.");
    const patientUser = await one<{ id: string; full_name: string }>(
      db,
      "SELECT id,full_name FROM users WHERE id=? AND role='patient' AND NOT EXISTS (SELECT 1 FROM staff_profiles sp WHERE sp.user_id=users.id)",
      c.patientId,
    );
    if (!patientUser)
      throw new ApiError(400, "INVALID_PATIENT", "Choose a patient account.");
    const storedPatientName = "";
    const id = randomUUID(),
      stamp = new Date().toISOString();
    // Appointment wall times are clinic-local (Asia/Karachi), matching queue dates.
    await db
      .prepare(
        "INSERT INTO appointments (id,clinic_id,patient_id,scheduled_at,status,reason,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
      )
      .run(id, clinicId, c.patientId, c.scheduledAt, "scheduled", c.reason, adminId, stamp, stamp);
    if (c.patientNotes || storedPatientName || c.patientAge !== undefined)
      await db
        .prepare(
          "INSERT INTO appointment_context (appointment_id,patient_notes,patient_name,patient_age,created_at,updated_at) VALUES (?,?,?,?,?,?)",
        )
        .run(id, c.patientNotes ?? "", storedPatientName, c.patientAge ?? null, stamp, stamp);
    await rememberSlot(db, id, slot);
    await audit(db, adminId, "appointment.booked", "appointment", id, clinicId);
    await notification(
      db,
      c.patientId,
      "appointment.booked",
      "Appointment booked",
      "Your appointment is available in the app.",
      "appointment",
      id,
      clinicId,
    );
    return { id, token: await appointmentToken(db, id) };
  });
}

async function uniquePrefix(db: Database, name: string) {
  const letters =
    name
      .normalize("NFKD")
      .replace(/[^a-zA-Z ]/g, "")
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => w[0])
      .join("")
      .toUpperCase()
      .slice(0, 3) || "QC";
  const used = new Set(
    (await many<{ token_prefix: string }>(db, "SELECT token_prefix FROM clinics")).map(
      (c) => c.token_prefix,
    ),
  );
  if (!used.has(letters)) return letters;
  // Letter-only deterministic suffix preserves the existing token format and five-character limit.
  for (let n = 0; n < 676; n++) {
    const candidate =
      letters + String.fromCharCode(65 + Math.floor(n / 26)) + String.fromCharCode(65 + (n % 26));
    if (!used.has(candidate)) return candidate;
  }
  throw new ApiError(409, "PREFIX_EXHAUSTED", "Choose a more distinctive clinic name.");
}

export async function clinicRemoval(
  db: Database,
  clinicId: string,
  actor: string,
  archive = false,
) {
  return atomic(db, async () => {
    await clinicValue(db, clinicId);
    const tables = [
      "appointments",
      "daily_queues",
      "encounters",
      "visits",
      "patient_documents",
      "invoices",
      "clinic_branding",
      "staff_clinics",
      "medicine_catalog",
      "notifications",
      "appointment_attachments",
    ];
    let history = false;
    for (const table of tables)
      if (
        await one(db, "SELECT clinic_id FROM " + table + " WHERE clinic_id=? LIMIT 1", clinicId)
      ) {
        history = true;
        break;
      }
    if (history && !archive)
      throw new ApiError(
        409,
        "ARCHIVE_REQUIRED",
        "This clinic has records or dependent configuration. Archive it to preserve its history.",
      );
    if (archive) {
      await db
        .prepare("UPDATE clinics SET active=0,updated_at=? WHERE id=?")
        .run(new Date().toISOString(), clinicId);
      await audit(db, actor, "clinic.archived", "clinic", clinicId, clinicId);
      return { archived: true };
    }
    // Audit entries retain the clinic identity even after an empty clinic is removed.

    await audit(db, actor, "clinic.deleted", "clinic", clinicId, null);
    await db.prepare("DELETE FROM doctor_availability WHERE clinic_id=?").run(clinicId);
    await db.prepare("DELETE FROM clinics WHERE id=?").run(clinicId);
    return { deleted: true };
  });
}
