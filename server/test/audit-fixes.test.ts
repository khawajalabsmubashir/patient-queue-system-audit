import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createLocalApp } from "../app.ts";
import { testDoctorHours } from "./availability-fixture.ts";
import express from "express";
import cookieParser from "cookie-parser";
import { finalRoutes } from "../routes/final.ts";
import { SupabaseDocumentStorage } from "../services/document-storage.ts";
import { SupabaseRecoveryOtp } from "../services/supabase-recovery-otp.ts";

test("audit fixes: backend validation rejects oversized/SQL/script inputs and >5MB appointment upload prep", async () => {
  const app = createLocalApp({ log: () => {} });
  app.http.listen(0, "127.0.0.1");
  await once(app.http, "listening");
  const address = app.http.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}/api`;
  async function req(
    path: string,
    cookie = "",
    body?: unknown,
    method = body === undefined ? "GET" : "POST",
  ) {
    const r = await fetch(base + path, {
      method,
      headers: { Cookie: cookie, "Content-Type": "application/json", "X-QueueCare-Request": "1" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return {
      status: r.status,
      json: await r.json(),
      cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "",
    };
  }
  try {
    const sqlRes = await req("/auth/register", "", {
      fullName: "Robert'; DROP TABLE users;--",
      email: "sql@example.com",
      phone: "03001234567",
      password: "Password123!",
    });
    assert.equal(sqlRes.status, 400);

    const scriptRes = await req("/auth/register", "", {
      fullName: "<script>alert(1)</script>",
      email: "xss@example.com",
      phone: "03001234567",
      password: "Password123!",
    });
    assert.equal(scriptRes.status, 400);

    const longNameRes = await req("/auth/register", "", {
      fullName: "A".repeat(81),
      email: "long@example.com",
      phone: "03001234567",
      password: "Password123!",
    });
    assert.equal(longNameRes.status, 400);

    // Empty email error message + 50 char name cap
    const emptyEmailRes = await req("/auth/register", "", {
      fullName: "Valid Patient",
      email: "",
      phone: "03001234567",
      password: "Password123!",
    });
    assert.equal(emptyEmailRes.status, 400);
    assert.equal(emptyEmailRes.json.error.message, "Email is required.");

    const over50Res = await req("/auth/register", "", {
      fullName: "A".repeat(51),
      email: "over50@example.com",
      phone: "03001234567",
      password: "Password123!",
    });
    assert.equal(over50Res.status, 400);

    const exact50Res = await req("/auth/register", "", {
      fullName: "A".repeat(50),
      email: "exact50@example.com",
      phone: "03001234567",
      password: "Password123!",
    });
    assert.equal(exact50Res.status, 201);

    const longPhoneRes = await req("/auth/register", "", {
      fullName: "Valid Patient",
      email: "phone@example.com",
      phone: "1".repeat(25),
      password: "Password123!",
    });
    assert.equal(longPhoneRes.status, 400);

    // BUG-02: spaces-only password rejected
    const spacesPwRes = await req("/auth/register", "", {
      fullName: "Spaces Password Patient",
      email: "spaces@example.com",
      phone: "03001234567",
      password: "         ",
    });
    assert.equal(spacesPwRes.status, 400);

    // BUG-04: 1-char and 2-char names rejected
    const oneCharRes = await req("/auth/register", "", {
      fullName: "A",
      email: "onechar@example.com",
      phone: "03001234567",
      password: "Password123!",
    });
    assert.equal(oneCharRes.status, 400);

    const twoCharRes = await req("/auth/register", "", {
      fullName: "Ab",
      email: "twochar@example.com",
      phone: "03001234567",
      password: "Password123!",
    });
    assert.equal(twoCharRes.status, 400);

    // BUG-07: special-characters-only name rejected
    const specialCharsRes = await req("/auth/register", "", {
      fullName: "@#$%^&&^%$#",
      email: "special@example.com",
      phone: "03001234567",
      password: "Password123!",
    });
    assert.equal(specialCharsRes.status, 400);

    // BUG-06 (expected behavior): distinct emails may share Full name regardless of case, while duplicate emails are rejected case-insensitively
    const sameName1 = await req("/auth/register", "", {
      fullName: "Teststaff",
      email: "teststaff1@example.com",
      phone: "03001234567",
      password: "Password123!",
    });
    assert.equal(sameName1.status, 201);
    const sameName2 = await req("/auth/register", "", {
      fullName: "teststaff",
      email: "teststaff2@example.com",
      phone: "03001234567",
      password: "Password123!",
    });
    assert.equal(sameName2.status, 201);
    const dupEmailCase = await req("/auth/register", "", {
      fullName: "Another Name",
      email: "TESTSTAFF1@example.com",
      phone: "03001234567",
      password: "Password123!",
    });
    assert.equal(dupEmailCase.status, 409);

    const okPatient = await req("/auth/register", "", {
      fullName: "Valid Patient",
      email: "valid-audit@example.com",
      phone: "+923001234567",
      password: "Password123!",
    });
    assert.equal(okPatient.status, 201);

    // > 5MB upload preparation rejected by Zod fileSchema
    const bigUpload = await req("/appointments/any-id/attachments", okPatient.cookie, {
      type: "lab_report",
      title: "MRI Scan",
      filename: "mri-scan.pdf",
      mime: "application/pdf",
      size: 5 * 1024 * 1024 + 1,
    });
    assert.equal(bigUpload.status, 400);

    // Receptionist appointment booking for first-time registered patient & new walk-in patient
    await testDoctorHours(app.db, "northstar");
    const admin = await req("/auth/login", "", {
      email: process.env["QUEUECARE_ADMIN_EMAIL"] ?? "admin@queuecare.local",
      password: process.env["QUEUECARE_ADMIN_PASSWORD"] ?? "QueueCareAdmin123!",
      portal: "staff",
    });
    assert.equal(admin.status, 200);

    const createReception = await req("/admin/staff", admin.cookie, {
      fullName: "Desk Receptionist",
      email: "desk-audit@example.com",
      phone: "03001234567",
      role: "receptionist",
      clinicIds: ["northstar"],
      password: "StaffPassword123!",
      active: true,
    });
    assert.equal(createReception.status, 201);

    const reception = await req("/auth/login", "", {
      email: "desk-audit@example.com",
      password: "StaffPassword123!",
      portal: "staff",
    });
    assert.equal(reception.status, 200);

    const targetDate = "2030-01-07";
    const slotsRes = await req("/appointments/available-slots?clinicId=northstar&date=" + targetDate, reception.cookie);
    assert.equal(slotsRes.status, 200);
    const firstSlot = slotsRes.json.data.slots[0]?.value ?? `${targetDate}T09:00`;
    const secondSlot = slotsRes.json.data.slots[1]?.value ?? `${targetDate}T09:15`;

    const firstVisitRes = await req("/staff/appointments?clinicId=northstar", reception.cookie, {
      patientId: okPatient.json.data.id,
      scheduledAt: firstSlot,
      reason: "Arrived at clinic desk",
    });
    assert.equal(firstVisitRes.status, 201);

    const badWalkInRes = await req("/staff/appointments?clinicId=northstar", reception.cookie, {
      walkIn: {
        fullName: "Walkin'; DROP TABLE users;--",
        phone: "03009876543",
      },
      scheduledAt: secondSlot,
      reason: "",
    });
    assert.equal(badWalkInRes.status, 400);

    const walkInRes = await req("/staff/appointments?clinicId=northstar", reception.cookie, {
      walkIn: {
        fullName: "Walkin Visitor",
        phone: "03009876543",
        email: "walkin-visitor@example.com",
      },
      scheduledAt: secondSlot,
      reason: "Walk-in consultation",
    });
    assert.equal(walkInRes.status, 201);

    const wrongClinicRes = await req("/staff/appointments?clinicId=unassigned", reception.cookie, {
      patientId: okPatient.json.data.id,
      scheduledAt: secondSlot,
      reason: "",
    });
    assert.equal(wrongClinicRes.status, 403);

    // BUG-10: Reject reusing current password as new password
    const samePwRes = await req("/account/password", okPatient.cookie, {
      currentPassword: "Password123!",
      newPassword: "Password123!",
    }, "PUT");
    assert.equal(samePwRes.status, 400);
    assert.equal(samePwRes.json.error.message, "New password must be different from the current password.");

    // BUG-22 & BUG-23: /patient/appointments & /patient/summary return nearest upcoming appointments in ascending order with clinic_id
    const listApptsRes = await req("/patient/appointments", okPatient.cookie);
    assert.equal(listApptsRes.status, 200);
    const listAppts = listApptsRes.json.data as Array<{ status: string; scheduledAt: string }>;
    const activeUpcoming = listAppts.filter((a) => ["scheduled", "confirmed", "checked_in"].includes(a.status));
    for (let i = 1; i < activeUpcoming.length; i++) {
      assert.ok(activeUpcoming[i - 1]!.scheduledAt <= activeUpcoming[i]!.scheduledAt);
    }
    const summaryRes = await req("/patient/summary", okPatient.cookie);
    assert.equal(summaryRes.status, 200);
    assert.ok(Array.isArray(summaryRes.json.data.appointments));

    // BUG-11: Repeated wrong password attempts always return clear error & lock after 5 attempts
    for (let attempt = 1; attempt <= 7; attempt++) {
      const failLogin = await req("/auth/login", "", {
        email: "valid-audit@example.com",
        password: "WrongPassword999!",
        portal: "patient",
      });
      assert.equal(failLogin.status, attempt >= 5 ? 429 : 401);
      assert.ok(typeof failLogin.json.error.message === "string" && failLogin.json.error.message.length > 0);
    }
  } finally {
    await app.close();
  }
});

test("document storage supports sb_secret_ keys and auto-creates missing bucket on 404", async () => {
  const prevUrl = process.env["SUPABASE_URL"];
  const prevSecret = process.env["SUPABASE_SECRET_KEY"];
  const prevFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; auth?: string; apikey?: string }> = [];
  let signAttempt = 0;

  process.env["SUPABASE_URL"] = "https://example.supabase.co/";
  process.env["SUPABASE_SECRET_KEY"] = "sb_secret_test_key_12345";
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const h = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url: String(input), method: init?.method ?? "GET", auth: h["Authorization"], apikey: h["apikey"] });
    if (String(input).includes("/storage/v1/object/upload/sign/")) {
      signAttempt++;
      if (signAttempt === 1) {
        return new Response(JSON.stringify({ statusCode: "404", error: "The related resource does not exist", message: "The related resource does not exist" }), { status: 400 });
      }
      return new Response(JSON.stringify({ url: "/object/upload/sign/queuecare-medical/file.pdf?token=abc" }), { status: 200 });
    }
    if (String(input).endsWith("/storage/v1/bucket/queuecare-medical")) {
      return new Response(JSON.stringify({ error: "Bucket not found" }), { status: 404 });
    }
    if (String(input).endsWith("/storage/v1/bucket")) {
      return new Response(JSON.stringify({ name: "queuecare-medical" }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  }) as typeof fetch;

  try {
    const storage = new SupabaseDocumentStorage();
    const uploadUrl = await storage.uploadUrl("appointments/a1/f1");
    assert.equal(uploadUrl, "https://example.supabase.co/storage/v1/object/upload/sign/queuecare-medical/file.pdf?token=abc");
    assert.equal(calls.length, 4);
    assert.equal(calls[0]!.apikey, "sb_secret_test_key_12345");
    assert.equal(calls[0]!.auth, undefined);
    assert.ok(calls[1]!.url.endsWith("/storage/v1/bucket/queuecare-medical"));
    assert.ok(calls[2]!.url.endsWith("/storage/v1/bucket"));
  } finally {
    globalThis.fetch = prevFetch;
    if (prevUrl === undefined) delete process.env["SUPABASE_URL"];
    else process.env["SUPABASE_URL"] = prevUrl;
    if (prevSecret === undefined) delete process.env["SUPABASE_SECRET_KEY"];
    else process.env["SUPABASE_SECRET_KEY"] = prevSecret;
  }
});

test("account password-otp routes validate 6-digit codes, reject same password, and update via verified token", async () => {
  const baseApp = createLocalApp({ log: () => {} });
  const otpCalls: string[] = [];
  const customRouter = finalRoutes(
    baseApp.db,
    () => {},
    {
      async sendRecoveryOtp(u) {
        otpCalls.push("send:" + u.email);
      },
      async verifyRecoveryOtp(email, code) {
        otpCalls.push("verify:" + email + ":" + code);
        return { recoveryToken: "supa-token-xyz" };
      },
      async verifyAndSyncRecoveryToken(token, email) {
        otpCalls.push("sync:" + token + ":" + email);
      },
    },
  );
  const host = express();
  host.use(express.json());
  host.use(cookieParser());
  host.use("/api", baseApp.expressApp);
  const mounted = express();
  mounted.use(express.json());
  mounted.use(cookieParser());
  mounted.use("/api", customRouter);
  // Register and obtain a cookie via baseApp first
  baseApp.http.listen(0, "127.0.0.1");
  await once(baseApp.http, "listening");
  const baseAddr = baseApp.http.address();
  assert.ok(baseAddr && typeof baseAddr !== "string");
  const baseApi = `http://127.0.0.1:${baseAddr.port}/api`;

  const customServer = mounted.listen(0, "127.0.0.1");
  await once(customServer, "listening");
  const customAddr = customServer.address();
  assert.ok(customAddr && typeof customAddr !== "string");
  const otpApi = `http://127.0.0.1:${customAddr.port}/api`;

  try {
    const reg = await fetch(baseApi + "/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-QueueCare-Request": "1" },
      body: JSON.stringify({
        fullName: "Otp Patient",
        email: "otp-patient@example.com",
        phone: "03001234567",
        password: "OldPassword123!",
      }),
    });
    assert.equal(reg.status, 201);
    const cookie = reg.headers.get("set-cookie")?.split(";")[0] ?? "";

    const sendRes = await fetch(otpApi + "/account/password-otp/send", {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(sendRes.status, 200);

    const badVerify = await fetch(otpApi + "/account/password-otp/verify", {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ code: "abc" }),
    });
    assert.equal(badVerify.status, 400);

    const okVerify = await fetch(otpApi + "/account/password-otp/verify", {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ code: "123456" }),
    });
    assert.equal(okVerify.status, 200);
    const verifyJson = (await okVerify.json()) as { data: { recoveryToken: string } };
    assert.equal(verifyJson.data.recoveryToken, "supa-token-xyz");

    const samePw = await fetch(otpApi + "/account/password-otp", {
      method: "PUT",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ recoveryToken: "supa-token-xyz", newPassword: "OldPassword123!" }),
    });
    assert.equal(samePw.status, 400);

    const changedPw = await fetch(otpApi + "/account/password-otp", {
      method: "PUT",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ recoveryToken: "supa-token-xyz", newPassword: "BrandNewPassword123!" }),
    });
    assert.equal(changedPw.status, 200);
    assert.deepEqual(otpCalls, [
      "send:otp-patient@example.com",
      "verify:otp-patient@example.com:123456",
      "sync:supa-token-xyz:otp-patient@example.com",
    ]);
  } finally {
    customServer.close();
    await baseApp.close();
  }
});

