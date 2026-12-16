import { withAppointmentAttention } from "../services/appointment-attention.ts";
import { Router } from "express";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { atomic, one, many, type Database, type UserRow } from "../db/database.ts";
import { requireRole, ApiError } from "../middleware/auth.ts";
import { audit, authorizeClinic, idValue } from "../services/operations.ts";
import { listClinics, appointments, pruneStaleUnrespondedAppointments } from "../services/clinics.ts";
import { clinicDayKey } from "../../src/domain/queue.js";
import type { Notify } from "./queue.ts";
const like = (s: string) => "%" + s.replace(/[!%_]/g, (x) => "!" + x) + "%";
const scope = (v: unknown) => (!v || v === "all" ? "all" : idValue.parse(v));
const patientScope =
  "(?='all' OR EXISTS(SELECT 1 FROM encounters e WHERE e.patient_id=u.id AND e.clinic_id=?) OR EXISTS(SELECT 1 FROM appointments a WHERE a.patient_id=u.id AND a.clinic_id=?) OR EXISTS(SELECT 1 FROM tokens t JOIN daily_queues q ON q.id=t.queue_id WHERE t.patient_id=u.id AND q.clinic_id=?))";
const patientOnly =
  "u.role='patient' AND NOT EXISTS(SELECT 1 FROM staff_profiles s WHERE s.user_id=u.id)";
