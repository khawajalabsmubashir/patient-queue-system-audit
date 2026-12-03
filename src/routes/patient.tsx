import { useEffect, useState, type MouseEvent } from "react";
import { useClinicContext } from "@/providers/clinic-provider";
import { useAuth } from "@/providers/auth-provider";
import { ProtectedRoute } from "@/components/protected-route";
import { logout } from "@/services/auth";
import { runAction } from "@/services/queue";
import { createFileRoute, Link, Outlet, useLocation } from "@tanstack/react-router";
import { LogOut, ShieldCheck } from "lucide-react";
import { NotificationCenter } from "@/components/notification-center";
import { prefetchClinicalData } from "@/components/clinical";
import { Logo } from "@/components/qc";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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

export const Route = createFileRoute("/patient")({ component: PatientLayout });

function initialsOf(name?: string) {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "PT";
  return parts.length === 1
    ? parts[0]!.slice(0, 2).toUpperCase()
    : (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
}

function PatientFooter() {
  const { pathname } = useLocation();
  const normalizedPath = pathname.replace(/\/$/, "") || "/patient/dashboard";
  const onDashboard =
    normalizedPath === "/patient/dashboard" ||
    normalizedPath === "/patient" ||
    normalizedPath === "/patient/appointments";

  const scrollToTop = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!onDashboard || typeof window === "undefined") return;
    e.preventDefault();
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const openBooking = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!onDashboard || typeof window === "undefined") return;
    e.preventDefault();
    window.dispatchEvent(new Event("queuecare:open-booking"));
  };

  const scrollToAppointments = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!onDashboard || typeof document === "undefined") return;
    const target = document.getElementById("your-appointments");
    if (target) {
      e.preventDefault();
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  return (
    <footer className="mt-14 bg-[#0d4633] text-emerald-50/90 print:hidden">
      <div className="mx-auto max-w-6xl px-5 py-10">
        <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-[1.45fr_1fr_1fr]">
          {/* Column 1: App Brand & Clinic Contacts */}
          <div className="min-w-0 space-y-3.5 text-sm">
            <p className="text-[15px] font-bold tracking-tight text-white">
              Neuro Spine Care Center
            </p>
            <div className="space-y-0.5 text-xs leading-relaxed text-emerald-100/80">
              <p className="font-bold text-white">Basic Health Centre</p>
              <p>
                Contact:{" "}
                <a
                  href="tel:+92622884120"
                  className="underline underline-offset-2 hover:text-white"
                >
                  +92 62 288 4120
                </a>
              </p>
            </div>
            <div className="space-y-0.5 text-xs leading-relaxed text-emerald-100/80">
              <p className="font-bold text-white">Neuro Spine Care Center - Main</p>
              <p>
                Contact:{" "}
                <a
                  href="tel:+92622889450"
                  className="underline underline-offset-2 hover:text-white"
                >
                  +92 62 288 9450
                </a>
              </p>
            </div>
          </div>

          {/* Column 2: Quick Links */}
          <div className="min-w-0 space-y-3">
            <h2 className="text-[11px] font-semibold uppercase tracking-[0.1em] text-emerald-200/75">
              Quick Links
            </h2>
            <ul className="space-y-2 text-xs">
              <li>
                <Link
                  to="/patient/dashboard"
                  onClick={scrollToTop}
                  className="text-emerald-100/80 hover:text-white"
                >
                  Patient Home
                </Link>
              </li>
              <li>
                <Link
                  to="/patient/dashboard"
                  search={{ book: "1" } as never}
                  onClick={openBooking}
                  className="text-emerald-100/80 hover:text-white"
                >
                  Book Appointment
                </Link>
              </li>
              <li>
                <Link to="/patient/profile" className="text-emerald-100/80 hover:text-white">
                  Profile &amp; Account
                </Link>
              </li>
            </ul>
          </div>

          {/* Column 3: Support & Hours */}
          <div className="min-w-0 space-y-3">
            <h2 className="text-[11px] font-semibold uppercase tracking-[0.1em] text-emerald-200/75">
              Support &amp; Hours
            </h2>
            <ul className="space-y-2 text-xs text-emerald-100/80">
              <li>Monday – Saturday: 9:00 AM – 8:00 PM</li>
              <li>Patient Desk Support Available</li>
              <li>
                <Link
                  to="/patient/dashboard"
                  hash="your-appointments"
                  onClick={scrollToAppointments}
                  className="text-emerald-100/80 hover:text-white"
                >
                  Visit Prescriptions &amp; Records
                </Link>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-8 flex flex-wrap items-center justify-between gap-2 border-t border-emerald-800/60 pt-5 text-xs text-emerald-200/70">
          <span>&copy; {new Date().getFullYear()} Neuro Spine Care Center. All rights reserved.</span>
          <span>Simple Patient Portal</span>
        </div>
      </div>
    </footer>
  );
}

