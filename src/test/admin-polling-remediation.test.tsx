import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock("@/api/client", () => ({ api: mocks.api }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opts: unknown) => opts,
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
  useNavigate: () => mocks.navigate,
}));
vi.mock("@/providers/auth-provider", () => ({
  useAuth: () => ({
    profile: {
      id: "admin-1",
      uid: "admin-1",
      fullName: "Dr. Ayesha Khan",
      email: "admin@queuecare.local",
      phone: "03001234567",
      role: "admin",
      clinicId: "clinic-1",
    },
    loading: false,
    error: "",
    retry: vi.fn(),
  }),
}));
vi.mock("@/providers/clinic-provider", () => ({
  useClinicContext: () => ({
    selected: "all",
    clinics: [{ id: "clinic-1", name: "Main Clinic", active: true }],
    select: vi.fn(),
    error: "",
  }),
}));
vi.mock("@/components/appointment-slot-picker", () => ({
  AppointmentSlotPicker: ({ defaultValue }: { defaultValue: string }) => (
    <input type="hidden" name="scheduledAt" value={defaultValue.slice(0, 16)} readOnly />
  ),
}));

import { useVisibilityRefresh } from "@/components/clinical";
import { DoctorHomeOverview } from "@/routes/admin.index";

const clinicsFixture = [
  {
    id: "clinic-1",
    name: "Main Clinic",
    city: "Lahore",
    area: "Gulberg",
    openingTime: "09:00",
    closingTime: "13:00",
    active: true,
  },
];

const appointmentFixture = {
  id: "apt-1",
  patientId: "pat-1",
  patientName: "Ali Raza",
  clinicId: "clinic-1",
  clinicName: "Main Clinic",
  scheduledAt: "2026-12-18T10:00",
  status: "scheduled",
  reason: "Follow-up",
};

function setupDefaultApiResponses() {
  mocks.api.mockImplementation(async (path: string, options?: { method?: string }) => {
    if (path.startsWith("/admin/today")) {
      return {
        date: "2026-12-18",
        clinics: clinicsFixture,
        appointments: [appointmentFixture],
      };
    }
    if (path.startsWith("/admin/appointments")) {
      return [appointmentFixture];
    }
    if (path === "/admin/clinics") {
      return clinicsFixture;
    }
    if (path.startsWith("/admin/branding")) {
      return { doctor: { full_name: "Dr. Ayesha Khan" } };
    }
    if (path.startsWith("/admin/doctor-availability")) {
      return { windows: [{ weekday: 1, startTime: "09:00", endTime: "13:00" }] };
    }
    if (path.startsWith("/operations/appointments/") && options?.method === "PUT") {
      return { ...appointmentFixture };
    }
    return {};
  });
}

function apiPaths() {
  return mocks.api.mock.calls.map(([path]) => String(path));
}

function countPath(prefix: string) {
  return apiPaths().filter((p) => p.startsWith(prefix)).length;
}

async function flushEffects() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  cleanup();
  mocks.api.mockReset();
  mocks.navigate.mockReset();
  window.dispatchEvent(new Event("queuecare:clear-cache"));
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

it("does not poll in the background when Admin Home stays open and idle", async () => {
  vi.useFakeTimers();
  setupDefaultApiResponses();

  render(<DoctorHomeOverview />);
  await flushEffects();

  expect(screen.getAllByText("Ali Raza").length).toBeGreaterThan(0);
  const initialCalls = apiPaths().length;
  expect(countPath("/admin/today")).toBe(1);
  expect(countPath("/admin/appointments")).toBe(1);
  expect(countPath("/admin/clinics")).toBe(1);
  expect(countPath("/admin/doctor-availability")).toBe(1);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(120_000);
  });

  expect(apiPaths().length).toBe(initialCalls);
});

