import { createFileRoute } from "@tanstack/react-router";
import { OperationalAnalytics } from "@/components/operational-analytics";

export const Route = createFileRoute("/admin/reports")({
  component: () => <OperationalAnalytics reports />,
});
