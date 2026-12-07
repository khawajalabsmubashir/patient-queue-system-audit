import { useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { AlertTriangle, Receipt } from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { toast } from "sonner";
import { api } from "@/api/client";
import { ClinicalLoading, useClinicalData } from "@/components/clinical";
import { SelectField } from "@/components/form-controls";
import { Btn, PageHeader } from "@/components/qc";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { friendlyError } from "@/services/errors";
import type { ManagedClinic } from "@/types/local";

export const Route = createFileRoute("/admin/analytics")({
  component: PracticeAnalytics,
});

type ClinicMetric = {
  id: string;
  name: string;
  patients: number;
  appointments: number;
  waiting: number;
  completed: number;
  cancelled: number;
  revenue: number;
  outstanding: number;
};

type AnalyticsReport = {
  from: string;
  to: string;
  totals: {
    patients: number;
    appointments: number;
    waiting: number;
    completed: number;
    cancelled: number;
    revenue: number;
    outstanding: number;
  };
  clinics: ClinicMetric[];
  trend: { date: string; visits: number; revenue: number; averageWait: number }[];
  appointments: { scheduled_at: string; status: string; clinic_id: string }[];
};

type ExpensesResponse = {
  month: string;
  expenses: Record<string, number>;
};

const CAPSULE_COLORS = ["bg-amber-600", "bg-indigo-600", "bg-primary", "bg-purple-600"];

function recentMonths(): { value: string; label: string }[] {
  const now = new Date();
  const list: { value: string; label: string }[] = [];
  for (let i = 0; i < 6; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const label = d.toLocaleDateString("en-US", { month: "long", year: "numeric" });
    list.push({ value: `${y}-${m}`, label: i === 0 ? `${label} (Current)` : label });
  }
  return list;
}

function monthBounds(ym: string): { from: string; to: string } {
  const [yStr, mStr] = ym.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  const lastDay = new Date(y, m, 0).getDate();
  return {
    from: `${ym}-01`,
    to: `${ym}-${String(lastDay).padStart(2, "0")}`,
  };
}

function PracticeAnalytics() {
  const months = useMemo(() => recentMonths(), []);
  const [selectedMonth, setSelectedMonth] = useState(months[0]?.value ?? "2026-12");
  const [trendsWeek, setTrendsWeek] = useState("all");
  const [flowWeek, setFlowWeek] = useState("all");

  const { from, to } = monthBounds(selectedMonth);
  const reportRemote = useClinicalData<AnalyticsReport>(
    `/admin/analytics?clinicId=all&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&status=`,
  );
  const clinicsRemote = useClinicalData<ManagedClinic[]>("/admin/clinics");
  const expensesRemote = useClinicalData<ExpensesResponse>(
    `/admin/expenses?month=${encodeURIComponent(selectedMonth)}`,
  );

  const [expenseModalOpen, setExpenseModalOpen] = useState(false);
  const [expenseDraft, setExpenseDraft] = useState<Record<string, string>>({});
  const [savingExpenses, setSavingExpenses] = useState(false);

  const clinics = (clinicsRemote.data ?? []).filter((c) => c.active !== false);
  const report = reportRemote.data;
  const expensesMap = expensesRemote.data?.expenses ?? {};

  const clinicRows = useMemo(() => {
    const metricMap = new Map((report?.clinics ?? []).map((c) => [c.id, c]));
    return clinics.map((c) => {
      const m = metricMap.get(c.id);
      const completed = m?.completed ?? 0;
      const feePkr = c.consultationFee ?? 0;
      const grossRevenue = m?.revenue ? m.revenue : completed * feePkr;
      const loggedExpense =
        expensesMap[c.id] !== undefined ? Number(expensesMap[c.id]) : null;
      return {
        id: c.id,
        name: c.name,
        completedVisits: completed,
        revenue: grossRevenue,
        expenses: loggedExpense,
      };
    });
  }, [clinics, report?.clinics, expensesMap]);

  const totals = useMemo(() => {
    let completed = 0;
    let revenue = 0;
    let loggedExpenses = 0;
    const missingClinics: string[] = [];

    for (const row of clinicRows) {
      completed += row.completedVisits;
      revenue += row.revenue;
      if (row.expenses === null) {
        missingClinics.push(row.name);
      } else {
        loggedExpenses += row.expenses;
      }
    }

    const scheduledCount = (report?.appointments ?? []).filter(
      (a) => a.status === "scheduled" || a.status === "confirmed",
    ).length;

    const netProfit = revenue - loggedExpenses;
    const marginPct = revenue > 0 ? Math.round((netProfit / revenue) * 100) : 0;

    return {
      completed,
      scheduledCount,
      revenue,
      loggedExpenses,
      netProfit,
      marginPct,
      missingClinics,
    };
  }, [clinicRows, report?.appointments]);

  const weeklyTrendSeries = useMemo(() => {
    const buckets = [
      { label: "Week 1", completed: 0, scheduled: 0, revenue: 0 },
      { label: "Week 2", completed: 0, scheduled: 0, revenue: 0 },
      { label: "Week 3", completed: 0, scheduled: 0, revenue: 0 },
      { label: "Week 4", completed: 0, scheduled: 0, revenue: 0 },
    ];
    for (const pt of report?.trend ?? []) {
      const dayNum = Number(pt.date.slice(8, 10)) || 1;
      const idx = Math.min(3, Math.floor((dayNum - 1) / 7));
      const b = buckets[idx];
      if (b) {
        b.completed += pt.visits;
        b.revenue += pt.revenue;
      }
    }
    for (const apt of report?.appointments ?? []) {
      const dayNum = Number(String(apt.scheduled_at).slice(8, 10)) || 1;
      const idx = Math.min(3, Math.floor((dayNum - 1) / 7));
      const b = buckets[idx];
      if (b && (apt.status === "scheduled" || apt.status === "confirmed")) {
        b.scheduled += 1;
      }
    }
    if (trendsWeek !== "all") {
      const idx = Number(trendsWeek.replace("w", "")) - 1;
      const chosen = buckets[idx];
      return chosen ? [chosen] : buckets;
    }
    return buckets;
  }, [report?.trend, report?.appointments, trendsWeek]);

  const dailyFlowSeries = useMemo(() => {
    const dayNames = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const counts = new Map<string, number>(dayNames.map((d) => [d, 0]));
    for (const pt of report?.trend ?? []) {
      const dayNum = Number(pt.date.slice(8, 10)) || 1;
      const bucketIdx = Math.min(3, Math.floor((dayNum - 1) / 7));
      if (flowWeek !== "all" && `w${bucketIdx + 1}` !== flowWeek) continue;
      const d = new Date(`${pt.date}T12:00:00Z`);
      const name = d.toLocaleDateString("en-US", { weekday: "short", timeZone: "Asia/Karachi" });
      if (counts.has(name)) {
        counts.set(name, (counts.get(name) ?? 0) + pt.visits);
      }
    }
    return dayNames.map((day) => ({ day, patients: counts.get(day) ?? 0 }));
  }, [report?.trend, flowWeek]);

  const openExpenseModal = () => {
    const draft: Record<string, string> = {};
    for (const c of clinics) {
      const val = expensesMap[c.id];
      draft[c.id] = val !== undefined ? String(val) : "";
    }
    setExpenseDraft(draft);
    setExpenseModalOpen(true);
  };

  const handleSaveExpenses = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingExpenses(true);
    try {
      const payload: Record<string, number | null> = {};
      for (const c of clinics) {
        const raw = (expenseDraft[c.id] ?? "").trim();
        payload[c.id] = raw === "" ? null : Math.max(0, Math.round(Number(raw) || 0));
      }
      await api("/admin/expenses", {
        method: "PUT",
        body: { month: selectedMonth, expenses: payload },
      });
      toast.success("Monthly clinic expense figures updated");
      setExpenseModalOpen(false);
      expensesRemote.reload();
    } catch (err) {
      toast.error(friendlyError(err));
    } finally {
      setSavingExpenses(false);
    }
  };

  if (!reportRemote.data && reportRemote.error) {
    return <ClinicalLoading error={reportRemote.error} retry={reportRemote.reload} />;
  }

  const maxClinicRev = Math.max(...clinicRows.map((r) => r.revenue), 1);
  const activeMonthLabel =
    months.find((m) => m.value === selectedMonth)?.label.replace(" (Current)", "") ??
    selectedMonth;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Practice & Financial Analytics"
        sub="Monthly clinical throughput, PKR revenue growth, and clinic profitability."
        right={
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
            <SelectField
              aria-label="Select month"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="h-10 rounded-xl border border-input bg-card px-3 text-xs font-medium sm:w-52 sm:text-sm"
            >
              {months.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </SelectField>
            <Btn type="button" onClick={openExpenseModal} className="w-full sm:w-auto">
              <Receipt className="size-4" aria-hidden="true" />
              <span>Configure Clinic Expenses</span>
            </Btn>
          </div>
        }
      />

      {/* 4-Column KPI Strip */}
      <div className="surface grid grid-cols-1 divide-y divide-border sm:grid-cols-2 sm:divide-x sm:divide-y-0 lg:grid-cols-4">
        <div className="p-5">
          <p className="text-xs font-bold uppercase tracking-wider text-foreground/75">
            Completed Visits
          </p>
          <p className="tabular-nums mt-2 text-3xl font-bold tracking-tight text-foreground">
            {totals.completed.toLocaleString()}
          </p>
          <p className="mt-2 text-xs font-medium text-emerald-700">
            Completed in {activeMonthLabel}
          </p>
        </div>
        <div className="p-5">
          <p className="text-xs font-bold uppercase tracking-wider text-foreground/75">
            Scheduled / Pending
          </p>
          <p className="tabular-nums mt-2 text-3xl font-bold tracking-tight text-foreground">
            {totals.scheduledCount}
          </p>
          <p className="mt-2 flex items-center gap-1.5 text-xs font-medium text-foreground/75">
            <span className="inline-block size-2 rounded-full bg-amber-500" />
            <span>Upcoming scheduled slots</span>
          </p>
        </div>
        <div className="p-5">
          <p className="text-xs font-bold uppercase tracking-wider text-foreground/75">
            Monthly Income
          </p>
          <p className="tabular-nums mt-2 text-3xl font-bold tracking-tight text-foreground">
            PKR {totals.revenue.toLocaleString()}
          </p>
          <p className="mt-2 text-xs font-medium text-emerald-700">Gross clinic revenue</p>
        </div>
        <div className="p-5">
          <p className="text-xs font-bold uppercase tracking-wider text-foreground/75">
            Net Profit
          </p>
          <p className="tabular-nums mt-2 text-3xl font-bold tracking-tight text-foreground">
            {totals.netProfit < 0 ? "-" : ""}PKR {Math.abs(totals.netProfit).toLocaleString()}
            {totals.missingClinics.length > 0 ? "*" : ""}
          </p>
          <p className="mt-2 text-xs font-medium">
            {totals.missingClinics.length > 0 ? (
              <span className="text-amber-700">
                Partial ({totals.missingClinics.length} clinic missing expenses)
              </span>
            ) : (
              <span className={totals.netProfit >= 0 ? "text-emerald-700" : "text-destructive"}>
                {totals.marginPct}% net margin
              </span>
            )}
          </p>
        </div>
      </div>

      {/* Middle Row: Charts */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="surface p-5 lg:col-span-6">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-foreground">Monthly Appointment Trends</h2>
              <p className="text-xs font-medium text-foreground/75">
                Completed vs scheduled visits
              </p>
            </div>
            <SelectField
              aria-label="Filter trend week"
              value={trendsWeek}
              onChange={(e) => setTrendsWeek(e.target.value)}
              className="h-9 rounded-lg border border-input bg-card px-2.5 text-xs font-semibold"
            >
              <option value="all">All Weeks</option>
              <option value="w1">Week 1</option>
              <option value="w2">Week 2</option>
              <option value="w3">Week 3</option>
              <option value="w4">Week 4</option>
            </SelectField>
          </div>
          <div className="h-48 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={weeklyTrendSeries}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: "#64748b" }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#64748b" }} />
                <Tooltip />
                <Line
                  type="monotone"
                  dataKey="completed"
                  name="Completed"
                  stroke="#4f46e5"
                  strokeWidth={2.5}
                />
                <Line
                  type="monotone"
                  dataKey="scheduled"
                  name="Scheduled"
                  stroke="#f59e0b"
                  strokeWidth={2.5}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="surface p-5 lg:col-span-6">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-foreground">Revenue Growth (PKR)</h2>
              <p className="text-xs font-medium text-foreground/75">
                Weekly clinic income breakdown
              </p>
            </div>
            <span className="text-xs font-semibold text-foreground/75">{activeMonthLabel}</span>
          </div>
          <div className="h-48 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={weeklyTrendSeries}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: "#64748b" }} />
                <YAxis tick={{ fontSize: 11, fill: "#64748b" }} />
                <Tooltip formatter={(val: number) => `PKR ${val.toLocaleString()}`} />
                <Bar dataKey="revenue" name="Revenue (PKR)" fill="#4f46e5" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Bottom Row */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="surface flex flex-col justify-between p-5 lg:col-span-5">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h2 className="text-base font-bold text-foreground">Clinic-Wise Revenue (PKR)</h2>
              <p className="text-xs font-medium text-foreground/75">Gross income per clinic</p>
            </div>
            <span className="text-xs font-semibold text-foreground/75">{activeMonthLabel}</span>
          </div>
          <div className="flex h-44 items-end justify-around gap-4 px-2 pt-3">
            {clinicRows.map((c, idx) => {
              const heightPct = Math.max(Math.round((c.revenue / maxClinicRev) * 100), 24);
              const shortLabel = c.name.split(" ")[0] ?? c.name;
              const revK = `${Math.round(c.revenue / 1000)}k`;
              const color = CAPSULE_COLORS[idx % CAPSULE_COLORS.length] ?? "bg-primary";
              return (
                <div
                  key={c.id}
                  className="flex max-w-[68px] flex-1 flex-col items-center gap-2"
                >
                  <div className="flex h-40 w-full items-end justify-center">
                    <div
                      className={`flex w-11 items-center justify-center rounded-2xl ${color} text-xs font-bold text-white shadow-xs transition-all duration-500 sm:w-12`}
                      style={{ height: `${heightPct}%` }}
                    >
                      {revK}
                    </div>
                  </div>
                  <span className="max-w-full truncate text-xs font-semibold text-foreground/75">
                    {shortLabel}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="surface p-5 lg:col-span-7">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-foreground">Weekly Patient Flow</h2>
              <p className="text-xs font-medium text-foreground/75">
                Hover any day for exact patient count
              </p>
            </div>
            <SelectField
              aria-label="Filter flow week"
              value={flowWeek}
              onChange={(e) => setFlowWeek(e.target.value)}
              className="h-9 rounded-lg border border-input bg-card px-2.5 text-xs font-semibold"
            >
              <option value="all">Full Month</option>
              <option value="w4">Week 4</option>
              <option value="w3">Week 3</option>
              <option value="w2">Week 2</option>
              <option value="w1">Week 1</option>
            </SelectField>
          </div>
          <div className="h-44 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={dailyFlowSeries}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="day" tick={{ fontSize: 11, fill: "#64748b" }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#64748b" }} />
                <Tooltip />
                <Area
                  type="monotone"
                  dataKey="patients"
                  name="Patients Seen"
                  stroke="#4f46e5"
                  fill="#e0e7ff"
                  strokeWidth={2.5}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Profitability Table */}
      <section className="surface overflow-hidden">
        <div className="flex flex-col justify-between gap-3 border-b border-border px-5 py-4 sm:flex-row sm:items-center">
          <div>
            <h2 className="text-base font-bold text-foreground">
              Profitability by Clinic (PKR)
            </h2>
            <p className="text-xs font-medium text-foreground/75 sm:text-sm">
              Gross revenue vs logged operating expenses
            </p>
          </div>
          <Btn type="button" variant="secondary" onClick={openExpenseModal} className="w-fit">
            + Update Monthly Expenses
          </Btn>
        </div>

        {totals.missingClinics.length > 0 && (
          <div className="mx-5 mt-4 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3.5">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-700" aria-hidden="true" />
            <div className="text-xs text-amber-950">
              <p className="font-semibold">Incomplete Expense Data Detected</p>
              <p className="mt-0.5">
                Missing monthly operating expense inputs for: {totals.missingClinics.join(", ")}.
                Net profit for those clinics is withheld until expenses are entered.
              </p>
            </div>
          </div>
        )}

        {/* Mobile Cards */}
        <div className="divide-y divide-border md:hidden">
          {clinicRows.map((row) => {
            const hasExpenses = row.expenses !== null;
            const net = hasExpenses ? row.revenue - (row.expenses ?? 0) : null;
            return (
              <div key={row.id} className="space-y-2 p-5 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-foreground">{row.name}</span>
                  <span className="text-xs font-semibold text-foreground/75">
                    {row.completedVisits} visits
                  </span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="font-medium text-foreground/75">Gross Revenue</span>
                  <span className="font-semibold text-foreground">
                    PKR {row.revenue.toLocaleString()}
                  </span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="font-medium text-foreground/75">Logged Expenses</span>
                  <span className="font-semibold text-foreground">
                    {hasExpenses ? `PKR ${(row.expenses ?? 0).toLocaleString()}` : "Not entered"}
                  </span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="font-medium text-foreground/75">Net Profit</span>
                  <span
                    className={`font-bold ${
                      !hasExpenses
                        ? "text-muted-foreground"
                        : (net ?? 0) >= 0
                          ? "text-emerald-700"
                          : "text-destructive"
                    }`}
                  >
                    {!hasExpenses
                      ? "Pending Input"
                      : `${(net ?? 0) < 0 ? "-" : ""}PKR ${Math.abs(net ?? 0).toLocaleString()}`}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        {/* Desktop Table */}
        <div className="mt-2 hidden overflow-x-auto md:block">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-border bg-muted/40 text-xs font-semibold uppercase tracking-wider text-foreground/75">
                <th className="px-5 py-3">Clinic Name</th>
                <th className="px-5 py-3">Completed Visits</th>
                <th className="px-5 py-3">Gross Revenue</th>
                <th className="px-5 py-3">Logged Expenses</th>
                <th className="px-5 py-3">Net Profit</th>
                <th className="px-5 py-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border text-sm">
              {clinicRows.map((row) => {
                const hasExpenses = row.expenses !== null;
                const net = hasExpenses ? row.revenue - (row.expenses ?? 0) : null;
                return (
                  <tr key={row.id} className="transition hover:bg-muted/30">
                    <td className="px-5 py-3.5 font-semibold text-foreground">{row.name}</td>
                    <td className="px-5 py-3.5 font-medium text-foreground/80">
                      {row.completedVisits} visits
                    </td>
                    <td className="px-5 py-3.5 font-semibold text-foreground">
                      PKR {row.revenue.toLocaleString()}
                    </td>
                    <td className="px-5 py-3.5 font-medium text-foreground/80">
                      {hasExpenses ? (
                        `PKR ${(row.expenses ?? 0).toLocaleString()}`
                      ) : (
                        <button
                          type="button"
                          onClick={openExpenseModal}
                          className="text-xs font-semibold text-amber-700 underline"
                        >
                          Add Expenses
                        </button>
                      )}
                    </td>
                    <td
                      className={`px-5 py-3.5 font-bold ${
                        !hasExpenses
                          ? "text-muted-foreground"
                          : (net ?? 0) >= 0
                            ? "text-emerald-700"
                            : "text-destructive"
                      }`}
                    >
                      {!hasExpenses
                        ? "Pending Input"
                        : `${(net ?? 0) < 0 ? "-" : ""}PKR ${Math.abs(net ?? 0).toLocaleString()}`}
                    </td>
                    <td className="px-5 py-3.5">
                      {!hasExpenses ? (
                        <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800">
                          Expense Input Needed
                        </span>
                      ) : (net ?? 0) > 50000 ? (
                        <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700">
                          High Performing
                        </span>
                      ) : (net ?? 0) >= 0 ? (
                        <span className="inline-flex items-center rounded-full border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700">
                          Profitable
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-full border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-700">
                          Underperforming (Loss)
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Configure Monthly Clinic Expenses Dialog */}
      <Dialog
        open={expenseModalOpen}
        onOpenChange={(open) => {
          if (!open && !savingExpenses) setExpenseModalOpen(false);
        }}
      >
        <DialogContent className="max-h-[90dvh] rounded-2xl">
          <div className="border-b border-border pb-3 pr-8">
            <DialogTitle className="text-lg font-bold sm:text-xl">
              Clinic Operating Expenses
            </DialogTitle>
            <DialogDescription className="mt-0.5 text-xs font-medium text-foreground/75 sm:text-sm">
              {activeMonthLabel}
            </DialogDescription>
          </div>
          <form onSubmit={handleSaveExpenses} className="space-y-4">
            <div className="max-h-[55vh] space-y-3 overflow-y-auto">
              {clinicRows.map((row) => (
                <div
                  key={row.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-3.5"
                >
                  <div>
                    <p className="text-sm font-semibold text-foreground">{row.name}</p>
                    <p className="text-xs font-medium text-foreground/75">
                      Gross Revenue: PKR {row.revenue.toLocaleString()}
                    </p>
                  </div>
                  <div className="w-40">
                    <label className="mb-1 block text-xs font-semibold uppercase text-foreground/70">
                      Expenses (PKR)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step={500}
                      placeholder="Not entered"
                      value={expenseDraft[row.id] ?? ""}
                      onChange={(e) =>
                        setExpenseDraft((prev) => ({ ...prev, [row.id]: e.target.value }))
                      }
                      className="h-10 w-full rounded-lg border border-input bg-card px-3 text-sm font-semibold text-foreground focus:border-primary focus:outline-none"
                    />
                  </div>
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Btn
                type="button"
                variant="secondary"
                disabled={savingExpenses}
                onClick={() => setExpenseModalOpen(false)}
              >
                Cancel
              </Btn>
              <Btn type="submit" disabled={savingExpenses}>
                {savingExpenses ? "Saving…" : "Save Expenses"}
              </Btn>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
