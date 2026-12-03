import { ApiError } from "../middleware/auth.ts";

export interface RecoveryOtpService {
  sendRecoveryOtp(user: { email: string; fullName: string }): Promise<void>;
  verifyRecoveryOtp(email: string, code: string): Promise<{ recoveryToken: string }>;
  verifyAndSyncRecoveryToken(
    recoveryToken: string,
    expectedEmail: string,
    newPassword: string,
  ): Promise<void>;
}

function supabaseAuthConfig() {
  const rawUrl = process.env["SUPABASE_URL"]?.trim() ?? "";
  const secretKey =
    process.env["SUPABASE_SECRET_KEY"]?.trim() ||
    process.env["SUPABASE_SERVICE_ROLE_KEY"]?.trim() ||
    "";
  const publicKey =
    process.env["SUPABASE_ANON_KEY"]?.trim() ||
    process.env["SUPABASE_PUBLISHABLE_KEY"]?.trim() ||
    process.env["VITE_SUPABASE_ANON_KEY"]?.trim() ||
    process.env["VITE_SUPABASE_PUBLISHABLE_KEY"]?.trim() ||
    secretKey;
  if (!rawUrl || !publicKey) {
    throw new ApiError(
      503,
      "EMAIL_UNAVAILABLE",
      "Email verification is temporarily unavailable. Please contact the clinic.",
    );
  }
  return {
    baseUrl: rawUrl.replace(/\/+$/, ""),
    secretKey,
    authKey: publicKey,
  };
}

function adminHeaders(secretKey: string): Record<string, string> {
  const headers: Record<string, string> = {
    apikey: secretKey,
    "Content-Type": "application/json",
  };
  if (!secretKey.startsWith("sb_secret_") && secretKey.split(".").length === 3) {
    headers["Authorization"] = "Bearer " + secretKey;
  }
  return headers;
}

export class SupabaseRecoveryOtp implements RecoveryOtpService {
  async sendRecoveryOtp(user: { email: string; fullName: string }): Promise<void> {
    const { baseUrl, secretKey, authKey } = supabaseAuthConfig();
    if (secretKey) {
      // Ensure local Postgres-registered patients exist and are confirmed in Supabase Auth
      // so POST /auth/v1/otp always triggers the Magic Link ({{ .Token }}) template.
      const createRes = await fetch(baseUrl + "/auth/v1/admin/users", {
        method: "POST",
        signal: AbortSignal.timeout(15000),
        headers: adminHeaders(secretKey),
        body: JSON.stringify({
          email: user.email,
          email_confirm: true,
          user_metadata: { full_name: user.fullName },
        }),
      });
      if (!createRes.ok && createRes.status !== 422) {
        console.error("QueueCare Supabase admin user ensure failed", createRes.status);
      }
    }

    const r = await fetch(baseUrl + "/auth/v1/otp", {
      method: "POST",
      signal: AbortSignal.timeout(20000),
      headers: {
        apikey: authKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: user.email,
        create_user: true,
        data: { full_name: user.fullName },
      }),
    });
    if (!r.ok) {
      console.error("QueueCare Supabase email OTP send failed", r.status);
      if (r.status === 429) {
        throw new ApiError(
          429,
          "EMAIL_RATE_LIMIT",
          "Email sending limit reached. Please wait or configure Custom SMTP in Supabase Authentication settings.",
        );
      }
      throw new ApiError(
        502,
        "EMAIL_DELIVERY_FAILED",
        "Unable to send verification email right now. Please try again in a moment.",
      );
    }
  }

  async verifyRecoveryOtp(email: string, code: string): Promise<{ recoveryToken: string }> {
    const { baseUrl, authKey } = supabaseAuthConfig();
    const r = await fetch(baseUrl + "/auth/v1/verify", {
      method: "POST",
      signal: AbortSignal.timeout(20000),
      headers: {
        apikey: authKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email,
        token: code,
        type: "email",
      }),
    });
    if (!r.ok) {
      throw new ApiError(
        400,
        "INVALID_OTP",
        "Invalid or expired 6-digit verification code. Please check your email and try again.",
      );
    }
    const data = (await r.json()) as {
      access_token?: string;
      user?: { email?: string };
    };
    if (
      !data.access_token ||
      (data.user?.email ?? "").trim().toLowerCase() !== email.trim().toLowerCase()
    ) {
      throw new ApiError(
        400,
        "INVALID_OTP",
        "Invalid or expired 6-digit verification code. Please request a new code.",
      );
    }
    return { recoveryToken: data.access_token };
  }

  async verifyAndSyncRecoveryToken(
    recoveryToken: string,
    expectedEmail: string,
    newPassword: string,
  ): Promise<void> {
    const { baseUrl, secretKey, authKey } = supabaseAuthConfig();
    const verifyRes = await fetch(baseUrl + "/auth/v1/user", {
      method: "GET",
      signal: AbortSignal.timeout(15000),
      headers: {
        apikey: authKey,
        Authorization: "Bearer " + recoveryToken,
      },
    });
    if (!verifyRes.ok) {
      throw new ApiError(
        400,
        "INVALID_OTP",
        "Your email verification has expired. Please verify your email code again.",
      );
    }
    const supaUser = (await verifyRes.json()) as { id?: string; email?: string };
    if ((supaUser.email ?? "").trim().toLowerCase() !== expectedEmail.trim().toLowerCase()) {
      throw new ApiError(
        400,
        "INVALID_OTP",
        "Verification does not match your account email. Please try again.",
      );
    }
    try {
      const updateRes = await fetch(baseUrl + "/auth/v1/user", {
        method: "PUT",
        signal: AbortSignal.timeout(15000),
        headers: {
          apikey: authKey,
          Authorization: "Bearer " + recoveryToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ password: newPassword }),
      });
      if (!updateRes.ok && secretKey && supaUser.id) {
        await fetch(baseUrl + "/auth/v1/admin/users/" + encodeURIComponent(supaUser.id), {
          method: "PUT",
          signal: AbortSignal.timeout(15000),
          headers: adminHeaders(secretKey),
          body: JSON.stringify({ password: newPassword }),
        });
      }
    } catch {
      /* QueueCare updates its PostgreSQL bcrypt password_hash authoritatively. */
    }
  }
}
