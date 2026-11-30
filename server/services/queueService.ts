import { withAppointmentAttention } from "./appointment-attention.ts";
import { authorizeClinic, audit, notification } from "./operations.ts";
import type { Database } from "../db/database.ts";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { atomic, one, many, type UserRow } from "../db/database.ts";
import { ApiError } from "../middleware/auth.ts";
import { clinicDayKey } from "../../src/domain/queue.js";
import type {
  ClinicConfig,
  DailyQueue,
  QueueToken,
  PublicQueue,
  PatientRow,
} from "../../src/types/local.ts";
interface ClinicRow {
  city: string | null;
  area: string | null;
  id: string;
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
  average_consultation_minutes: number;
  token_prefix: string;
  public_display_show_next: number;
  updated_at: string;
}
interface QueueRow {
  id: string;
  clinic_id: string;
  queue_date: string;
  status: "open" | "closed";
  next_token_number: number;
  current_token_id: string | null;
  updated_at: string;
}
interface TokenRow {
  appointment_id: string | null;
  scheduled_at: string | null;
  appointment_order: number;
  id: string;
  queue_id: string;
  patient_id: string;
  token_number: number;
  token_code: string;
  queue_order: number;
  department: string;
  reason_for_visit: string;
  status: QueueToken["status"];
  joined_at: string;
  called_at: string | null;
  last_called_at: string | null;
  call_count: number;
  completed_at: string | null;
  skipped_at: string | null;
  cancelled_at: string | null;
  updated_at: string;
  full_name: string;
  phone: string;
  queue_date: string;
  clinic_id: string;
  clinic_name: string;
}
const tokenSelect =
  "SELECT t.*,a.scheduled_at,ROW_NUMBER() OVER(PARTITION BY t.queue_id ORDER BY a.scheduled_at,t.id) appointment_order,u.full_name,u.phone,q.queue_date,q.clinic_id,c.name clinic_name FROM tokens t JOIN users u ON u.id=t.patient_id JOIN daily_queues q ON q.id=t.queue_id JOIN clinics c ON c.id=q.clinic_id LEFT JOIN appointments a ON a.id=t.appointment_id";
