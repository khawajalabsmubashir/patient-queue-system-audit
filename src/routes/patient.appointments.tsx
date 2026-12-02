import { createFileRoute } from "@tanstack/react-router";
import { PatientDashboardView } from "@/components/patient-home";

export const Route = createFileRoute("/patient/appointments")({
  component: () => <PatientDashboardView />,
});

export const Appointments = PatientDashboardView;
