import { useEffect, useState, type FormEvent } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { api } from "@/api/client";
import { ClinicalLoading, invalidateClinicalCache, useClinicalData } from "@/components/clinical";
import { AccountSecurityPanel } from "@/components/final-operations";
import { Btn, Field, PageHeader } from "@/components/qc";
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
  const [profileMessage, setProfileMessage] = useState("");
  const [profileError, setProfileError] = useState("");

  useEffect(() => {
    const doc = branding.data?.doctor;
    setFullName(doc?.full_name || profile?.fullName || "");
    setPhone(doc?.phone || profile?.phone || "");
    setSpecialty(doc?.specialty || "Internal Medicine");
    setEmail(doc?.email || profile?.email || "");
  }, [branding.data, profile]);

  const handleSaveProfile = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setProfileError("");
    setProfileMessage("");
    if (!primaryClinicId) {
      setProfileError("Create at least one clinic before saving profile details.");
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
      setProfileMessage("Personal details updated.");
      invalidateClinicalCache("/admin/branding");
      branding.reload();
    } catch (err) {
      setProfileError(friendlyError(err));
    } finally {
      setSavingProfile(false);
    }
  };

  if (primaryClinicId && !branding.data && branding.error) {
    return <ClinicalLoading error={branding.error} retry={branding.reload} />;
  }

  const initials = initialsFor(fullName || profile?.fullName || "DR");

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="mb-2">
        <Link
          to="/admin"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          Back to overview
        </Link>
      </div>

      <PageHeader
        title="Profile & Account"
        sub="Manage your clinical identity and account security."
      />

      {/* Card 1: Personal Details */}
      <section className="surface p-5 sm:p-6">
        <div className="flex items-center gap-3.5 border-b border-border pb-5">
          <div className="grid size-12 shrink-0 place-items-center rounded-xl bg-primary text-sm font-bold text-primary-foreground">
            {initials}
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-bold text-foreground">Personal Details</h2>
            <p className="truncate text-sm font-medium text-muted-foreground">
              {specialty || "Clinical Specialist"} &bull; {email}
            </p>
          </div>
        </div>

        <form onSubmit={handleSaveProfile} className="mt-5 space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field
              label="Full Name"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
            />
            <Field
              label="Phone Number"
              required
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
            <Field
              label="Specialty"
              required
              value={specialty}
              onChange={(e) => setSpecialty(e.target.value)}
            />
            <Field
              label="Email Address"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          {profileError && (
            <p role="alert" className="text-sm text-destructive">
              {profileError}
            </p>
          )}
          {profileMessage && (
            <p role="status" className="text-sm font-medium text-primary">
              {profileMessage}
            </p>
          )}

          <div className="flex justify-end pt-1">
            <Btn type="submit" disabled={savingProfile}>
              {savingProfile ? "Saving…" : "Save Personal Details"}
            </Btn>
          </div>
        </form>
      </section>

      {/* Card 2: Account Security (exact same component as Patient Panel: show/hide password toggle + inline errors) */}
      <AccountSecurityPanel embedded />
    </div>
  );
}