export function tokenValue(t: TokenRow): QueueToken {
  return {
    id: t.id,
    appointmentId: t.appointment_id,
    scheduledAt: t.scheduled_at,
    clinicId: t.clinic_id,
    clinicName: t.clinic_name,
    patientId: t.patient_id,
    patientName: t.full_name,
    phone: t.phone,
    tokenNumber: t.token_number,
    tokenCode: t.token_code,
    queueOrder: Number(t.appointment_id ? (t.appointment_order ?? t.queue_order) : t.queue_order),
    department: t.department,
    reasonForVisit: t.reason_for_visit,
    status:
      t.appointment_id && t.status === "waiting" && t.queue_date > clinicDayKey()
        ? "reserved"
        : t.status,
    queueDate: t.queue_date,
    joinedAt: t.joined_at,
    calledAt: t.called_at,
    lastCalledAt: t.last_called_at,
    callCount: t.call_count,
    completedAt: t.completed_at,
    skippedAt: t.skipped_at,
    cancelledAt: t.cancelled_at,
  };
}
export async function clinicValue(db: Database, clinicId = "northstar"): Promise<ClinicConfig> {
  const c = await one<ClinicRow>(db, "SELECT * FROM clinics WHERE id=?", clinicId);
  if (!c) throw new ApiError(404, "CLINIC_NOT_FOUND", "This clinic is unavailable.");
  return {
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
    averageConsultationMinutes: await consultationEstimate(db, clinicId),
    tokenPrefix: c.token_prefix,
    publicDisplayShowNext: Boolean(c.public_display_show_next),
  };
}
export async function currentQueue(db: Database, clinicId = "northstar", day = clinicDayKey()) {
  return await one<QueueRow>(
    db,
    "SELECT * FROM daily_queues WHERE clinic_id=? AND queue_date=?",
    clinicId,
    day,
  );
}
export function dailyQueueValue(q: QueueRow): DailyQueue {
  return {
    id: q.id,
    clinicId: q.clinic_id,
    queueDate: q.queue_date,
    status: q.status,
    nextTokenNumber: q.next_token_number,
    currentTokenId: q.current_token_id,
  };
}
export async function queueTokens(db: Database, qid: string) {
  return (
    await many<TokenRow>(
      db,
      tokenSelect +
        " WHERE t.queue_id=? AND t.appointment_id IS NOT NULL AND c.active=1 AND (a.status='scheduled' OR t.status='completed') ORDER BY a.scheduled_at,t.id LIMIT 999",
      qid,
    )
  ).map(tokenValue);
}
export async function publicQueue(
  db: Database,
  clinicId = "northstar",
  day = clinicDayKey(),
): Promise<PublicQueue> {
  const c = await clinicValue(db, clinicId),
    q = await currentQueue(db, clinicId, day);
  const [waiting, serving, updatedRow] = await Promise.all([
    q
      ? many<{ token_code: string; queue_order: number }>(
          db,
          "SELECT t.token_code,ROW_NUMBER() OVER(ORDER BY a.scheduled_at,t.id) queue_order FROM tokens t JOIN appointments a ON a.id=t.appointment_id JOIN clinics c ON c.id=a.clinic_id WHERE t.queue_id=? AND t.status='waiting' AND a.status='scheduled' AND c.active=1 ORDER BY a.scheduled_at,t.id LIMIT 999",
          q.id,
        )
      : Promise.resolve([]),
    q
      ? one<{ token_code: string }>(
          db,
          "SELECT t.token_code FROM tokens t JOIN appointments a ON a.id=t.appointment_id JOIN clinics c ON c.id=a.clinic_id WHERE t.queue_id=? AND t.status='serving' AND a.status='scheduled' AND c.active=1",
          q.id,
        )
      : Promise.resolve(undefined),
    one<{ stamp: string }>(
      db,
      "SELECT MAX(stamp) AS stamp FROM (SELECT updated_at AS stamp FROM clinics WHERE id=? UNION ALL SELECT updated_at AS stamp FROM daily_queues WHERE clinic_id=? UNION ALL SELECT t.updated_at AS stamp FROM tokens t JOIN daily_queues q ON q.id=t.queue_id WHERE q.clinic_id=?) AS updates",
      clinicId,
      clinicId,
      clinicId,
    ),
  ]);
  const updated = updatedRow?.stamp ?? new Date().toISOString();
  return {
    name: c.name,
    displayName: c.publicDisplayName,
    department: c.department,
    tokenPrefix: c.tokenPrefix,
    averageConsultationMinutes: c.averageConsultationMinutes,
    publicDisplayShowNext: c.publicDisplayShowNext,
    queueDate: day,
    status: c.active === false ? "unavailable" : (q?.status ?? "unavailable"),
    currentToken: serving?.token_code ?? null,
    nextTokens: c.publicDisplayShowNext ? waiting.slice(0, 3).map((t) => t.token_code) : [],
    waitingTokens: waiting.map((t) => ({
      tokenCode: t.token_code,
      queueOrder: Number(t.queue_order),
    })),
    updatedAt: updated,
  };
}
export async function patientState(db: Database, uid: string, clinicId = "northstar") {
  const day = clinicDayKey();
  const [appointmentClinic, historyRows] = await Promise.all([
    one<{ clinic_id: string }>(
      db,
      "SELECT a.clinic_id FROM appointments a JOIN tokens t ON t.appointment_id=a.id JOIN clinics c ON c.id=a.clinic_id WHERE a.patient_id=? AND substr(a.scheduled_at,1,10)=? AND a.status='scheduled' AND t.status IN ('waiting','serving','skipped') AND c.active=1 ORDER BY CASE WHEN t.status='serving' THEN 0 ELSE 1 END,a.scheduled_at LIMIT 1",
      uid,
      day,
    ),
    many<TokenRow>(
      db,
      tokenSelect + " WHERE t.patient_id=? ORDER BY t.joined_at DESC,t.rowid DESC LIMIT 100",
      uid,
    ),
  ]);
  if (appointmentClinic) clinicId = appointmentClinic.clinic_id;
  const [clinic, q] = await Promise.all([clinicValue(db, clinicId), currentQueue(db, clinicId, day)]);
  const [last, waiting, serving, updatedRow] = await Promise.all([
    q
      ? one<TokenRow>(
          db,
          tokenSelect +
            " WHERE t.queue_id=? AND t.patient_id=? AND t.appointment_id IS NOT NULL AND t.status IN ('waiting','serving','skipped') AND a.status='scheduled' AND c.active=1 ORDER BY a.scheduled_at,t.id LIMIT 1",
          q.id,
          uid,
        )
      : Promise.resolve(undefined),
    q
      ? many<{ token_code: string; queue_order: number }>(
          db,
          "SELECT t.token_code,ROW_NUMBER() OVER(ORDER BY a.scheduled_at,t.id) queue_order FROM tokens t JOIN appointments a ON a.id=t.appointment_id JOIN clinics c ON c.id=a.clinic_id WHERE t.queue_id=? AND t.status='waiting' AND a.status='scheduled' AND c.active=1 ORDER BY a.scheduled_at,t.id LIMIT 999",
          q.id,
        )
      : Promise.resolve([]),
    q
      ? one<{ token_code: string }>(
          db,
          "SELECT t.token_code FROM tokens t JOIN appointments a ON a.id=t.appointment_id JOIN clinics c ON c.id=a.clinic_id WHERE t.queue_id=? AND t.status='serving' AND a.status='scheduled' AND c.active=1",
          q.id,
        )
      : Promise.resolve(undefined),
    one<{ stamp: string }>(
      db,
      "SELECT MAX(stamp) AS stamp FROM (SELECT updated_at AS stamp FROM clinics WHERE id=? UNION ALL SELECT updated_at AS stamp FROM daily_queues WHERE clinic_id=? UNION ALL SELECT t.updated_at AS stamp FROM tokens t JOIN daily_queues q ON q.id=t.queue_id WHERE q.clinic_id=?) AS updates",
      clinicId,
      clinicId,
      clinicId,
    ),
  ]);
  const pub: PublicQueue = {
    name: clinic.name,
    displayName: clinic.publicDisplayName,
    department: clinic.department,
    tokenPrefix: clinic.tokenPrefix,
    averageConsultationMinutes: clinic.averageConsultationMinutes,
    publicDisplayShowNext: clinic.publicDisplayShowNext,
    queueDate: day,
    status: clinic.active === false ? "unavailable" : (q?.status ?? "unavailable"),
    currentToken: serving?.token_code ?? null,
    nextTokens: clinic.publicDisplayShowNext ? waiting.slice(0, 3).map((t) => t.token_code) : [],
    waitingTokens: waiting.map((t) => ({
      tokenCode: t.token_code,
      queueOrder: Number(t.queue_order),
    })),
    updatedAt: updatedRow?.stamp ?? new Date().toISOString(),
  };
  const history = historyRows.map(tokenValue);
  const mine = last ? tokenValue(last) : null;
  const ahead =
    mine?.status === "waiting"
      ? Math.max(
          0,
          pub.waitingTokens.findIndex((t) => t.tokenCode === mine.tokenCode),
        )
      : 0;
  return {
    clinic,
    public: pub,
    mine,
    queue: [],
    history,
    patients: [],
    ahead,
    eta: ahead * pub.averageConsultationMinutes,
  };
}
export async function adminState(
  db: Database,
  date: string,
  clinicId = "northstar",
  queueDate = date,
) {
  const all = clinicId === "all";
  const [q, historyRows, patientUsers, latestVisits, clinic, pub] = await Promise.all([
    all ? Promise.resolve(undefined) : currentQueue(db, clinicId, queueDate),
    many<TokenRow>(
      db,
      tokenSelect +
        " WHERE (?='all' OR q.clinic_id=?) AND q.queue_date=? ORDER BY t.joined_at DESC,t.queue_order LIMIT 200",
      clinicId,
      clinicId,
      date,
    ),
    many<UserRow>(
      db,
      "SELECT u.* FROM users u WHERE u.role='patient' AND NOT EXISTS (SELECT 1 FROM staff_profiles sp WHERE sp.user_id=u.id) AND (?='all' OR EXISTS (SELECT 1 FROM tokens t JOIN daily_queues q ON q.id=t.queue_id WHERE t.patient_id=u.id AND q.clinic_id=?)) ORDER BY full_name LIMIT 200",
      clinicId,
      clinicId,
    ),
    many<TokenRow>(
      db,
      "SELECT * FROM (SELECT t.*,a.scheduled_at,ROW_NUMBER() OVER(PARTITION BY t.queue_id ORDER BY a.scheduled_at,t.id) appointment_order,u.full_name,u.phone,q.queue_date,q.clinic_id,c.name clinic_name,ROW_NUMBER() OVER(PARTITION BY t.patient_id ORDER BY t.joined_at DESC,t.rowid DESC) patient_rn FROM tokens t JOIN users u ON u.id=t.patient_id JOIN daily_queues q ON q.id=t.queue_id JOIN clinics c ON c.id=q.clinic_id LEFT JOIN appointments a ON a.id=t.appointment_id WHERE (?='all' OR q.clinic_id=?)) ranked WHERE patient_rn=1",
      clinicId,
      clinicId,
    ),
    clinicValue(db, all ? "northstar" : clinicId),
    publicQueue(db, all ? "northstar" : clinicId, queueDate),
  ]);
  const history = historyRows.map(tokenValue);
  const visitByPatient = new Map(latestVisits.map((v) => [v.patient_id, tokenValue(v)]));
  const patients: PatientRow[] = patientUsers.map((u) => ({
    user: { id: u.id, fullName: u.full_name, phone: u.phone },
    visit: visitByPatient.get(u.id) ?? null,
  }));
  const queue = q ? await queueTokens(db, q.id) : [];
  const visits = queue.length
    ? await many<{ id: string; token_id: string }>(
        db,
        "SELECT id,token_id FROM encounters WHERE status='in_progress' AND token_id IN (" +
          queue.map(() => "?").join(",") +
          ")",
        ...queue.map((t) => t.id),
      )
    : [];
  const queueWithVisits = queue.map((t) => {
    const visit = visits.find((v) => v.token_id === t.id);
    return { ...t, ...(visit ? { visitId: visit.id, visitStatus: "in_progress" } : {}) };
  });
  const [queueWithAttention, historyWithAttention] = await Promise.all([
    withAppointmentAttention(db, queueWithVisits, (t) => t.appointmentId),
    withAppointmentAttention(db, history, (t) => t.appointmentId),
  ]);
  return {
    clinic,
    public: {
      ...pub,
      ...(all ? { status: "unavailable" as const } : {}),
    },
    mine: null,
    queue: queueWithAttention,
    history: historyWithAttention,
    patients,
  };
}
export type QueueAction =
  | "open"
  | "close"
  | "join"
  | "leave"
  | "callNext"
  | "call"
  | "done"
  | "skip"
  | "requeue"
  | "callAgain";
