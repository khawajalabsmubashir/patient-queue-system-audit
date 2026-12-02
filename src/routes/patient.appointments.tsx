import { createFileRoute } from "@tanstack/react-router";
import { Dashboard } from "./patient.dashboard";

export const Route = createFileRoute("/patient/appointments")({ component: Dashboard });

export const Appointments = Dashboard;
