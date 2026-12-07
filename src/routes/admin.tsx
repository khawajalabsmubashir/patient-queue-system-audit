import { useState } from "react";
import { createFileRoute, Link, Outlet } from "@tanstack/react-router";
import {
  BarChart3,
  Building2,
  FilePenLine,
  LayoutDashboard,
  LogOut,
  Menu,
  Stethoscope,
  UserCog,
} from "lucide-react";
import { ProtectedRoute } from "@/components/protected-route";
import { useClinicalData, prefetchClinicalData } from "@/components/clinical";
import { useAuth } from "@/providers/auth-provider";
import { useClinicContext } from "@/providers/clinic-provider";
import { logout } from "@/services/auth";
import { runAction } from "@/services/queue";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

export const Route = createFileRoute("/admin")({ component: AdminLayout });

const navItems = [
  { to: "/admin", label: "Home Overview", icon: LayoutDashboard, exact: true },
  { to: "/admin/clinics", label: "Clinics & Schedule", icon: Building2 },
  { to: "/admin/patients", label: "Patient Consultation", icon: FilePenLine },
  { to: "/admin/analytics", label: "Practice Analytics", icon: BarChart3 },
] as const;

type BrandingResponse = {
  doctor?: {
    full_name?: string;
    specialty?: string;
    phone?: string;
    email?: string;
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

function prefetchRoute(to: string, clinicId: string) {
  const clinic = encodeURIComponent(clinicId || "all");
  if (to === "/admin") {
    prefetchClinicalData("/admin/today?clinicId=all");
    prefetchClinicalData("/admin/appointments?clinicId=all");
  } else if (to === "/admin/clinics") {
    prefetchClinicalData("/admin/clinics");
  } else if (to === "/admin/patients") {
    prefetchClinicalData("/admin/patients/search?q=&clinicId=all&conditionId=&clinical=");
  } else if (to === "/admin/analytics") {
    const now = new Date();
    const ym = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Karachi",
      year: "numeric",
      month: "2-digit",
    }).format(now);
    prefetchClinicalData(`/admin/analytics?clinicId=${clinic}&from=${ym}-01&to=${ym}-31&status=`);
  }
}

function DoctorNav({
  clinicId,
  onNavigate,
}: {
  clinicId: string;
  onNavigate?: () => void;
}) {
  return (
    <nav className="p-3.5 space-y-1">
      {navItems.map((item) => (
        <Link
          key={item.to}
          to={item.to}
          onClick={onNavigate}
          onMouseEnter={() => prefetchRoute(item.to, clinicId)}
          onFocus={() => prefetchRoute(item.to, clinicId)}
          activeOptions={{ exact: "exact" in item }}
          className="flex w-full items-center gap-3 rounded-xl px-3.5 py-3 text-left text-sm font-medium text-slate-600 transition-all hover:bg-slate-50"
          activeProps={{
            className: "!bg-teal-50 !text-teal-700 !font-semibold",
          }}
        >
          <item.icon className="size-4 shrink-0" />
          <span>{item.label}</span>
        </Link>
      ))}
    </nav>
  );
}

function AdminLayout() {
  return (
    <ProtectedRoute role="admin">
      <DoctorShell />
    </ProtectedRoute>
  );
}