export async function mutateQueue(
  db: Database,
  user: UserRow,
  action: QueueAction,
  input: { token?: string | undefined; reason?: string | undefined } = {},
  clinicId = "northstar",
) {
  if (["receptionist", "nurse"].includes(user.role)) {
    await authorizeClinic(db, user, clinicId);
    if (["join", "leave", "done"].includes(action))
      throw new ApiError(403, "FORBIDDEN", "This action requires the patient or doctor account.");
  } else if (user.role !== (action === "join" || action === "leave" ? "patient" : "admin"))
    throw new ApiError(403, "FORBIDDEN", "Your account cannot perform this action.");
  if (action === "leave")
    throw new ApiError(409, "TOKEN_ID_REQUIRED", "Give up an appointment token using its ID.");
  if (action === "join")
    throw new ApiError(
      409,
      "APPOINTMENT_REQUIRED",
      "Book an appointment to receive a token. Manual token creation is unavailable.",
    );
  return atomic(db, async () => {
    const stamp = new Date().toISOString(),
      day = clinicDayKey(),
      clinic = await clinicValue(db, clinicId);
    if (action === "open" && !clinic.active)
      throw new ApiError(409, "CLINIC_INACTIVE", "This clinic is inactive.");
    let q = await currentQueue(db, clinicId);
    if (action === "open") {
      if (!q) {
        const id = randomUUID();
        await db
          .prepare("INSERT INTO daily_queues VALUES (?,?,?,?,?,?,?,?,?,?,?)")
          .run(id, clinicId, day, "open", 1, null, stamp, null, user.id, stamp, stamp);
        q = (await currentQueue(db, clinicId))!;
      } else if (q.status === "closed")
        await db
          .prepare(
            "UPDATE daily_queues SET status='open',opened_at=?,closed_at=NULL,updated_at=? WHERE id=?",
          )
          .run(stamp, stamp, q.id);
      return dailyQueueValue((await currentQueue(db, clinicId))!);
    }
    if (!q) throw new ApiError(409, "NO_QUEUE", "No queue has been opened today.");
    if (action === "close") {
      await db
        .prepare("UPDATE daily_queues SET status='closed',closed_at=?,updated_at=? WHERE id=?")
        .run(stamp, stamp, q.id);
      return dailyQueueValue((await currentQueue(db, clinicId))!);
    }
    let t: TokenRow | undefined;
    if (action === "callNext" || action === "call") {
      if (q.status !== "open") throw new ApiError(409, "QUEUE_CLOSED", "Today's queue is closed.");
      if (
        (q.current_token_id &&
          (await one(
            db,
            "SELECT id FROM tokens WHERE id=? AND appointment_id IS NOT NULL AND status='serving'",
            q.current_token_id,
          ))) ||
        (await one(
          db,
          "SELECT id FROM tokens WHERE queue_id=? AND status='serving' AND appointment_id IS NOT NULL",
          q.id,
        ))
      )
        throw new ApiError(409, "ALREADY_SERVING", "Complete or skip the current patient first.");
      t = await one<TokenRow>(
        db,
        tokenSelect +
          " WHERE t.queue_id=? AND t.status='waiting' AND t.appointment_id IS NOT NULL AND a.status='scheduled' ORDER BY a.scheduled_at,t.id LIMIT 1",
        q.id,
      );
      if (!t) throw new ApiError(409, "NO_WAITING", "No patients waiting.");
      if (action === "call" && input.token !== t.token_code)
        throw new ApiError(
          409,
          "QUEUE_ORDER",
          "Call the first waiting patient to preserve queue order.",
        );
    } else
      t = input.token
        ? await one<TokenRow>(
            db,
            tokenSelect + " WHERE t.queue_id=? AND t.token_code=?",
            q.id,
            input.token,
          )
        : await one<TokenRow>(db, tokenSelect + " WHERE t.id=?", q.current_token_id ?? "");
    if (!t || !t.appointment_id)
      throw new ApiError(404, "TOKEN_NOT_FOUND", "This appointment token is no longer available.");
    if (!clinic.active) throw new ApiError(409, "CLINIC_INACTIVE", "This clinic is inactive.");
    if (action === "callNext" || action === "call") {
      await db
        .prepare(
          "UPDATE tokens SET status='serving',called_at=?,last_called_at=?,call_count=call_count+1,updated_at=? WHERE id=?",
        )
        .run(stamp, stamp, stamp, t.id);
      await db.prepare("UPDATE daily_queues SET current_token_id=? WHERE id=?").run(t.id, q.id);
    } else if (action === "done") {
      if (
        await one(db, "SELECT id FROM encounters WHERE token_id=? AND status='in_progress'", t.id)
      )
        throw new ApiError(
          409,
          "CONSULTATION_ACTIVE",
          "Complete the consultation to finish this token.",
        );
      if (t.status !== "serving" || q.current_token_id !== t.id)
        throw new ApiError(
          409,
          "INVALID_STATUS",
          "Only the currently serving patient can be completed.",
        );
      await db
        .prepare("UPDATE tokens SET status='completed',completed_at=?,updated_at=? WHERE id=?")
        .run(stamp, stamp, t.id);
      await db.prepare("UPDATE daily_queues SET current_token_id=NULL WHERE id=?").run(q.id);
      await db
        .prepare("UPDATE appointments SET status='completed',updated_at=? WHERE id=?")
        .run(stamp, t.appointment_id);
      await db
        .prepare(
          "INSERT INTO visits (id,clinic_id,patient_id,doctor_id,queue_id,token_id,completed_at) VALUES (?,?,?,?,?,?,?)",
        )
        .run(randomUUID(), clinicId, t.patient_id, user.id, q.id, t.id, stamp);
    } else if (action === "skip") {
      if (!["waiting", "serving"].includes(t.status))
        throw new ApiError(
          409,
          "INVALID_STATUS",
          "Only waiting or serving patients can be skipped.",
        );
      await db
        .prepare("UPDATE tokens SET status='skipped',skipped_at=?,updated_at=? WHERE id=?")
        .run(stamp, stamp, t.id);
      if (q.current_token_id === t.id)
        await db.prepare("UPDATE daily_queues SET current_token_id=NULL WHERE id=?").run(q.id);
    } else if (action === "requeue") {
      if (t.status !== "skipped")
        throw new ApiError(
          409,
          "INVALID_STATUS",
          "Only skipped tokens can be moved back to the queue.",
        );
      const order = (await one<{ n: number }>(
        db,
        "SELECT MAX(queue_order)+1 AS n FROM tokens WHERE queue_id=?",
        q.id,
      ))!.n;
      await db
        .prepare("UPDATE tokens SET status='waiting',queue_order=?,updated_at=? WHERE id=?")
        .run(order, stamp, t.id);
    } else if (action === "callAgain") {
      if (t.status !== "serving" || q.current_token_id !== t.id)
        throw new ApiError(409, "INVALID_STATUS", "Only the current patient can be called again.");
      await db
        .prepare(
          "UPDATE tokens SET last_called_at=?,call_count=call_count+1,updated_at=? WHERE id=?",
        )
        .run(stamp, stamp, t.id);
    }
    await db.prepare("UPDATE daily_queues SET updated_at=? WHERE id=?").run(stamp, q.id);
    await audit(db, user.id, "queue." + action, "token", t.id, clinicId);
    if (action === "callNext" || action === "call") {
      await notification(
        db,
        t.patient_id,
        "token.called",
        "Please proceed",
        "Your token is being called. Please proceed to the consultation area.",
        "queue",
        t.id,
        clinicId,
      );
      const next = await many<TokenRow>(
        db,
        tokenSelect +
          " WHERE t.queue_id=? AND t.status='waiting' AND a.status='scheduled' ORDER BY a.scheduled_at,t.id LIMIT 2",
        q.id,
      );
      for (const waiting of next)
        await notification(
          db,
          waiting.patient_id,
          "token.approaching",
          "Your turn is approaching",
          "Please be ready and check your queue position.",
          "queue",
          waiting.id,
          clinicId,
        );
    }
    return tokenValue((await one<TokenRow>(db, tokenSelect + " WHERE t.id=?", t.id))!);
  });
}
const settingsSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    publicName: z.string().trim().min(1).max(120),
    address: z.string().trim().min(1).max(250),
    phone: z.string().trim().min(1).max(30),
    department: z.string().trim().min(1).max(120),
    doctor: z.string().trim().min(1).max(120),
    opening: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    closing: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    prefix: z.string().regex(/^[A-Z]{1,5}$/),
    showNext: z.boolean(),
  })
  .strict()
  .refine((c) => c.opening < c.closing, { message: "Closing time must be after opening time." });
