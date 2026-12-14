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
  };
};

function MedFlowBrand() {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <div className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground shadow-xs">
        <svg
          viewBox="0 0 24 24"
          className="size-4"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M12 5v14M5 12h14" />
        </svg>
      </div>
      <div className="min-w-0">
        <span className="block min-w-0 truncate text-base font-bold leading-tight tracking-tight text-foreground">
          Neuro Spine Care Center
        </span>
        <span className="hidden text-xs font-medium text-muted-foreground sm:block">
          Clinical Workspace
        </span>
      </div>
    </div>
  );
}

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
  orientation = "horizontal",
}: {
  clinicId: string;
  onNavigate?: () => void;
  orientation?: "horizontal" | "vertical";
}) {
  const horizontal = orientation === "horizontal";

  return (
    <nav
      aria-label="Clinical Workspace"
      className={horizontal ? "hidden xl:flex items-center gap-1" : "flex flex-col gap-1 p-3"}
    >
      {navItems.map((item) => (
        <Link
          key={item.to}
          to={item.to}
          onClick={onNavigate}
          onMouseEnter={() => prefetchRoute(item.to, clinicId)}
          onFocus={() => prefetchRoute(item.to, clinicId)}
          activeOptions={{ exact: "exact" in item }}
          className={
            horizontal
              ? "flex min-h-10 items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-semibold text-muted-foreground transition hover:bg-muted hover:text-foreground 2xl:px-3 2xl:text-sm"
              : "flex min-h-11 w-full items-center gap-3 rounded-xl px-3.5 py-3 text-left text-sm font-medium text-muted-foreground transition hover:bg-muted hover:text-foreground"
          }
          activeProps={{
            className: "!bg-primary-soft !text-primary !font-semibold",
          }}
        >
          <item.icon className="size-4 shrink-0" aria-hidden="true" />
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

  const doctorName = branding.data?.doctor?.full_name?.trim() || profile?.fullName || "Doctor";
  const doctorSpecialty = branding.data?.doctor?.specialty?.trim() || "Clinical Workspace";
  const initials = initialsFor(doctorName);

  return (
    <div className="flex min-h-screen min-h-dvh flex-col overflow-x-clip bg-background text-foreground antialiased">
      <header className="sticky top-0 z-30 border-b border-border bg-card/95 backdrop-blur print:hidden">
        <div className="mx-auto w-full max-w-7xl px-3 sm:px-6 xl:px-8">
          <div className="flex min-h-16 items-center justify-between gap-2 sm:min-h-[72px] sm:gap-4">
            <Link to="/admin" className="min-w-0 shrink">
              <MedFlowBrand />
            </Link>

            <DoctorNav clinicId={primaryClinicId} />

            <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
              <div className="hidden xl:flex">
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
                <DropdownMenuContent align="end" className="w-64 rounded-xl p-1.5">
                  <DropdownMenuLabel className="px-2.5 py-2">
                    <p className="truncate text-sm font-semibold text-foreground">{doctorName}</p>
                    <p className="truncate text-xs font-normal text-muted-foreground">
                      {profile?.email || doctorSpecialty}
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

              <button
                type="button"
                aria-label="Open admin navigation"
                aria-expanded={mobileMenuOpen}
                onClick={() => setMobileMenuOpen(true)}
                className="grid size-9 shrink-0 place-items-center rounded-lg text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring xl:hidden"
              >
                <Menu className="size-5" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </header>

      <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
        <SheetContent side="left" className="flex w-[min(20rem,calc(100vw-2rem))] flex-col bg-card p-0">
          <SheetHeader className="border-b border-border px-5 py-4 text-left">
            <SheetTitle className="font-semibold text-foreground">
              <MedFlowBrand />
            </SheetTitle>
            <SheetDescription className="sr-only">
              Navigate the clinical workspace.
            </SheetDescription>
          </SheetHeader>
          <div className="flex-1 overflow-y-auto">
            <DoctorNav
              clinicId={primaryClinicId}
              orientation="vertical"
              onNavigate={() => setMobileMenuOpen(false)}
            />
          </div>
          <div className="mt-auto border-t border-border bg-muted/20 px-4 py-3">
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="Profile menu"
                  className="flex w-full items-center gap-3 rounded-xl p-1.5 text-left transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="grid size-9 shrink-0 place-items-center rounded-full bg-primary text-xs font-bold text-primary-foreground shadow-xs">
                    {initials}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-foreground">
                      {doctorName}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {profile?.email || doctorSpecialty}
                    </span>
                  </span>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="start" className="w-64 rounded-xl p-1.5">
                <DropdownMenuLabel className="px-2.5 py-2">
                  <p className="truncate text-sm font-semibold text-foreground">{doctorName}</p>
                  <p className="truncate text-xs font-normal text-muted-foreground">
                    {profile?.email || doctorSpecialty}
                  </p>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <Link
                    to="/admin/account"
                    onClick={() => setMobileMenuOpen(false)}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-sm"
                  >
                    <ShieldCheck className="size-4 text-primary" aria-hidden="true" />
                    Profile &amp; Account
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={() => {
                    setMobileMenuOpen(false);
                    setConfirmLogout(true);
                  }}
                  className="cursor-pointer rounded-lg px-2.5 py-2 text-sm font-medium text-destructive focus:bg-destructive/10 focus:text-destructive"
                >
                  <LogOut className="size-4" aria-hidden="true" />
                  Sign Out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </SheetContent>
      </Sheet>

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto flex w-full min-w-0 max-w-7xl flex-1 px-4 py-5 sm:px-6 sm:py-6 xl:px-8"
      >
        <div className="w-full min-w-0">
          <Outlet />
        </div>
      </main>

      <AlertDialog open={confirmLogout} onOpenChange={setConfirmLogout}>
        <AlertDialogContent className="w-[calc(100%-2rem)] max-w-md rounded-2xl">
          <AlertDialogHeader>
            <AlertDialogTitle>Sign out of Neuro Spine Care Center?</AlertDialogTitle>
            <AlertDialogDescription>
              Any unsaved changes in an open form will be lost. You will need to sign in again to
              access the clinical workspace.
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