it("does not refetch clinics or doctor-availability when appointments update", async () => {
  setupDefaultApiResponses();

  render(<DoctorHomeOverview />);
  await screen.findAllByText("Ali Raza");

  const initialClinics = countPath("/admin/clinics");
  const initialAvailability = countPath("/admin/doctor-availability");
  const initialToday = countPath("/admin/today");
  const initialAppts = countPath("/admin/appointments");

  act(() => {
    window.dispatchEvent(new Event("queuecare:appointments-updated"));
  });

  await waitFor(() => {
    expect(countPath("/admin/today")).toBe(initialToday + 1);
    expect(countPath("/admin/appointments")).toBe(initialAppts + 1);
  });

  expect(countPath("/admin/clinics")).toBe(initialClinics);
  expect(countPath("/admin/doctor-availability")).toBe(initialAvailability);
});

it("coalesces focus and visibilitychange into a single refresh after cooldown", async () => {
  vi.useFakeTimers();
  setupDefaultApiResponses();

  render(<DoctorHomeOverview />);
  await flushEffects();
  expect(screen.getAllByText("Ali Raza").length).toBeGreaterThan(0);

  const beforeToday = countPath("/admin/today");
  const beforeAppts = countPath("/admin/appointments");
  const beforeClinics = countPath("/admin/clinics");

  // Rapid focus shortly after mount is ignored
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  await flushEffects();
  expect(countPath("/admin/today")).toBe(beforeToday);

  // Returning after 35s with both visibilitychange and focus produces only one refresh
  await act(async () => {
    await vi.advanceTimersByTimeAsync(35_000);
  });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  await flushEffects();

  expect(countPath("/admin/today")).toBe(beforeToday + 1);
  expect(countPath("/admin/appointments")).toBe(beforeAppts + 1);
  expect(countPath("/admin/clinics")).toBe(beforeClinics);
});

it("refreshes dashboard datasets once after rescheduling without reloading clinics or availability", async () => {
  setupDefaultApiResponses();

  render(<DoctorHomeOverview />);
  await screen.findAllByText("Ali Raza");

  const initialToday = countPath("/admin/today");
  const initialAppts = countPath("/admin/appointments");
  const initialClinics = countPath("/admin/clinics");
  const initialAvailability = countPath("/admin/doctor-availability");

  fireEvent.click(screen.getAllByRole("button", { name: "Reschedule" })[0]!);
  const confirmButton = await screen.findByRole("button", { name: "Confirm Reschedule" });
  fireEvent.click(confirmButton);

  await waitFor(() => {
    expect(countPath("/operations/appointments/")).toBe(1);
    expect(countPath("/admin/today")).toBe(initialToday + 1);
    expect(countPath("/admin/appointments")).toBe(initialAppts + 1);
  });

  expect(countPath("/admin/clinics")).toBe(initialClinics);
  expect(countPath("/admin/doctor-availability")).toBe(initialAvailability);
});

it("reloads clinics and doctor-availability only on explicit clinic configuration events", async () => {
  setupDefaultApiResponses();

  render(<DoctorHomeOverview />);
  await screen.findAllByText("Ali Raza");

  const initialClinics = countPath("/admin/clinics");
  const initialAvailability = countPath("/admin/doctor-availability");

  act(() => {
    window.dispatchEvent(new Event("queuecare:clinics"));
  });

  await waitFor(() => {
    expect(countPath("/admin/clinics")).toBe(initialClinics + 1);
    expect(countPath("/admin/doctor-availability")).toBe(initialAvailability + 1);
  });
});

it("useVisibilityRefresh ignores hidden tabs and coalesces bursts within cooldown", () => {
  vi.useFakeTimers();
  const spy = vi.fn();
  renderHook(() => useVisibilityRefresh(spy, { cooldownMs: 30_000 }));

  act(() => {
    vi.advanceTimersByTime(35_000);
  });

  const hiddenDescriptor = Object.getOwnPropertyDescriptor(document, "hidden");
  Object.defineProperty(document, "hidden", { configurable: true, value: true });
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(spy).not.toHaveBeenCalled();

  Object.defineProperty(document, "hidden", { configurable: true, value: false });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  expect(spy).toHaveBeenCalledTimes(1);

  if (hiddenDescriptor) {
    Object.defineProperty(document, "hidden", hiddenDescriptor);
  }
});
