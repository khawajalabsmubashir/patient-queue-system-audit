import { Link } from "@tanstack/react-router";
import type { PrintBrandingData } from "@/types/clinical-workflow";
import { AppointmentSlotPicker } from "@/components/appointment-slot-picker";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "@/api/client";
import { useClinicContext } from "@/providers/clinic-provider";
import { Btn, Field, PageHeader } from "@/components/qc";
import { useClinicalData, ClinicalLoading } from "@/components/clinical";
import { validatePassword } from "@/domain/input-validation";
import { friendlyError } from "@/services/errors";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { AppointmentStatusBadge } from "@/components/appointment-tokens";
import { formatDateOnly, formatDateTime } from "@/domain/date-format";
import { Check, Lock, Search } from "lucide-react";
import { beginGoogleLogin } from "@/services/auth";

const today = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

export function GlobalSearch() {
  const [open, setOpen] = useState(false),
    [term, setTerm] = useState(""),
    [results, setResults] = useState<
      { id: string; label: string; detail: string; type: string; href: string }[]
    >([]),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(false);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((x) => !x);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    if (!open || term.trim().length < 2) {
      setResults([]);
      return;
    }
    const c = new AbortController();
    setLoading(true);
    const t = setTimeout(() => {
      api<typeof results>("/admin/search?q=" + encodeURIComponent(term.trim()), {
        signal: c.signal,
      })
        .then((r) => {
          setResults(r);
          setError("");
        })
        .catch((e) => {
          if (!c.signal.aborted) setError(friendlyError(e));
        })
        .finally(() => {
          if (!c.signal.aborted) setLoading(false);
        });
    }, 250);
    return () => {
      clearTimeout(t);
      c.abort();
    };
  }, [term, open]);
  return (
    <>
      <Btn
        variant="secondary"
        onClick={() => setOpen(true)}
        aria-label="Search Neuro Spine Care Center (Control K)"
        className="size-10 shrink-0 px-0 sm:h-10 sm:w-auto sm:px-3.5"
      >
        <Search className="size-4 shrink-0" aria-hidden="true" />
        <span className="hidden sm:inline">Search</span>
      </Btn>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>Search Neuro Spine Care Center</DialogTitle>
          <DialogDescription>
            Patients, phone, email, appointments, invoices, tokens and clinics.
          </DialogDescription>
          <Field
            label="Search"
            autoFocus
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            placeholder="Name, phone, invoice or token"
          />
          {error && <p role="alert">{error}</p>}
          <div aria-live="polite" className="max-h-80 overflow-y-auto">
            {loading && term.length >= 2 ? (
              <p className="p-3 text-sm">Searching…</p>
            ) : (
              results.map((x) => (
                <a
                  className="block rounded-lg p-3 hover:bg-muted focus:bg-muted"
                  href={x.href}
                  key={x.type + x.id}
                >
                  <span className="block text-sm font-medium break-all">{x.label}</span>
                  <span className="text-xs text-muted-foreground break-all">
                    {x.type} · {x.detail}
                  </span>
                </a>
              ))
            )}
            {!loading && term.length >= 2 && !results.length && !error && (
              <p className="p-3 text-sm">No matches found.</p>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
interface FollowUp {
  id: string;
  clinic_id: string;
  patient_id: string;
  patient_name: string;
  clinic_name: string;
  visit_at: string;
  follow_up_date: string;
  instructions: string;
  status: string;
}
export function FollowUps() {
  const { selected } = useClinicContext(),
    remote = useClinicalData<FollowUp[]>(
      "/admin/follow-ups?clinicId=" + encodeURIComponent(selected),
    ),
    [bucket, setBucket] = useState("today"),
    [editing, setEditing] = useState<FollowUp | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const rows = remote.data?.filter((f) => {
    const d = String(f.follow_up_date).slice(0, 10);
    return bucket === "completed"
      ? f.status === "completed"
      : f.status !== "completed" &&
          (bucket === "overdue" ? d < today() : bucket === "today" ? d === today() : d > today());
  });
  async function action(id: string, body: unknown) {
    setBusy(true);
    setError("");
    try {
      await api("/admin/follow-ups/" + id, { method: "PUT", body });
      remote.reload();
      setEditing(null);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageHeader
        title="Follow-ups"
        sub="Doctor-written follow-up recommendations across clinics."
      />
      <div className="mb-5 flex flex-wrap gap-2">
        {["overdue", "today", "upcoming", "completed"].map((x) => (
          <Btn
            variant={bucket === x ? "primary" : "secondary"}
            key={x}
            onClick={() => setBucket(x)}
          >
            {x}
          </Btn>
        ))}
      </div>
      {error && (
        <p role="alert" className="mb-3 text-destructive">
          {error}
        </p>
      )}
      {!remote.data ? (
        <ClinicalLoading error={remote.error} retry={remote.reload} />
      ) : (
        <div className="surface divide-y divide-border">
          {rows?.map((f) => (
            <article key={f.id} className="space-y-3 p-5">
              <a
                className="font-medium text-primary"
                href={"/admin/patient-record/" + encodeURIComponent(f.patient_id)}
              >
                {f.patient_name}
              </a>
              <p className="text-sm text-muted-foreground">
                {f.clinic_name} · Follow-up {String(f.follow_up_date).slice(0, 10)} · Last visit{" "}
                {formatDateOnly(f.visit_at)} · {f.status}
              </p>
              <p className="whitespace-pre-wrap break-words text-sm">
                {f.instructions || "Follow-up visit recommended."}
              </p>
              {f.status !== "completed" && (
                <div className="flex flex-wrap gap-2">
                  <Btn
                    disabled={busy}
                    variant="secondary"
                    onClick={() => void action(f.id, { action: "contacted" })}
                  >
                    Mark contacted
                  </Btn>
                  <Btn disabled={busy} variant="secondary" onClick={() => setEditing(f)}>
                    Book / reschedule
                  </Btn>
                  <Btn disabled={busy} onClick={() => void action(f.id, { action: "completed" })}>
                    Mark completed
                  </Btn>
                </div>
              )}
            </article>
          ))}
          {!rows?.length && (
            <p className="p-8 text-sm text-muted-foreground">No {bucket} follow-ups.</p>
          )}
        </div>
      )}
      <Dialog
        open={!!editing}
        onOpenChange={(o) => {
          if (!o) setEditing(null);
        }}
      >
        <DialogContent>
          <DialogTitle>Follow-up scheduling</DialogTitle>
          <DialogDescription>{editing?.patient_name} — clinic local time</DialogDescription>
          {error && <p role="alert">{error}</p>}
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              const d = new FormData(e.currentTarget);
              if (editing)
                void action(editing.id, { action: "book", scheduledAt: d.get("scheduledAt") });
            }}
          >
            {editing && (
              <AppointmentSlotPicker clinicId={editing.clinic_id} refresh={error ? 1 : 0} />
            )}
            <Btn disabled={busy}>Book appointment</Btn>
          </form>
          <form
            className="space-y-4 border-t pt-4"
            onSubmit={(e) => {
              e.preventDefault();
              const d = new FormData(e.currentTarget);
              if (editing) void action(editing.id, { action: "reschedule", date: d.get("date") });
            }}
          >
            <Field required label="Recommended follow-up date" type="date" name="date" />
            <Btn disabled={busy} variant="secondary">
              Reschedule recommendation
            </Btn>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
interface Branding {
  doctor: {
    full_name?: string;
    title?: string;
    specialty?: string;
    license?: string;
    phone?: string;
    email?: string;
    photo_url?: string;
    signature_url?: string;
  };
  clinic: { email?: string; logo_url?: string; footer?: string; slot_minutes?: number };
}
export function BrandingSettings() {
  const { selected } = useClinicContext(),
    remote = useClinicalData<Branding>(
      selected === "all" ? null : "/admin/branding?clinicId=" + encodeURIComponent(selected),
    ),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [saved, setSaved] = useState(false);
  if (selected === "all")
    return <p className="surface p-6">Choose a clinic to configure branding.</p>;
  if (!remote.data) return <ClinicalLoading error={remote.error} retry={remote.reload} />;
  const d = remote.data,
    doctorFields = [
      "full_name",
      "title",
      "specialty",
      "license",
      "phone",
      "email",
      "photo_url",
      "signature_url",
    ] as const,
    clinicFields = ["email", "logo_url", "footer"] as const;
  return (
    <>
      <PageHeader
        title="Doctor & clinic branding"
        sub="These contact details appear on patient documents and public clinic information."
      />
      <form
        key={selected}
        className="surface space-y-5 p-6"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          setBusy(true);
          setSaved(false);
          setError("");
          void api("/admin/branding?clinicId=" + encodeURIComponent(selected), {
            method: "PUT",
            body: {
              doctor: Object.fromEntries(
                doctorFields.map((k) => [k, String(f.get("doctor." + k) ?? "")]),
              ),
              clinic: {
                ...Object.fromEntries(
                  clinicFields.map((k) => [k, String(f.get("clinic." + k) ?? "")]),
                ),
                slot_minutes: Number(f.get("slot_minutes")),
              },
            },
          })
            .then(() => {
              setSaved(true);
              remote.reload();
            })
            .catch((e) => setError(friendlyError(e)))
            .finally(() => setBusy(false));
        }}
      >
        <h2 className="font-semibold">Main doctor profile</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          {doctorFields.map((k) => (
            <Field
              key={k}
              label={k.replaceAll("_", " ")}
              name={"doctor." + k}
              defaultValue={d.doctor[k] ?? ""}
              type={k === "email" ? "email" : k.endsWith("_url") ? "url" : "text"}
            />
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          Optional images use public HTTPS image URLs. Use only images intended for patient-facing
          branding; never link private medical files.
        </p>
        <h2 className="font-semibold">Selected clinic</h2>
        <p className="text-sm text-muted-foreground">
          Name, address, hours, fee and queue preferences remain in Clinic management / Settings.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          {clinicFields.map((k) => (
            <Field
              key={k}
              label={k.replaceAll("_", " ")}
              name={"clinic." + k}
              defaultValue={d.clinic[k] ?? ""}
              type={k === "email" ? "email" : k === "logo_url" ? "url" : "text"}
            />
          ))}
          <Field
            required
            label="Appointment slot duration (minutes)"
            name="slot_minutes"
            type="number"
            min={5}
            max={120}
            defaultValue={d.clinic.slot_minutes ?? 15}
          />
        </div>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {saved && <p role="status">Branding saved.</p>}
        <Btn disabled={busy}>{busy ? "Saving…" : "Save branding"}</Btn>
      </form>
    </>
  );
}
export function AccountSecurityPanel({ embedded = false }: { embedded?: boolean }) {
  const remote = useClinicalData<{
      profile: { fullName: string; email: string; role: string };
      googleLinked: boolean;
      sessions?: { expiresAt: number; current: boolean }[];
    }>("/account"),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [otpSent, setOtpSent] = useState(false),
    [otpCode, setOtpCode] = useState(""),
    [recoveryToken, setRecoveryToken] = useState(""),
    [googleBusy, setGoogleBusy] = useState(false);

  async function action(path: string, body: unknown, method: string) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await api(path, { body, method });
      setMessage("Password updated successfully.");
      remote.reload();
      return true;
    } catch (e) {
      setError(friendlyError(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function linkGoogleAccount() {
    setGoogleBusy(true);
    setError("");
    setMessage("");
    try {
      window.location.assign(await beginGoogleLogin());
    } catch (e) {
      setError(friendlyError(e));
      setGoogleBusy(false);
    }
  }

  async function sendVerificationCode() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const res = await api<{ email: string; message: string }>("/account/password-otp/send", {
        method: "POST",
        body: {},
      });
      setOtpSent(true);
      setMessage(res.message || "A 6-digit verification code has been sent to your email.");
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }

  async function verifySixDigitCode(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const cleaned = otpCode.trim();
    if (!/^\d{6}$/.test(cleaned)) {
      setError("Enter the 6-digit verification code sent to your email.");
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const res = await api<{ verified: boolean; recoveryToken: string }>(
        "/account/password-otp/verify",
        {
          method: "POST",
          body: { code: cleaned },
        },
      );
      setRecoveryToken(res.recoveryToken);
      setOtpCode("");
      setMessage("Email verified. Create your new password below.");
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitNewOtpPassword(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const nextPw = String(f.get("newPassword") ?? "");
    const confirmPw = String(f.get("confirm") ?? "");
    const pwCheck = validatePassword(nextPw, 12);
    if (!pwCheck.ok) {
      setError(pwCheck.error);
      return;
    }
    if (nextPw !== confirmPw) {
      setError("New passwords must match.");
      return;
    }
    const ok = await action(
      "/account/password-otp",
      { recoveryToken, newPassword: nextPw },
      "PUT",
    );
    if (ok) {
      form.reset();
      setRecoveryToken("");
      setOtpSent(false);
      setOtpCode("");
    }
  }

  if (!remote.data) return <ClinicalLoading error={remote.error} retry={remote.reload} />;
  const d = remote.data;
  const stepTwoActive = Boolean(recoveryToken);

  const card = (
    <section className="surface space-y-5 p-4 sm:p-6">
      {!embedded && (
        <>
          <p className="break-words [overflow-wrap:anywhere]">
            {d.profile.fullName} · {d.profile.email} · {d.profile.role}
          </p>
          <p className="text-sm text-muted-foreground">
            Google account:{" "}
            <span className="font-medium text-foreground">
              {d.googleLinked ? "Linked" : "Not linked"}
            </span>
          </p>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {message && (
            <p role="status" className="text-sm text-success">
              {message}
            </p>
          )}
        </>
      )}
      {embedded ? (
        <>
          <div className="border-b border-border pb-4">
            <h2 className="text-xl font-bold tracking-tight text-foreground">Account Security</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Verify your email with a 6-digit code before creating a new password.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5 shrink-0">
                <path
                  fill="#4285F4"
                  d="M21.6 12.23c0-.71-.06-1.39-.18-2.05H12v3.88h5.38a4.6 4.6 0 0 1-2 3.02v2.51h3.25c1.9-1.75 2.97-4.33 2.97-7.36Z"
                />
                <path
                  fill="#34A853"
                  d="M12 22c2.7 0 4.96-.9 6.62-2.41l-3.25-2.51c-.9.6-2.05.96-3.37.96-2.6 0-4.81-1.76-5.6-4.13H3.05v2.6A10 10 0 0 0 12 22Z"
                />
                <path
                  fill="#FBBC05"
                  d="M6.4 13.91a6 6 0 0 1 0-3.82v-2.6H3.05a10 10 0 0 0 0 9.02l3.35-2.6Z"
                />
                <path
                  fill="#EA4335"
                  d="M12 5.96c1.47 0 2.79.5 3.83 1.5l2.87-2.87A9.6 9.6 0 0 0 12 2a10 10 0 0 0-8.95 5.49l3.35 2.6C7.19 7.72 9.4 5.96 12 5.96Z"
                />
              </svg>
              <span className="text-sm font-semibold text-foreground">Google Account:</span>
              <span
                className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${
                  d.googleLinked
                    ? "bg-success-soft text-success"
                    : "bg-muted text-muted-foreground"
                }`}
              >
                {d.googleLinked ? "Linked" : "Not linked"}
              </span>
            </div>
            {!d.googleLinked && (
              <button
                type="button"
                disabled={busy || googleBusy}
                onClick={() => void linkGoogleAccount()}
                className="inline-flex items-center justify-center rounded-full border border-primary/50 bg-card px-4 py-1.5 text-sm font-semibold text-primary transition hover:bg-primary-soft disabled:opacity-50"
              >
                {googleBusy ? "Connecting…" : "Link Google"}
              </button>
            )}
          </div>

          <ol
            className="grid grid-cols-1 gap-2.5 pt-1 sm:flex sm:items-center sm:gap-3"
            aria-label="Password update steps"
          >
            <li className="flex min-w-0 items-center gap-2">
              <span
                className={`grid size-7 shrink-0 place-items-center rounded-full text-xs font-bold ${
                  stepTwoActive
                    ? "bg-success text-white"
                    : "bg-primary text-primary-foreground ring-2 ring-primary ring-offset-2 ring-offset-card"
                }`}
              >
                {stepTwoActive ? <Check className="size-3.5" aria-hidden="true" /> : "1"}
              </span>
              <span className="text-sm font-semibold text-foreground">Verify Email</span>
            </li>
            <li aria-hidden="true" className="hidden h-px flex-1 bg-primary/35 sm:block" />
            <li className="flex min-w-0 items-center gap-2">
              <span
                className={`grid size-7 shrink-0 place-items-center rounded-full text-xs font-bold ${
                  stepTwoActive
                    ? "bg-primary text-primary-foreground ring-2 ring-primary ring-offset-2 ring-offset-card"
                    : "bg-muted text-muted-foreground"
                }`}
              >
                2
              </span>
              <Lock
                className={`size-3.5 shrink-0 ${stepTwoActive ? "text-foreground" : "text-muted-foreground"}`}
                aria-hidden="true"
              />
              <span
                className={`text-sm font-medium ${
                  stepTwoActive ? "font-semibold text-foreground" : "text-muted-foreground"
                }`}
              >
                Create Password
              </span>
            </li>
          </ol>

          <div className="space-y-4 rounded-2xl bg-muted/50 p-4 sm:p-6">
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            {message && (
              <p role="status" className="text-sm text-success">
                {message}
              </p>
            )}

            {!stepTwoActive ? (
              !otpSent ? (
                <div className="space-y-4">
                  <p className="text-sm leading-relaxed text-foreground">
                    Send a 6-digit verification code to your email address to unlock password setup.
                  </p>
                  <Btn
                    type="button"
                    disabled={busy}
                    onClick={() => void sendVerificationCode()}
                    className="w-full rounded-full py-3 font-semibold"
                  >
                    {busy ? "Sending…" : "Send 6-digit code"}
                  </Btn>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setOtpSent(true);
                      setError("");
                    }}
                    className="mx-auto block text-center text-sm text-muted-foreground underline underline-offset-4 transition hover:text-foreground"
                  >
                    Already have a code? Enter it here
                  </button>
                </div>
              ) : (
                <form className="space-y-4" onSubmit={(e) => void verifySixDigitCode(e)}>
                  <p className="text-sm text-muted-foreground">
                    Enter the 6-digit code sent to{" "}
                    <span className="break-all font-semibold text-foreground">{d.profile.email}</span>.
                  </p>
                  <Field
                    required
                    label="6-digit verification code"
                    name="otpCode"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    placeholder="Enter 6-digit code"
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  />
                  <Btn disabled={busy} className="w-full rounded-full py-3 font-semibold">
                    {busy ? "Verifying…" : "Verify code"}
                  </Btn>
                  <div className="flex flex-wrap items-center justify-center gap-4 text-sm">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void sendVerificationCode()}
                      className="text-muted-foreground underline underline-offset-4 hover:text-foreground"
                    >
                      Resend 6-digit code
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setOtpSent(false);
                        setOtpCode("");
                        setError("");
                      }}
                      className="text-muted-foreground underline underline-offset-4 hover:text-foreground"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )
            ) : (
              <form className="space-y-4" onSubmit={(e) => void submitNewOtpPassword(e)}>
                <p className="text-sm text-muted-foreground">
                  Create a new password for{" "}
                  <span className="font-semibold text-foreground">{d.profile.email}</span>.
                </p>
                <Field
                  required
                  minLength={12}
                  maxLength={72}
                  label="New password"
                  type="password"
                  name="newPassword"
                  autoComplete="new-password"
                />
                <Field
                  required
                  label="Confirm new password"
                  type="password"
                  name="confirm"
                  autoComplete="new-password"
                />
                <Btn disabled={busy} className="w-full rounded-full py-3 font-semibold">
                  {busy ? "Updating…" : "Create new password"}
                </Btn>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setRecoveryToken("");
                    setError("");
                    setMessage("");
                  }}
                  className="mx-auto block text-center text-sm text-muted-foreground underline underline-offset-4 transition hover:text-foreground"
                >
                  Back to Verify Email
                </button>
              </form>
            )}
          </div>
        </>
      ) : (
        <form
          className="max-w-md space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const f = new FormData(form);
            const currentPw = String(f.get("currentPassword") ?? "");
            const nextPw = String(f.get("newPassword") ?? "");
            const pwCheck = validatePassword(nextPw, 12);
            if (!pwCheck.ok) {
              setError(pwCheck.error);
              return;
            }
            if (nextPw === currentPw) {
              setError("New password must be different from the current password.");
              return;
            }
            if (nextPw !== String(f.get("confirm") ?? "")) {
              setError("New passwords must match.");
              return;
            }
            void action(
              "/account/password",
              { currentPassword: currentPw, newPassword: nextPw },
              "PUT",
            ).then((ok) => {
              if (ok) form.reset();
            });
          }}
        >
          <Field
            required
            label="Current password"
            type="password"
            name="currentPassword"
            autoComplete="current-password"
          />
          <Field
            required
            minLength={12}
            maxLength={72}
            label="New password"
            type="password"
            name="newPassword"
            autoComplete="new-password"
          />
          <Field
            required
            label="Confirm new password"
            type="password"
            name="confirm"
            autoComplete="new-password"
          />
          <Btn disabled={busy}>Change password</Btn>
        </form>
      )}
    </section>
  );

  if (embedded) return card;
  return (
    <div className="space-y-6">
      <PageHeader
        title="Account & security"
        sub="Manage your password and sign-in settings."
      />
      {card}
    </div>
  );
}

export function AccountSettings() {
  return <AccountSecurityPanel />;
}

export function PrintBranding({
  clinicId,
  data,
}: {
  clinicId?: string;
  data?: PrintBrandingData | null;
}) {
  const remote = useClinicalData<PrintBrandingData>(
    !data && clinicId ? "/admin/branding?clinicId=" + encodeURIComponent(clinicId) : null,
  );
  const info = data ?? remote.data;
  if (!info?.clinic?.display_name && !info?.doctor?.full_name) return null;
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3 text-xs text-muted-foreground">
      <div>
        {info.clinic?.display_name && (
          <p className="text-sm font-semibold text-foreground">{info.clinic.display_name}</p>
        )}
        {info.clinic?.email && <p>{info.clinic.email}</p>}
      </div>
      {info.doctor?.full_name && (
        <div className="text-right">
          <p className="font-semibold text-foreground">{info.doctor.full_name}</p>
          {(info.doctor.title || info.doctor.specialty) && (
            <p>{[info.doctor.title, info.doctor.specialty].filter(Boolean).join(" · ")}</p>
          )}
        </div>
      )}
    </div>
  );
}

export function DoctorSignature({
  data,
}: {
  data?: { signature_url?: string } | null;
}) {
  if (!data?.signature_url) return null;
  return (
    <div className="mt-6 flex justify-end border-t border-border pt-4">
      <div className="text-right">
        <img
          src={data.signature_url}
          alt="Doctor signature"
          className="ml-auto max-h-14 object-contain"
        />
        <p className="mt-1 text-xs text-muted-foreground">Authorized physician signature</p>
      </div>
    </div>
  );
}

export function DataManagement() {
  const remote = useClinicalData<{
    provider: string;
    pending: { count: number };
    statuses: { status: string; count: number }[];
  }>("/admin/email-status");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  if (!remote.data) return <ClinicalLoading error={remote.error} retry={remote.reload} />;
  const d = remote.data;
  const unconfigured = d.provider === "not_configured";
  return (
    <>
      <PageHeader
        title="Data & email delivery"
        sub="Inspect outbound notification delivery readiness."
      />
      <section className="surface space-y-4 p-6">
        <p className="text-sm">
          Provider status:{" "}
          <span className="font-semibold text-foreground">
            {unconfigured ? "Not configured" : d.provider}
          </span>
        </p>
        <p className="text-sm text-muted-foreground">
          Pending queued notices: <span className="font-medium text-foreground">{d.pending?.count ?? 0}</span>
        </p>
        {unconfigured && (
          <p className="text-sm text-muted-foreground">
            No delivery is claimed when unconfigured. Configure EMAIL_PROVIDER, EMAIL_API_KEY, and EMAIL_FROM to send outbound emails.
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {message && (
          <p role="status" className="text-sm text-success">
            {message}
          </p>
        )}
        <Btn
          disabled={busy || unconfigured}
          onClick={() => {
            setBusy(true);
            setError("");
            setMessage("");
            void api("/admin/email-delivery", { method: "POST", body: {} })
              .then(() => {
                setMessage("Delivery batch processed.");
                remote.reload();
              })
              .catch((e) => setError(friendlyError(e)))
              .finally(() => setBusy(false));
          }}
        >
          Deliver pending notices
        </Btn>
      </section>
    </>
  );
}

interface SummaryAppointment {
  id?: string;
  clinic_id?: string;
  scheduled_at: string;
  clinic_name: string;
  status?: string;
}

interface SummaryVisit {
  id?: string;
  clinic_id?: string;
  visit_at: string;
  clinic_name: string;
}

interface SummaryPrescription {
  id?: string;
  visit_id?: string;
  clinic_id?: string;
  prescribed_at: string;
  clinic_name: string;
}

export function PatientSummary() {
  const { selected } = useClinicContext();
  const hasClinicFilter = Boolean(selected && selected !== "all");
  const remote = useClinicalData<{
    appointment: SummaryAppointment | null;
    appointments?: SummaryAppointment[];
    visit: SummaryVisit | null;
    visits?: SummaryVisit[];
    prescription: SummaryPrescription | null;
    prescriptions?: SummaryPrescription[];
    followups: FollowUp[];
  }>("/patient/summary" + (hasClinicFilter ? "?clinicId=" + encodeURIComponent(selected) : ""));
  if (!remote.data) return <ClinicalLoading error={remote.error} retry={remote.reload} />;
  const d = remote.data;
  const scopedAppts = (
    d.appointments?.length ? d.appointments : d.appointment ? [d.appointment] : []
  )
    .filter((a) => !hasClinicFilter || !a.clinic_id || a.clinic_id === selected)
    .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at));
  const nextAppt = scopedAppts[0] ?? null;

  const scopedVisits = (d.visits?.length ? d.visits : d.visit ? [d.visit] : []).filter(
    (v) => !hasClinicFilter || !v.clinic_id || v.clinic_id === selected,
  );
  const latestVisit = scopedVisits[0] ?? null;

  const scopedRx = (
    d.prescriptions?.length ? d.prescriptions : d.prescription ? [d.prescription] : []
  ).filter((p) => !hasClinicFilter || !p.clinic_id || p.clinic_id === selected);
  const latestRx = scopedRx[0] ?? null;

  const followups = (d.followups ?? []).filter(
    (f) => !hasClinicFilter || !f.clinic_id || f.clinic_id === selected,
  );
  const hasAnyCare = Boolean(nextAppt || latestVisit || latestRx || followups.length);

  return (
    <section className="surface space-y-4 p-6">
      <h2 className="text-lg font-bold text-foreground">Care summary</h2>

      {nextAppt ? (
        <Link
          to="/patient/appointments"
          className="block rounded-xl border border-border bg-muted/40 p-4 transition hover:bg-muted/70"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold text-foreground">Upcoming appointment</span>
            <AppointmentStatusBadge status={nextAppt.status || "scheduled"} />
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {formatDateTime(nextAppt.scheduled_at)} · {nextAppt.clinic_name}
          </p>
        </Link>
      ) : (
        <div className="rounded-xl border border-border bg-muted/40 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-foreground">Upcoming appointment</p>
              <p className="mt-1 text-sm text-muted-foreground">
                No upcoming appointment scheduled.
              </p>
            </div>
            {!hasAnyCare && (
              <Link
                to="/patient/appointments"
                search={{ book: "1" } as never}
                className="rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-primary-foreground hover:bg-primary-hover"
              >
                Book Appointment
              </Link>
            )}
          </div>
        </div>
      )}

      {!hasAnyCare && (
        <p className="text-sm text-muted-foreground">
          Your care summary will appear here after your first appointment or clinic visit.
        </p>
      )}

      {latestVisit && (
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-sm font-semibold text-foreground">Latest visit</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {formatDateOnly(latestVisit.visit_at)} · {latestVisit.clinic_name}
          </p>
        </div>
      )}

      {latestRx && (
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-sm font-semibold text-foreground">Latest prescription</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {formatDateOnly(latestRx.prescribed_at)} · {latestRx.clinic_name}
          </p>
        </div>
      )}

      {followups.length > 0 && (
        <div className="space-y-2">
          {followups.map((f) => (
            <div key={f.id} className="rounded-xl border border-border bg-card p-4">
              <p className="text-sm font-semibold text-foreground">
                Follow-up · {formatDateOnly(String(f.follow_up_date).slice(0, 10))}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                {f.instructions || "Follow-up visit recommended."}
              </p>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