function PatientLayout() {
  return (
    <ProtectedRoute role="patient">
      <PatientLayoutContent />
    </ProtectedRoute>
  );
}

function PatientLayoutContent() {
  const { pathname } = useLocation();
  const { profile } = useAuth();
  useClinicContext();
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);

  const normalizedPath = pathname.replace(/\/$/, "") || "/patient/dashboard";
  const isHomePage =
    normalizedPath === "/patient/dashboard" ||
    normalizedPath === "/patient" ||
    normalizedPath === "/patient/appointments";

  useEffect(() => {
    if (!isHomePage) return;
    prefetchClinicalData("/patient/summary");
    prefetchClinicalData("/patient/appointments");
    prefetchClinicalData("/patient/visits");
  }, [isHomePage]);

  return (
    <div className="flex min-h-screen flex-col overflow-x-clip bg-background">
      {/* Single Primary Navigation Bar (Logo left; Notifications & Profile right) */}
      <header className="sticky top-0 z-30 border-b border-border bg-card/95 backdrop-blur print:hidden">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <div className="flex h-16 items-center justify-between gap-2 sm:h-[72px] sm:gap-4">
            <Link to="/patient/dashboard" className="min-w-0 shrink">
              <Logo />
            </Link>

            <div className="flex shrink-0 items-center gap-2 sm:gap-2.5">
              <NotificationCenter />

              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label="Profile menu"
                    className="grid size-9 shrink-0 place-items-center rounded-full bg-primary text-xs font-bold text-primary-foreground shadow-xs transition hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:size-10 sm:text-sm"
                  >
                    {initialsOf(profile?.fullName)}
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60 rounded-xl p-1.5">
                  <DropdownMenuLabel className="px-2.5 py-2">
                    <p className="truncate text-sm font-semibold text-foreground">
                      {profile?.fullName || "Patient"}
                    </p>
                    {profile?.email && (
                      <p className="truncate text-xs font-normal text-muted-foreground">
                        {profile.email}
                      </p>
                    )}
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem asChild>
                    <Link
                      to="/patient/profile"
                      onMouseEnter={() => prefetchClinicalData("/patient/profile")}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-sm"
                    >
                      <ShieldCheck className="size-4 text-primary" aria-hidden="true" />
                      Profile &amp; Account
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() => setShowLogoutConfirm(true)}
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

      <AlertDialog open={showLogoutConfirm} onOpenChange={setShowLogoutConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Are you sure you want to sign out?</AlertDialogTitle>
            <AlertDialogDescription>
              You will need to log in again to access your account.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void runAction(logout, "Signed out.")}
              className="bg-destructive text-destructive-foreground hover:opacity-90"
            >
              Yes, Sign Out
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full min-w-0 min-h-[calc(100dvh-14rem)] max-w-6xl flex-1 px-4 py-6 sm:px-6 sm:py-8"
      >
        <Outlet />
      </main>

      {isHomePage && <PatientFooter />}
    </div>
  );
}