export async function saveSettings(
  db: Database,
  input: unknown,
  clinicId = "northstar",
  actorId?: string,
) {
  const data = z
      .object({ clinic: settingsSchema, avgMin: z.number().int().min(1).max(120) })
      .strict()
      .parse(input),
    c = data.clinic;
  return atomic(db, async () => {
    await db
      .prepare(
        "UPDATE clinics SET name=?,display_name=?,address=?,phone=?,department=?,doctor_name=?,opening_time=?,closing_time=?,average_consultation_minutes=?,token_prefix=?,public_display_show_next=?,updated_at=? WHERE id=?",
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
        (await one<ClinicRow>(db, "SELECT * FROM clinics WHERE id=?", clinicId))!
          .average_consultation_minutes,
        (await one<ClinicRow>(db, "SELECT * FROM clinics WHERE id=?", clinicId))!.token_prefix,
        c.showNext ? 1 : 0,
        new Date().toISOString(),
        clinicId,
      );
    if (actorId) await audit(db, actorId, "clinic.settings_updated", "clinic", clinicId, clinicId);
    return await clinicValue(db, clinicId);
  });
}

// Last 30 uninterrupted completed consultations; ignore invalid/very long timestamps.
// Five samples required; median resists outliers, rounded and clamped to 2–30 minutes.
// Five minutes is the internal fallback; appointment slot duration and legacy setting are unrelated.
export async function consultationEstimate(db: Database, clinicId: string) {
  const rows = await many<{ called_at: string; completed_at: string }>(
    db,
    "SELECT t.called_at,t.completed_at FROM tokens t JOIN daily_queues q ON q.id=t.queue_id WHERE q.clinic_id=? AND t.status='completed' AND t.called_at IS NOT NULL AND t.completed_at IS NOT NULL AND t.skipped_at IS NULL ORDER BY t.completed_at DESC LIMIT 30",
    clinicId,
  );
  const minutes = rows
    .map((t) => (Date.parse(t.completed_at) - Date.parse(t.called_at)) / 60000)
    .filter((n) => Number.isFinite(n) && n >= 0.5 && n <= 120)
    .sort((a, b) => a - b);
  if (minutes.length < 5) return 5;
  const mid = Math.floor(minutes.length / 2),
    median = minutes.length % 2 ? minutes[mid]! : (minutes[mid - 1]! + minutes[mid]!) / 2;
  return Math.min(30, Math.max(2, Math.round(median)));
}