function DoctorShell() {
  const { profile } = useAuth();
  const { clinics } = useClinicContext();
  const primaryClinicId = clinics[0]?.id ?? "";
  const branding = useClinicalData<BrandingResponse>(
    primaryClinicId ? `/admin/branding?clinicId=${encodeURIComponent(primaryClinicId)}` : null,
  );

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);

  const doctorName =
    branding.data?.doctor?.full_name?.trim() || profile?.fullName || "Doctor";
  const doctorSpecialty =
    branding.data?.doctor?.specialty?.trim() || "Clinical Workspace";
  const initials = initialsFor(doctorName);

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-slate-50 text-slate-800 antialiased">
      {/* Mobile Top Header */}
      <header className="lg:hidden bg-white border-b border-slate-200 px-4 py-3 flex items-center justify-between sticky top-0 z-30">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-teal-600 text-white flex items-center justify-center shadow-sm">
            <Stethoscope className="w-5 h-5" />
          </div>
          <div>
            <span className="font-bold text-slate-900 text-lg tracking-tight">MedFlow</span>
            <span className="text-[11px] font-medium bg-teal-50 text-teal-700 px-1.5 py-0.5 rounded-md ml-1">
              Doctor
            </span>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <Link
            to="/admin/account"
            className="py-1.5 px-2.5 rounded-xl text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 transition flex items-center gap-1"
          >
            <UserCog className="w-3.5 h-3.5 text-teal-600" />
            <span>Profile</span>
          </Link>
          <button
            type="button"
            onClick={() => setConfirmLogout(true)}
            className="py-1.5 px-2.5 rounded-xl text-xs font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 transition flex items-center gap-1"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Logout</span>
          </button>
          <button
            type="button"
            aria-label="Open navigation"
            onClick={() => setMobileMenuOpen(true)}
            className="p-2 rounded-xl text-slate-600 hover:bg-slate-100 transition"
          >
            <Menu className="w-5 h-5" />
          </button>
        </div>
      </header>

      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:flex lg:sticky lg:top-0 lg:h-screen w-64 shrink-0 flex-col justify-between bg-white border-r border-slate-200">
        <div>
          <div className="h-16 px-6 flex items-center gap-3 border-b border-slate-100">
            <div className="w-9 h-9 rounded-xl bg-teal-600 text-white flex items-center justify-center shadow-sm">
              <Stethoscope className="w-5 h-5" />
            </div>
            <div>
              <h1 className="font-bold text-slate-900 text-lg leading-none">MedFlow</h1>
              <p className="text-xs text-slate-400 mt-1">Clinical Workspace</p>
            </div>
          </div>
          <DoctorNav clinicId={primaryClinicId} />
        </div>

        <div className="p-4 border-t border-slate-100">
          <div className="flex items-center gap-3 p-2.5 rounded-xl bg-slate-50 border border-slate-200/70">
            <div className="w-9 h-9 rounded-full bg-teal-100 text-teal-700 font-bold text-sm flex items-center justify-center shrink-0">
              {initials}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-slate-900 truncate">{doctorName}</p>
              <p className="text-xs text-slate-500 truncate">{doctorSpecialty}</p>
            </div>
          </div>
        </div>
      </aside>

      {/* Mobile Sidebar Sheet */}
      <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
        <SheetContent side="left" className="w-64 bg-white p-0">
          <SheetHeader className="h-16 px-6 flex flex-row items-center gap-3 border-b border-slate-100 text-left">
            <div className="w-9 h-9 rounded-xl bg-teal-600 text-white flex items-center justify-center shadow-sm">
              <Stethoscope className="w-5 h-5" />
            </div>
            <div>
              <SheetTitle className="font-bold text-slate-900 text-lg leading-none">
                MedFlow
              </SheetTitle>
              <SheetDescription className="text-xs text-slate-400 mt-1">
                Clinical Workspace
              </SheetDescription>
            </div>
          </SheetHeader>
          <DoctorNav
            clinicId={primaryClinicId}
            onNavigate={() => setMobileMenuOpen(false)}
          />
        </SheetContent>
      </Sheet>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <div className="hidden lg:flex items-center justify-end gap-2.5 px-8 pt-5">
          <Link
            to="/admin/account"
            className="py-2 px-3.5 rounded-xl text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 transition flex items-center gap-1.5 shadow-xs"
          >
            <UserCog className="w-3.5 h-3.5 text-teal-600 shrink-0" />
            <span>Profile</span>
          </Link>
          <button
            type="button"
            onClick={() => setConfirmLogout(true)}
            className="py-2 px-3.5 rounded-xl text-xs font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200/70 transition flex items-center gap-1.5"
          >
            <LogOut className="w-3.5 h-3.5 shrink-0" />
            <span>Logout</span>
          </button>
        </div>

        <main
          id="main-content"
          tabIndex={-1}
          className="flex-1 min-w-0 max-w-7xl mx-auto w-full px-4 sm:px-6 lg:px-8 py-4 lg:py-5"
        >
          <Outlet />
        </main>
      </div>

      {/* Sign Out Confirmation */}
      <AlertDialog open={confirmLogout} onOpenChange={setConfirmLogout}>
        <AlertDialogContent className="max-w-[calc(100vw-2rem)] rounded-2xl sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>Sign out of Doctor Panel?</AlertDialogTitle>
            <AlertDialogDescription>
              Any unsaved changes in an open form will be lost. You will need to sign in again to access the clinical workspace.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmLogout(false);
                void runAction(logout, "Signed out.");
              }}
            >
              Yes, Sign Out
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