export async function appointmentFlow(db: Database, clinic: string, date?: string) {
  const day = clinicDayKey();
  const [rawAppointments, visits, tokens] = await Promise.all([
    appointments(db, clinic === "all" ? undefined : clinic, date),
    many<{ id: string; appointment_id: string; status: string }>(
      db,
      "SELECT id,appointment_id,status FROM encounters WHERE appointment_id IS NOT NULL AND (?='all' OR clinic_id=?)",
      clinic,
      clinic,
    ),
    many<{
      id: string;
      appointment_id: string;
      patient_id: string;
      clinic_id: string;
      status: string;
    }>(
      db,
      "SELECT t.id,t.appointment_id,t.patient_id,q.clinic_id,t.status FROM tokens t JOIN daily_queues q ON q.id=t.queue_id WHERE q.queue_date=? AND (?='all' OR q.clinic_id=?) AND t.status IN ('waiting','serving','skipped')",
      day,
      clinic,
      clinic,
    ),
  ]);
  const list = await withAppointmentAttention(db, rawAppointments, (a) => a.id);
  return list.map((a) => {
    const visit = visits.find((v) => v.appointment_id === a.id),
      token = a.scheduledAt.startsWith(day)
        ? tokens.find((t) => t.appointment_id === a.id)
        : undefined;
    return {
      ...a,
      visitId: visit?.id,
      visitStatus: visit?.status,
      tokenId: token?.id,
      tokenStatus: token?.status,
    };
  });
}
export function workflowRoutes(db: Database, notify: Notify) {
  const r = Router(),
    admin = requireRole(db, "admin");
    r.get("/staff/appointment-flow", requireRole(db), async (req, res) => {
      const u = res.locals["user"] as UserRow;
      const clinic = scope(req.query["clinicId"]);
  
      if (clinic === "all" && u.role !== "admin") {
        throw new ApiError(
          403,
          "CLINIC_FORBIDDEN",
          "A specific assigned clinic is required.",
        );
      }
  
      await authorizeClinic(db, u, clinic, ["receptionist", "nurse"]);
  
      res.json({
        success: true,
        data: await appointmentFlow(db, clinic),
      });
    });
  r.get("/admin/appointment-flow", admin, async (req, res) =>
    res.json({ success: true, data: await appointmentFlow(db, scope(req.query["clinicId"])) }),
  );
  r.get("/admin/today", admin, async (req, res) => {
    const clinic = scope(req.query["clinicId"]),
      day = clinicDayKey(),
      start = new Date(day + "T00:00:00+05:00").toISOString(),
      end = new Date(Date.parse(start) + 86400000).toISOString();
    const [clinics, a, queue, inProgress, completed, queueOnly] = await Promise.all([
      listClinics(db, true),
      appointmentFlow(db, clinic, day),
      many<{
        id: string;
        patient_id: string;
        patient_name: string;
        clinic_id: string;
        clinic_name: string;
        token_code: string;
        status: string;
        reason_for_visit: string;
      }>(
        db,
        "SELECT t.id,t.patient_id,u.full_name patient_name,q.clinic_id,c.name clinic_name,t.token_code,t.status,t.reason_for_visit FROM tokens t JOIN daily_queues q ON q.id=t.queue_id JOIN users u ON u.id=t.patient_id JOIN clinics c ON c.id=q.clinic_id JOIN appointments ap ON ap.id=t.appointment_id WHERE q.queue_date=? AND c.active=1 AND ap.status<>'cancelled' AND (?='all' OR q.clinic_id=?) ORDER BY ap.scheduled_at,t.id",
        day,
        clinic,
        clinic,
      ),
      many<{
        id: string;
        patient_id: string;
        patient_name: string;
        clinic_id: string;
        clinic_name: string;
      }>(
        db,
        "SELECT e.id,e.patient_id,u.full_name patient_name,e.clinic_id,c.name clinic_name FROM encounters e JOIN users u ON u.id=e.patient_id JOIN clinics c ON c.id=e.clinic_id WHERE e.status='in_progress' AND (?='all' OR e.clinic_id=?) ORDER BY e.visit_at",
        clinic,
        clinic,
      ),
      one<{ n: number }>(
        db,
        "SELECT CAST(COUNT(*) AS INTEGER) n FROM encounters WHERE status='completed' AND completed_at>=? AND completed_at<? AND (?='all' OR clinic_id=?)",
        start,
        end,
        clinic,
        clinic,
      ),
      one<{ n: number }>(
        db,
        "SELECT CAST(COUNT(*) AS INTEGER) n FROM tokens t JOIN daily_queues q ON q.id=t.queue_id WHERE q.queue_date=? AND t.status='completed' AND (?='all' OR q.clinic_id=?) AND NOT EXISTS(SELECT 1 FROM encounters e WHERE e.token_id=t.id)",
        day,
        clinic,
        clinic,
      ),
    ]);
    const active = clinics.filter((c) => c.active && (clinic === "all" || c.id === clinic));
    if (!active.length) {
      res.json({
        success: true,
        data: {
          date: day,
          clinics: [],
          setup: "clinic",
          unscheduled: [],
          appointments: [],
          queue: [],
          inProgress: [],
        },
      });
      return;
    }
    res.json({
      success: true,
      data: {
        completedToday: (completed?.n ?? 0) + (queueOnly?.n ?? 0),
        date: day,
        clinics: active,
        setup: "ready",
        unscheduled: [],
        appointments: a.sort((x, y) => x.scheduledAt.localeCompare(y.scheduledAt)),
        queue,
        inProgress,
      },
    });
  });
  r.get("/admin/conditions", admin, async (req, res) => {
    const clinic = scope(req.query["clinicId"]),
      q = z
        .string()
        .max(120)
        .parse(req.query["q"] ?? "");
    const data = await many(
      db,
      `SELECT c.id,c.name,CAST((SELECT COUNT(*) FROM patient_conditions pc JOIN users u ON u.id=pc.patient_id WHERE pc.condition_id=c.id AND ${patientOnly} AND ${patientScope}) AS INTEGER) count FROM conditions c WHERE c.active=1 AND LOWER(c.name) LIKE LOWER(?) ESCAPE '!' ORDER BY c.name`,
      clinic,
      clinic,
      clinic,
      clinic,
      like(q),
    );
    res.json({ success: true, data });
  });
  r.get("/admin/consultation-patients", admin, async (req, res) => {
    await pruneStaleUnrespondedAppointments(db);
    const q = z
      .string()
      .max(120)
      .parse(req.query["q"] ?? "")
      .trim()
      .toLowerCase();
    const targetAppointmentId = z
      .string()
      .max(100)
      .parse(req.query["appointmentId"] ?? "")
      .trim();
    const today = clinicDayKey();
    const [users, appts, encounters, rxItems, tags, attachTitles, docTitles] = await Promise.all([
      many<{
        id: string;
        full_name: string;
        email: string;
        phone: string;
        chronic_conditions: string | null;
        allergies: string | null;
      }>(
        db,
        `SELECT u.id,u.full_name,u.email,u.phone,p.chronic_conditions,p.allergies FROM users u LEFT JOIN patient_profiles p ON p.user_id=u.id WHERE ${patientOnly} ORDER BY u.full_name`,
      ),
      many<{
        id: string;
        clinic_id: string;
        clinic_name: string;
        patient_id: string;
        booked_name: string;
        patient_age: number | null;
        scheduled_at: string;
        status: string;
        reason: string;
        patient_notes: string;
      }>(
        db,
        "SELECT a.id,a.clinic_id,c.name clinic_name,a.patient_id,COALESCE(NULLIF(TRIM(ctx.patient_name),''),'') booked_name,ctx.patient_age,a.scheduled_at,CASE WHEN a.status='completed' THEN 'completed' WHEN a.status='cancelled' OR w.status='cancelled' THEN 'cancelled' ELSE 'scheduled' END status,a.reason,COALESCE(ctx.patient_notes,'') patient_notes FROM appointments a JOIN clinics c ON c.id=a.clinic_id LEFT JOIN appointment_workflow w ON w.appointment_id=a.id LEFT JOIN appointment_context ctx ON ctx.appointment_id=a.id ORDER BY a.scheduled_at DESC",
      ),
      many<{
        id: string;
        patient_id: string;
        clinic_id: string;
        clinic_name: string;
        appointment_id: string | null;
        token_id: string | null;
        visit_at: string;
        status: string;
        diagnosis: string;
        chief_complaint: string;
        patient_summary: string;
        treatment_plan: string;
        reason_for_visit: string;
        rx_instructions: string | null;
      }>(
        db,
        "SELECT e.id,e.patient_id,e.clinic_id,c.name clinic_name,e.appointment_id,e.token_id,e.visit_at,e.status,e.diagnosis,e.chief_complaint,e.patient_summary,e.treatment_plan,e.reason_for_visit,p.instructions rx_instructions FROM encounters e JOIN clinics c ON c.id=e.clinic_id LEFT JOIN prescriptions p ON p.encounter_id=e.id ORDER BY e.visit_at DESC",
      ),
      many<{ encounter_id: string; medicine: string }>(
        db,
        "SELECT p.encounter_id,i.medicine FROM prescription_items i JOIN prescriptions p ON p.id=i.prescription_id",
      ),
      many<{ patient_id: string; id: string; name: string }>(
        db,
        "SELECT pc.patient_id,c.id,c.name FROM patient_conditions pc JOIN conditions c ON c.id=pc.condition_id",
      ),
      many<{ appointment_id: string; patient_id: string; title: string; original_filename: string }>(
        db,
        "SELECT appointment_id,patient_id,title,original_filename FROM appointment_attachments WHERE status='ready'",
      ),
      many<{ patient_id: string; visit_id: string | null; title: string; original_filename: string }>(
        db,
        "SELECT patient_id,visit_id,title,original_filename FROM patient_documents WHERE status='ready'",
      ),
    ]);

    const medsByEncounter = new Map<string, string[]>();
    for (const m of rxItems) {
      const list = medsByEncounter.get(m.encounter_id) ?? [];
      list.push(m.medicine);
      medsByEncounter.set(m.encounter_id, list);
    }

    const encounterByAppointment = new Map<string, (typeof encounters)[number]>();
    const unlinkedEncountersByPatient = new Map<string, (typeof encounters)[number][]>();
    for (const e of encounters) {
      if (e.appointment_id) {
        encounterByAppointment.set(e.appointment_id, e);
      } else {
        const list = unlinkedEncountersByPatient.get(e.patient_id) ?? [];
        list.push(e);
        unlinkedEncountersByPatient.set(e.patient_id, list);
      }
    }

    const tagsByPatient = new Map<string, { id: string; name: string }[]>();
    for (const t of tags) {
      const list = tagsByPatient.get(t.patient_id) ?? [];
      list.push({ id: t.id, name: t.name });
      tagsByPatient.set(t.patient_id, list);
    }

    const attachByAppt = new Map<string, string[]>();
    for (const a of attachTitles) {
      const list = attachByAppt.get(a.appointment_id) ?? [];
      list.push(a.title, a.original_filename);
      attachByAppt.set(a.appointment_id, list);
    }

    const docsByPatient = new Map<string, string[]>();
    for (const d of docTitles) {
      const list = docsByPatient.get(d.patient_id) ?? [];
      list.push(d.title, d.original_filename);
      docsByPatient.set(d.patient_id, list);
    }

    type Bucket = {
      key: string;
      patientId: string;
      displayName: string;
      isAccountOwner: boolean;
      email: string;
      phone: string;
      clinicName: string | null;
      lastActivityAt: string | null;
      hasTodayAppointment: boolean;
      hasPastCompletedAppointment: boolean;
      completedRxCount: number;
      conditions: { id: string; name: string }[];
      appointments: {
        id: string;
        clinicId: string;
        clinicName: string;
        patientId: string;
        patientName: string;
        patientAge: number | null;
        scheduledAt: string;
        status: string;
        reason: string;
        patientNotes: string;
        visitId: string | null;
        visitStatus: string | null;
        diagnosis: string;
      }[];
      searchTexts: string[];
      completedSearchTexts: string[];
    };

    const userMap = new Map(users.map((u) => [u.id, u]));
    const buckets = new Map<string, Bucket>();

    const ensureBucket = (u: (typeof users)[number], displayName: string, isOwner: boolean) => {
      const norm = displayName.trim().replace(/\s+/g, " ").toLowerCase();
      const key = `${u.id}::${norm}`;
      let b = buckets.get(key);
      if (!b) {
        const conds = tagsByPatient.get(u.id) ?? [];
        b = {
          key,
          patientId: u.id,
          displayName: displayName.trim().replace(/\s+/g, " "),
          isAccountOwner: isOwner,
          email: u.email,
          phone: u.phone,
          clinicName: null,
          lastActivityAt: null,
          hasTodayAppointment: false,
          hasPastCompletedAppointment: false,
          completedRxCount: 0,
          conditions: conds,
          appointments: [],
          searchTexts: [
            displayName,
            u.email,
            u.phone,
            u.chronic_conditions ?? "",
            u.allergies ?? "",
            ...conds.map((c) => c.name),
            ...(docsByPatient.get(u.id) ?? []),
          ],
          completedSearchTexts: [
            displayName,
            u.email,
            u.phone,
            u.chronic_conditions ?? "",
            u.allergies ?? "",
            ...conds.map((c) => c.name),
            ...(docsByPatient.get(u.id) ?? []),
          ],
        };
        buckets.set(key, b);
      }
      return b;
    };

    for (const a of appts) {
      const u = userMap.get(a.patient_id);
      if (!u) continue;
      const displayName = u.full_name;
      const b = ensureBucket(u, displayName, true);
      const enc = encounterByAppointment.get(a.id);
      const meds = enc ? (medsByEncounter.get(enc.id) ?? []) : [];
      b.appointments.push({
        id: a.id,
        clinicId: a.clinic_id,
        clinicName: a.clinic_name,
        patientId: a.patient_id,
        patientName: displayName,
        patientAge: a.patient_age == null ? null : Number(a.patient_age),
        scheduledAt: a.scheduled_at,
        status: a.status,
        reason: a.reason,
        patientNotes: a.patient_notes,
        visitId: enc?.id ?? null,
        visitStatus: enc?.status ?? null,
        diagnosis: enc?.diagnosis ?? "",
      });
      const isToday = a.scheduled_at.slice(0, 10) === today && a.status !== "cancelled";
      const isTarget = Boolean(targetAppointmentId && a.id === targetAppointmentId);
      if (isToday || isTarget) {
        b.hasTodayAppointment = true;
        b.clinicName = a.clinic_name;
      }
      if (!b.clinicName) b.clinicName = a.clinic_name;
      if (!b.lastActivityAt || a.scheduled_at > b.lastActivityAt) b.lastActivityAt = a.scheduled_at;
      const isCompleted = a.status === "completed" || enc?.status === "completed";
      if (enc?.status === "completed") b.completedRxCount += 1;
      if (isCompleted) b.hasPastCompletedAppointment = true;
      const apptTexts = [
        a.clinic_name,
        a.reason,
        a.patient_notes,
        ...(attachByAppt.get(a.id) ?? []),
        ...(enc
          ? [
              enc.diagnosis,
              enc.chief_complaint,
              enc.patient_summary,
              enc.treatment_plan,
              enc.reason_for_visit,
              enc.rx_instructions ?? "",
              ...meds,
            ]
          : []),
      ];
      b.searchTexts.push(...apptTexts);
      if (isCompleted) {
        b.completedSearchTexts.push(...apptTexts);
      }
    }

    for (const u of users) {
      const ownerUnlinked = unlinkedEncountersByPatient.get(u.id) ?? [];
      if (ownerUnlinked.length > 0) {
        const b = ensureBucket(u, u.full_name, true);
        for (const enc of ownerUnlinked) {
          const meds = medsByEncounter.get(enc.id) ?? [];
          if (enc.status === "completed") {
            b.completedRxCount += 1;
            b.hasPastCompletedAppointment = true;
          }
          if (!b.clinicName) b.clinicName = enc.clinic_name;
          if (!b.lastActivityAt || enc.visit_at > b.lastActivityAt) b.lastActivityAt = enc.visit_at;
          const encTexts = [
            enc.clinic_name,
            enc.diagnosis,
            enc.chief_complaint,
            enc.patient_summary,
            enc.treatment_plan,
            enc.reason_for_visit,
            enc.rx_instructions ?? "",
            ...meds,
          ];
          b.searchTexts.push(...encTexts);
          if (enc.status === "completed") {
            b.completedSearchTexts.push(...encTexts);
          }
        }
      }
    }

    const result = Array.from(buckets.values())
      .filter((b) =>
        q
          ? b.hasPastCompletedAppointment &&
            b.completedSearchTexts.some((t) => t.toLowerCase().includes(q))
          : b.hasTodayAppointment,
      )
      .sort((a, b) => {
        if (a.lastActivityAt && b.lastActivityAt) {
          const cmp = b.lastActivityAt.localeCompare(a.lastActivityAt);
          if (cmp !== 0) return cmp;
        } else if (a.lastActivityAt) return -1;
        else if (b.lastActivityAt) return 1;
        return a.displayName.localeCompare(b.displayName);
      })
      .map(
        ({
          searchTexts: _s,
          completedSearchTexts: _cs,
          hasTodayAppointment: _t,
          hasPastCompletedAppointment: _pc,
          ...rest
        }) => rest,
      );

    res.json({ success: true, data: result });
  });

  r.get("/admin/patients/search", admin, async (req, res) => {
    const clinic = scope(req.query["clinicId"]),
      q = z
        .string()
        .max(120)
        .parse(req.query["q"] ?? ""),
      condition = z
        .string()
        .max(100)
        .parse(req.query["conditionId"] ?? ""),
      clinical = z
        .string()
        .max(120)
        .parse(req.query["clinical"] ?? "");
    const rows = await many<{
      id: string;
      full_name: string;
      email: string;
      phone: string;
      last_visit: string | null;
      clinic_name: string | null;
    }>(
      db,
      `SELECT u.id,u.full_name,u.email,u.phone,(SELECT MAX(e.visit_at) FROM encounters e WHERE e.patient_id=u.id AND (?='all' OR e.clinic_id=?)) last_visit,(SELECT c.name FROM encounters e JOIN clinics c ON c.id=e.clinic_id WHERE e.patient_id=u.id AND (?='all' OR e.clinic_id=?) ORDER BY e.visit_at DESC LIMIT 1) clinic_name FROM users u LEFT JOIN patient_profiles p ON p.user_id=u.id WHERE ${patientOnly} AND ${patientScope} AND (LOWER(u.full_name) LIKE LOWER(?) ESCAPE '!' OR LOWER(u.email) LIKE LOWER(?) ESCAPE '!' OR u.phone LIKE ? ESCAPE '!') AND (?='' OR EXISTS(SELECT 1 FROM patient_conditions pc WHERE pc.patient_id=u.id AND pc.condition_id=?)) AND (?='' OR LOWER(p.chronic_conditions) LIKE LOWER(?) ESCAPE '!' OR EXISTS(SELECT 1 FROM encounters e WHERE e.patient_id=u.id AND e.status='completed' AND (?='all' OR e.clinic_id=?) AND LOWER(e.diagnosis) LIKE LOWER(?) ESCAPE '!') OR EXISTS(SELECT 1 FROM patient_conditions pc JOIN conditions c ON c.id=pc.condition_id WHERE pc.patient_id=u.id AND LOWER(c.name) LIKE LOWER(?) ESCAPE '!')) ORDER BY last_visit DESC NULLS LAST,u.full_name LIMIT 200`,
      clinic,
      clinic,
      clinic,
      clinic,
      clinic,
      clinic,
      clinic,
      clinic,
      like(q),
      like(q),
      like(q),
      condition,
      condition,
      clinical,
      like(clinical),
      clinic,
      clinic,
      like(clinical),
      like(clinical),
    );
    const tags = await many<{ patient_id: string; id: string; name: string }>(
      db,
      "SELECT pc.patient_id,c.id,c.name FROM patient_conditions pc JOIN conditions c ON c.id=pc.condition_id",
    );
    res.json({
      success: true,
      data: rows.map((p) => ({
        ...p,
        conditions: tags
          .filter((t) => t.patient_id === p.id)
          .map((t) => ({ id: t.id, name: t.name })),
      })),
    });
  });
  async function patient(id: string) {
    if (!(await one(db, "SELECT u.id FROM users u WHERE u.id=? AND " + patientOnly, id)))
      throw new ApiError(404, "NOT_FOUND", "Patient not found.");
  }
  r.get("/admin/patients/:id/conditions", admin, async (req, res) => {
    const id = idValue.parse(req.params["id"]);
    await patient(id);
    res.json({
      success: true,
      data: await many(
        db,
        "SELECT c.id,c.name FROM patient_conditions pc JOIN conditions c ON c.id=pc.condition_id WHERE pc.patient_id=? ORDER BY c.name",
        id,
      ),
    });
  });
  r.post("/admin/patients/:id/conditions", admin, async (req, res) => {
    const pid = idValue.parse(req.params["id"]),
      name = z
        .object({ name: z.string().trim().min(1).max(120) })
        .strict()
        .parse(req.body)
        .name.replace(/\s+/g, " ");
    const data = await atomic(db, async () => {
      await patient(pid);
      const normalized = name.normalize("NFKC").toLowerCase();
      let c = await one<{ id: string; name: string }>(
        db,
        "SELECT id,name FROM conditions WHERE normalized_name=?",
        normalized,
      );
      const stamp = new Date().toISOString();
      if (!c) {
        c = { id: randomUUID(), name };
        await db
          .prepare("INSERT INTO conditions VALUES (?,?,?,1,?,?)")
          .run(c.id, name, normalized, stamp, stamp);
      }
      if (
        !(await one(
          db,
          "SELECT id FROM patient_conditions WHERE patient_id=? AND condition_id=?",
          pid,
          c.id,
        ))
      ) {
        const id = randomUUID();
        await db
          .prepare("INSERT INTO patient_conditions VALUES (?,?,?,'manual',?,?,?)")
          .run(id, pid, c.id, (res.locals["user"] as UserRow).id, stamp, stamp);
        await audit(db, res.locals["user"].id, "condition.added", "patient_condition", id, null);
      }
      return c;
    });
    notify("clinical:updated");
    res.json({ success: true, data });
  });
  r.delete("/admin/patients/:id/conditions/:conditionId", admin, async (req, res) => {
    const pid = idValue.parse(req.params["id"]),
      cid = idValue.parse(req.params["conditionId"]);
    await atomic(db, async () => {
      await patient(pid);
      const row = await one<{ id: string }>(
        db,
        "SELECT id FROM patient_conditions WHERE patient_id=? AND condition_id=?",
        pid,
        cid,
      );
      if (row) {
        await db.prepare("DELETE FROM patient_conditions WHERE id=?").run(row.id);
        await audit(
          db,
          res.locals["user"].id,
          "condition.removed",
          "patient_condition",
          row.id,
          null,
        );
      }
    });
    notify("clinical:updated");
    res.json({ success: true, data: { removed: true } });
  });
  return r;
}