test("SupabaseRecoveryOtp uses /auth/v1/otp (Magic Link template) and verifies type: email without colliding with Reset Password", async () => {
  const prevUrl = process.env["SUPABASE_URL"];
  const prevSecret = process.env["SUPABASE_SECRET_KEY"];
  const prevAnon = process.env["SUPABASE_ANON_KEY"];
  const prevFetch = globalThis.fetch;
  const requests: Array<{ url: string; method: string; body?: unknown }> = [];

  process.env["SUPABASE_URL"] = "https://example.supabase.co/";
  process.env["SUPABASE_SECRET_KEY"] = "sb_secret_test_key";
  process.env["SUPABASE_ANON_KEY"] = "anon_test_key";

  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    requests.push({ url, method: init?.method ?? "GET", body });
    if (url.endsWith("/auth/v1/admin/users")) {
      return new Response(JSON.stringify({ id: "supa-u1" }), { status: 200 });
    }
    if (url.endsWith("/auth/v1/otp")) {
      return new Response("{}", { status: 200 });
    }
    if (url.endsWith("/auth/v1/verify")) {
      return new Response(
        JSON.stringify({ access_token: "supa-jwt-123", user: { email: "patient@example.com" } }),
        { status: 200 },
      );
    }
    if (url.endsWith("/auth/v1/user") && (init?.method ?? "GET") === "GET") {
      return new Response(JSON.stringify({ id: "supa-u1", email: "patient@example.com" }), {
        status: 200,
      });
    }
    if (url.endsWith("/auth/v1/user") && init?.method === "PUT") {
      return new Response("{}", { status: 200 });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  try {
    const svc = new SupabaseRecoveryOtp();
    await svc.sendRecoveryOtp({ email: "patient@example.com", fullName: "Test Patient" });
    const { recoveryToken } = await svc.verifyRecoveryOtp("patient@example.com", "482913");
    assert.equal(recoveryToken, "supa-jwt-123");
    await svc.verifyAndSyncRecoveryToken(recoveryToken, "patient@example.com", "NewSecurePass123!");

    assert.equal(requests[0]!.url, "https://example.supabase.co/auth/v1/admin/users");
    assert.equal(requests[1]!.url, "https://example.supabase.co/auth/v1/otp");
    assert.deepEqual(requests[1]!.body, {
      email: "patient@example.com",
      create_user: true,
      data: { full_name: "Test Patient" },
    });
    assert.equal(requests[2]!.url, "https://example.supabase.co/auth/v1/verify");
    assert.deepEqual(requests[2]!.body, {
      email: "patient@example.com",
      token: "482913",
      type: "email",
    });
    assert.equal(requests[3]!.url, "https://example.supabase.co/auth/v1/user");
    assert.equal(requests[3]!.method, "GET");
    assert.equal(requests[4]!.url, "https://example.supabase.co/auth/v1/user");
    assert.equal(requests[4]!.method, "PUT");
    assert.deepEqual(requests[4]!.body, { password: "NewSecurePass123!" });
  } finally {
    globalThis.fetch = prevFetch;
    if (prevUrl === undefined) delete process.env["SUPABASE_URL"];
    else process.env["SUPABASE_URL"] = prevUrl;
    if (prevSecret === undefined) delete process.env["SUPABASE_SECRET_KEY"];
    else process.env["SUPABASE_SECRET_KEY"] = prevSecret;
    if (prevAnon === undefined) delete process.env["SUPABASE_ANON_KEY"];
    else process.env["SUPABASE_ANON_KEY"] = prevAnon;
  }
});
