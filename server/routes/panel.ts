import { Router } from "express";
import { z } from "zod";
import { requireRole } from "../middleware/auth.ts";
import type { Database, UserRow } from "../db/database.ts";
import {
  panelOverview,
  panelClinics,
  panelPatients,
  panelPatientDetail,
  submitPanelPrescription,
  attachPanelReport,
  reschedulePanelAppointment,
  panelAnalytics,
  savePanelExpenses,
  panelProfile,
  savePanelProfile,
  savePanelClinic,
} from "../services/panel.ts";
import { clinicDayKey } from "../../src/domain/queue.js";
import type { Notify } from "./queue.ts";
export function panelRoutes(db: Database, notify: Notify) {
  const r = Router(),
    admin = requireRole(db, "admin");
  const user = (res: import("express").Response) => res.locals["user"] as UserRow;
  const id = (req: import("express").Request) =>
    z.string().min(1).max(100).parse(req.params["id"]);
  const send = (res: import("express").Response, data: unknown) => {
    notify("panel:updated");
    res.json({ success: true, data });
  };
  r.get("/panel/profile", admin, async (_req, res) =>
    res.json({ success: true, data: await panelProfile(db, user(res).id) }),
  );
  r.put("/panel/profile", admin, async (req, res) =>
    send(res, await savePanelProfile(db, user(res).id, req.body)),
  );
  r.get("/panel/overview", admin, async (_req, res) =>
    res.json({ success: true, data: await panelOverview(db, user(res).id) }),
  );
  r.get("/panel/clinics", admin, async (_req, res) =>
    res.json({ success: true, data: await panelClinics(db) }),
  );
  r.post("/panel/clinics", admin, async (req, res) =>
    send(res, { id: await savePanelClinic(db, user(res).id, req.body) }),
  );
  r.put("/panel/clinics/:id", admin, async (req, res) =>
    send(res, { id: await savePanelClinic(db, user(res).id, req.body, id(req)) }),
  );
  r.get("/panel/patients", admin, async (_req, res) =>
    res.json({ success: true, data: await panelPatients(db) }),
  );
  r.get("/panel/patients/:id", admin, async (req, res) =>
    res.json({ success: true, data: await panelPatientDetail(db, id(req)) }),
  );
  r.post("/panel/patients/:id/prescriptions", admin, async (req, res) =>
    send(res, await submitPanelPrescription(db, id(req), user(res).id, req.body)),
  );
  r.post("/panel/patients/:id/reports", admin, async (req, res) =>
    send(res, await attachPanelReport(db, id(req), user(res).id, req.body)),
  );
  r.put("/panel/appointments/:id", admin, async (req, res) =>
    send(res, await reschedulePanelAppointment(db, id(req), user(res).id, req.body)),
  );
  r.get("/panel/analytics", admin, async (req, res) => {
    const month = z
      .string()
      .regex(/^\d{4}-\d{2}$/)
      .parse(req.query["month"] ?? clinicDayKey().slice(0, 7));
    res.json({ success: true, data: await panelAnalytics(db, month) });
  });
  r.put("/panel/expenses", admin, async (req, res) =>
    send(res, await savePanelExpenses(db, user(res).id, req.body)),
  );
  return r;
}
