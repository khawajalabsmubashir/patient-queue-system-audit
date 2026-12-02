import { createFileRoute } from "@tanstack/react-router";
import { PatientDashboardView } from "@/components/patient-home";

export const Route = createFileRoute("/patient/dashboard")({
  component: () => <PatientDashboardView />,
});

export const Dashboard = PatientDashboardView;
