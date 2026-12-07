import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import { api } from "@/api/client";
import { ClinicalLoading, invalidateClinicalCache, useClinicalData } from "@/components/clinical";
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

  useEffect(() => {
    const doc = branding.data?.doctor;
    setFullName(doc?.full_name || profile?.fullName || "");
    setPhone(doc?.phone || profile?.phone || "");
    setSpecialty(doc?.specialty || "Internal Medicine");
    setEmail(doc?.email || profile?.email || "");
  }, [branding.data, profile]);

  const handleSaveProfile = async (e: React.FormEvent) => {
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

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const check = validatePassword(newPassword, 12);
    if (!check.ok) {
      toast.error(check.error);
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error("New password and confirmation do not match.");
      return;
    }
    if (newPassword === currentPassword) {
      toast.error("New password must differ from current password.");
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
      toast.success("Password updated successfully");
    } catch (err) {
      toast.error(friendlyError(err));
    } finally {
      setSavingPassword(false);
    }
  };

  if (primaryClinicId && !branding.data && branding.error) {
    return <ClinicalLoading error={branding.error} retry={branding.reload} />;
  }

  const initials = initialsFor(fullName || profile?.fullName || "DR");

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* Card 1: Personal Details */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-6 sm:p-8">
        <div className="flex items-center gap-3.5 pb-6 border-b border-slate-100">
          <div className="w-11 h-11 rounded-xl bg-teal-700 text-white font-bold text-sm flex items-center justify-center shrink-0">
            {initials}
          </div>
          <div>
            <h2 className="text-lg font-bold text-slate-900">Personal Details</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {specialty || "Clinical Specialist"} &bull; {email}
            </p>
          </div>
        </div>

        <form onSubmit={handleSaveProfile} className="mt-6 space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-5">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-2">Full Name</label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full px-4 py-3 border border-slate-200 rounded-xl text-sm text-slate-800 focus:outline-none focus:border-teal-600"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-2">
                Phone Number
              </label>
              <input
                type="text"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full px-4 py-3 border border-slate-200 rounded-xl text-sm text-slate-800 focus:outline-none focus:border-teal-600"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-2">Specialty</label>
              <input
                type="text"
                required
                value={specialty}
                onChange={(e) => setSpecialty(e.target.value)}
                className="w-full px-4 py-3 border border-slate-200 rounded-xl text-sm text-slate-800 focus:outline-none focus:border-teal-600"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-2">
                Email Address
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-4 py-3 border border-slate-200 rounded-xl text-sm text-slate-800 focus:outline-none focus:border-teal-600"
              />
            </div>
          </div>

          <div className="pt-2 flex justify-end">
            <button
              type="submit"
              disabled={savingProfile}
              className="px-5 py-2.5 bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-sm font-semibold rounded-xl shadow-xs transition"
            >
              {savingProfile ? "Saving…" : "Save Personal Details"}
            </button>
          </div>
        </form>
      </div>

      {/* Card 2: Account Security / Change Password */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-6 sm:p-8">
        <div className="pb-5 border-b border-slate-100">
          <h3 className="text-lg font-bold text-slate-900">Account Security</h3>
          <p className="text-xs text-slate-500 mt-1">
            Update your password to keep your account protected (minimum 12 characters).
          </p>
        </div>

        <form onSubmit={handleChangePassword} className="mt-6 space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-5">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-2">
                Current Password
              </label>
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Enter current password"
                className="w-full px-4 py-3 border border-slate-200 rounded-xl text-sm text-slate-800 focus:outline-none focus:border-teal-600"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-2">
                New Password
              </label>
              <input
                type="password"
                minLength={12}
                required
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Enter new password"
                className="w-full px-4 py-3 border border-slate-200 rounded-xl text-sm text-slate-800 focus:outline-none focus:border-teal-600"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 mb-2">
                Confirm New Password
              </label>
              <input
                type="password"
                minLength={12}
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter new password"
                className="w-full px-4 py-3 border border-slate-200 rounded-xl text-sm text-slate-800 focus:outline-none focus:border-teal-600"
              />
            </div>
          </div>

          <div className="pt-2 flex justify-end">
            <button
              type="submit"
              disabled={savingPassword}
              className="px-5 py-2.5 bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-sm font-semibold rounded-xl shadow-xs transition"
            >
              {savingPassword ? "Updating…" : "Update Password"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
