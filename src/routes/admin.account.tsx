import { useEffect, useState, type FormEvent } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { ClinicalLoading, invalidateClinicalCache, useClinicalData } from "@/components/clinical";
import { Btn, Field, PageHeader } from "@/components/qc";
import { validatePassword } from "@/domain/input-validation";
import { useAuth } from "@/providers/auth-provider";
import { useClinicContext } from "@/providers/clinic-provider";
import { friendlyError } from "@/services/errors";

export const Route = createFileRoute("/admin/account")({
  component: DoctorProfileAccount,
});

type BrandingPayload = {
  doctor?: {
    full_name?: string;
    title?: string;
    specialty?: string;
    license?: string;
    phone?: string;
    email?: string;
    photo_url?: string;
    signature_url?: string;
  };
  clinic?: {
    email?: string;
    logo_url?: string;
    footer?: string;
    slot_minutes?: number;
  };
};

function initialsFor(name: string): string {
  const parts = name
    .replace(/^Dr\.?\s*/i, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase();
  }
  return (parts[0]?.slice(0, 2) || "DR").toUpperCase();
}

function DoctorProfileAccount() {
  const { profile } = useAuth();
  const { clinics } = useClinicContext();
  const primaryClinicId = clinics[0]?.id ?? "";

  const branding = useClinicalData<BrandingPayload>(
    primaryClinicId ? `/admin/branding?clinicId=${encodeURIComponent(primaryClinicId)}` : null,
  );

  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [specialty, setSpecialty] = useState("");
  const [email, setEmail] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState("");
  const [passwordSuccess, setPasswordSuccess] = useState("");

  useEffect(() => {
    const doc = branding.data?.doctor;
    setFullName(doc?.full_name || profile?.fullName || "");
    setPhone(doc?.phone || profile?.phone || "");
    setSpecialty(doc?.specialty || "Internal Medicine");
    setEmail(doc?.email || profile?.email || "");
  }, [branding.data, profile]);

  const handleSaveProfile = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!primaryClinicId) {
      toast.error("Create at least one clinic before saving profile details.");
      return;
    }
    setSavingProfile(true);
    try {
      const existingDoc = branding.data?.doctor ?? {};
      const existingClinic = branding.data?.clinic ?? {};
      await api(`/admin/branding?clinicId=${encodeURIComponent(primaryClinicId)}`, {
        method: "PUT",
        body: {
          doctor: {
            full_name: fullName.trim(),
            title: existingDoc.title ?? "",
            specialty: specialty.trim(),
            license: existingDoc.license ?? "",
            phone: phone.trim(),
            email: email.trim(),
            photo_url: existingDoc.photo_url ?? "",
            signature_url: existingDoc.signature_url ?? "",
          },
          clinic: {
            email: existingClinic.email ?? "",
            logo_url: existingClinic.logo_url ?? "",
            footer: existingClinic.footer ?? "",
            slot_minutes: existingClinic.slot_minutes ?? 20,
          },
        },
      });
      toast.success("Profile details updated");
      invalidateClinicalCache("/admin/branding");
      branding.reload();
    } catch (err) {
      toast.error(friendlyError(err));
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setPasswordError("");
    setPasswordSuccess("");

    if (!currentPassword) {
      setPasswordError("Current password is required.");
      return;
    }
    const pwCheck = validatePassword(newPassword, 12);
    if (!pwCheck.ok) {
      setPasswordError(pwCheck.error);
      return;
    }
    if (newPassword === currentPassword) {
      setPasswordError("New password must be different from your current password.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("New password and confirmation do not match.");
      return;
    }

    setSavingPassword(true);
    try {
      await api("/account/password", {
        method: "PUT",
        body: { currentPassword, newPassword },
      });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordSuccess("Password updated successfully.");
    } catch (err) {
      setPasswordError(friendlyError(err));
    } finally {
      setSavingPassword(false);
    }
  };

  if (primaryClinicId && !branding.data && branding.error) {
    return (
      <ClinicalLoading
        error={branding.error}
        retry={branding.reload}
        label="Loading account details…"
      />
    );
  }

  const initials = initialsFor(fullName || profile?.fullName || "DR");

  return (
    <div className="space-y-6">
      <PageHeader
        title="Profile & Account"
        sub="Manage your doctor profile and account security settings."
        right={
          <Link to="/admin">
            <Btn variant="secondary" className="w-full sm:w-auto">
              <ArrowLeft className="size-4" aria-hidden="true" />
              <span>Back to Home</span>
            </Btn>
          </Link>
        }
      />

      <section className="surface space-y-6 p-5 sm:p-7">
        <div className="flex min-w-0 items-center gap-3.5 border-b border-border pb-5">
          <div className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary text-sm font-bold text-primary-foreground">
            {initials}
          </div>
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-foreground">Personal Details</h2>
            <p className="mt-0.5 break-words text-sm text-muted-foreground">
              {specialty || "Clinical Specialist"}
              {email ? ` · ${email}` : ""}
            </p>
          </div>
        </div>

        <form onSubmit={handleSaveProfile} className="space-y-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-x-6 sm:gap-y-5">
            <Field
              label="Full name"
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
            />
            <Field
              label="Phone number"
              type="tel"
              required
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
            <Field
              label="Specialty"
              type="text"
              required
              value={specialty}
              onChange={(e) => setSpecialty(e.target.value)}
            />
            <Field
              label="Email address"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div className="flex justify-end border-t border-border pt-4">
            <Btn type="submit" disabled={savingProfile} className="w-full sm:w-auto">
              {savingProfile ? "Saving…" : "Save personal details"}
            </Btn>
          </div>
        </form>
      </section>

      <section className="surface space-y-6 p-5 sm:p-7">
        <div className="border-b border-border pb-4">
          <h2 className="text-lg font-semibold text-foreground">Account Security</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Update your password to keep your account protected (minimum 12 characters).
          </p>
        </div>

        <form onSubmit={handleChangePassword} className="space-y-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-x-6 sm:gap-y-5">
            <Field
              label="Current Password"
              type="password"
              required
              placeholder="Enter current password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
            />
            <Field
              label="New Password"
              type="password"
              minLength={12}
              required
              placeholder="Enter new password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
            <div className="sm:col-span-2">
              <Field
                label="Confirm New Password"
                type="password"
                minLength={12}
                required
                placeholder="Re-enter new password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
              />
            </div>
          </div>

          {passwordError && (
            <p role="alert" className="text-sm font-medium text-destructive">
              {passwordError}
            </p>
          )}
          {passwordSuccess && (
            <p role="status" className="text-sm font-medium text-primary">
              {passwordSuccess}
            </p>
          )}

          <div className="flex justify-end border-t border-border pt-4">
            <Btn type="submit" disabled={savingPassword} className="w-full sm:w-auto">
              {savingPassword ? "Updating…" : "Update Password"}
            </Btn>
          </div>
        </form>
      </section>
    </div>
  );
}
