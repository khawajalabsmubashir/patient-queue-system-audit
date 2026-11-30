import { Suspense, lazy } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { ClinicalLoading } from "@/components/clinical";

const OperationalAnalytics = lazy(() =>
  import("@/components/operational-analytics").then((m) => ({
    default: m.OperationalAnalytics,
  })),
);

export const Route = createFileRoute("/admin/reports")({
  component: () => (
    <Suspense fallback={<ClinicalLoading error="" retry={() => {}} />}>
      <OperationalAnalytics reports />
    </Suspense>
  ),
});
