import { useState } from "react";
import { createFileRoute, Link, Outlet } from "@tanstack/react-router";
import {
  BarChart3,
  Building2,
  FilePenLine,
  LayoutDashboard,
  LogOut,
  Menu,
  ShieldCheck,
} from "lucide-react";
import { ProtectedRoute } from "@/components/protected-route";
import { useClinicalData, prefetchClinicalData } from "@/components/clinical";
import { Logo } from "@/components/qc";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
    const ym = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Karachi",
      year: "numeric",
      month: "2-digit",
    }).format(new Date());
    prefetchClinicalData(`/admin/analytics?clinicId=${clinic}&from=${ym}-01&to=${ym}-31&status=`);
  }
}

function AdminLayout() {
  return (
    <ProtectedRoute role="admin">
      <AdminLayoutContent />
    </ProtectedRoute>
  );
}

function AdminLayoutContent() {
  const { profile } = useAuth();
  const { clinics } = useClinicContext();
  const primaryClinicId = clinics[0]?.id ?? "";
  const branding = useClinicalData<BrandingResponse>(
    primaryClinicId ? `/admin/branding?clinicId=${encodeURIComponent(primaryClinicId)}` : null,
  );

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);

  const doctorName =
    branding.data?.doctor?.full_name?.trim() || profile?.fullName || "Administrator";
  const doctorSpecialty =
    branding.data?.doctor?.specialty?.trim() || "Doctor / Administrator";
  const initials = initialsFor(doctorName);

  return (
    <div className="flex min-h-screen flex-col overflow-x-clip bg-background">
      {/* Top Primary Navigation Bar matching Patient Panel */}
      <header className="sticky top-0 z-30 border-b border-border bg-card/95 backdrop-blur print:hidden">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <div className="flex h-16 items-center justify-between gap-2 sm:h-[72px] sm:gap-4">
            <div className="flex min-w-0 items-center gap-2 sm:gap-4">
              <button
                type="button"
                aria-label="Open navigation"
                onClick={() => setMobileMenuOpen(true)}
                className="grid size-10 shrink-0 place-items-center rounded-lg text-foreground hover:bg-muted lg:hidden"
              >
                <Menu className="size-5" />
              </button>

              <Link to="/admin" className="min-w-0 shrink">
                <Logo />
              </Link>
            </div>

            {/* Desktop Top Nav Links */}
            <nav
              aria-label="Doctor navigation"
              className="hidden items-center gap-1 lg:flex"
            >
              {navItems.map((item) => (
                <Link
                  key={item.to}
                  to={item.to}
                  onMouseEnter={() => prefetchRoute(item.to, primaryClinicId)}
                  onFocus={() => prefetchRoute(item.to, primaryClinicId)}
                  activeOptions={{ exact: "exact" in item }}
                  className="inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground transition hover:bg-muted hover:text-foreground whitespace-nowrap"
                  activeProps={{
                    className: "!bg-primary-soft !text-primary !font-semibold",
                  }}
                >
                  <item.icon className="size-4 shrink-0" aria-hidden="true" />
                  <span>{item.label}</span>
                </Link>
              ))}
            </nav>

            {/* Right: Profile Menu (No Notification Bell) */}
            <div className="flex shrink-0 items-center gap-2">
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label="Profile menu"
                    className="grid size-9 shrink-0 place-items-center rounded-full bg-primary text-xs font-bold text-primary-foreground shadow-xs transition hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:size-10 sm:text-sm"
                  >
                    {initials}
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60 rounded-xl p-1.5">
                  <DropdownMenuLabel className="px-2.5 py-2">
                    <p className="truncate text-sm font-semibold text-foreground">
                      {doctorName}
                    </p>
                    {profile?.email && (
                      <p className="truncate text-xs font-normal text-muted-foreground">
                        {profile.email}
                      </p>
                    )}
                    <p className="mt-0.5 text-xs font-normal text-muted-foreground">
                      {doctorSpecialty}
                    </p>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem asChild>
                    <Link
                      to="/admin/account"
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-sm"
                    >
                      <ShieldCheck className="size-4 text-primary" aria-hidden="true" />
                      Profile &amp; Account
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() => setConfirmLogout(true)}
                    className="cursor-pointer rounded-lg px-2.5 py-2 text-sm font-medium text-destructive focus:bg-destructive/10 focus:text-destructive"
                  >
                    <LogOut className="size-4" aria-hidden="true" />
                    Sign Out
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </div>
      </header>

      {/* Mobile / Tablet Navigation Drawer */}
      <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
        <SheetContent side="left" className="w-72 bg-card">
          <SheetHeader>
            <SheetTitle>
              <Logo />
            </SheetTitle>
            <SheetDescription>Doctor workspace navigation</SheetDescription>
          </SheetHeader>
          <nav className="mt-6 space-y-1">
            {navItems.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                onClick={() => setMobileMenuOpen(false)}
                activeOptions={{ exact: "exact" in item }}
                className="flex min-h-11 items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-muted-foreground transition hover:bg-muted hover:text-foreground"
                activeProps={{
                  className: "!bg-primary-soft !text-primary !font-semibold",
                }}
              >
                <item.icon className="size-4 shrink-0" aria-hidden="true" />
                <span>{item.label}</span>
              </Link>
            ))}
          </nav>
        </SheetContent>
      </Sheet>

      {/* Main Content */}
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full min-w-0 max-w-6xl flex-1 px-4 py-6 sm:px-6 sm:py-8"
      >
        <Outlet />
      </main>

      {/* Sign Out Confirmation Dialog */}
      <AlertDialog open={confirmLogout} onOpenChange={setConfirmLogout}>
        <AlertDialogContent className="max-w-[calc(100vw-2rem)] rounded-2xl sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>Are you sure you want to sign out?</AlertDialogTitle>
            <AlertDialogDescription>
              Any unsaved changes in an open form will be lost. You will need to sign in again to access the doctor panel.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmLogout(false);
                void runAction(logout, "Signed out.");
              }}
              className="bg-destructive text-destructive-foreground hover:opacity-90"
            >
              Yes, Sign Out
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
