import { useEffect, useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { AlertTriangle, Calendar, X } from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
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
  rescheduled?: number;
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
    rescheduled?: number;
    cancelled: number;
    revenue: number;
    outstanding: number;
  };
  clinics: ClinicMetric[];
  trend: {
    date: string;
    visits: number;
    rescheduled?: number;
    revenue: number;
    averageWait: number;
  }[];
  appointments: { scheduled_at: string; status: string; clinic_id: string }[];
};

type ExpensesResponse = {
  month: string;
  expenses: Record<string, number>;
};

const CAPSULE_COLORS = ["bg-amber-600", "bg-indigo-600", "bg-teal-600", "bg-purple-600"];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

function recentMonths(): { value: string; label: string; shortLabel: string }[] {
  const now = new Date();
  const list: { value: string; label: string; shortLabel: string }[] = [];
  for (let i = 0; i < 6; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const label = d.toLocaleDateString("en-US", { month: "long", year: "numeric" });
    const shortLabel = d.toLocaleDateString("en-US", { month: "short" });
    list.push({
      value: `${y}-${m}`,
      label: i === 0 ? `${label} (Current)` : label,
      shortLabel: i === 0 ? `${shortLabel} (Est)` : shortLabel,
    });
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

function weekBucketIndex(dateStr: string): number {
  const dayNum = Number(dateStr.slice(8, 10)) || 1;
  return Math.min(3, Math.floor((dayNum - 1) / 7));
}

function weekdayShort(dateStr: string): string {
  const d = new Date(`${dateStr.slice(0, 10)}T12:00:00Z`);
  return d.toLocaleDateString("en-US", { weekday: "short", timeZone: "Asia/Karachi" });
}

function PracticeAnalytics() {
  const months = useMemo(() => recentMonths(), []);
  const [selectedMonth, setSelectedMonth] = useState(months[0]?.value ?? "2026-12");
  const [trendsWeek, setTrendsWeek] = useState("all");
  const [flowWeek, setFlowWeek] = useState(() => {
    const todayDay = new Date().getDate();
    return `w${Math.min(4, Math.floor((todayDay - 1) / 7) + 1)}`;
  });

  const { from, to } = monthBounds(selectedMonth);
  const reportRemote = useClinicalData<AnalyticsReport>(
    `/admin/analytics?clinicId=all&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&status=`,
  );

  // Independent 6-month window (past 5 months + current month) for Revenue Growth (PKR)
  const sixMonthRange = useMemo(() => {
    const oldest = months[months.length - 1]?.value ?? selectedMonth;
    const newest = months[0]?.value ?? selectedMonth;
    return {
      from: monthBounds(oldest).from,
      to: monthBounds(newest).to,
    };
  }, [months, selectedMonth]);

  const sixMonthRemote = useClinicalData<AnalyticsReport>(
    `/admin/analytics?clinicId=all&from=${encodeURIComponent(sixMonthRange.from)}&to=${encodeURIComponent(sixMonthRange.to)}&status=`,
  );

  const clinicsRemote = useClinicalData<ManagedClinic[]>("/admin/clinics");
  const expensesRemote = useClinicalData<ExpensesResponse>(
    `/admin/expenses?month=${encodeURIComponent(selectedMonth)}`,
  );

  // Expense modal state
  const [expenseModalOpen, setExpenseModalOpen] = useState(false);
  const [expenseDraft, setExpenseDraft] = useState<Record<string, string>>({});
  const [savingExpenses, setSavingExpenses] = useState(false);

  useEffect(() => {
    if (!expenseModalOpen) return;
    const root = document.documentElement;
    const prevOverflow = document.body.style.overflow;
    root.classList.add("dialog-scroll-locked");
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
      if (!root.getAttribute("data-modal-lock-count")) {
        root.classList.remove("dialog-scroll-locked");
      }
    };
  }, [expenseModalOpen]);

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

  // Monthly Appointment Trends: Completed vs Rescheduled
  // All Weeks => 4 weekly dots; Week 1..4 => Mon..Sun daily dots for selected week
  const appointmentTrendSeries = useMemo(() => {
    const trendPoints = report?.trend ?? [];
    if (trendsWeek === "all") {
      const buckets = [
        { label: "Week 1", completed: 0, rescheduled: 0 },
        { label: "Week 2", completed: 0, rescheduled: 0 },
        { label: "Week 3", completed: 0, rescheduled: 0 },
        { label: "Week 4", completed: 0, rescheduled: 0 },
      ];
      for (const pt of trendPoints) {
        const idx = weekBucketIndex(pt.date);
        const b = buckets[idx];
        if (b) {
          b.completed += pt.visits;
          b.rescheduled += pt.rescheduled ?? 0;
        }
      }
      return buckets;
    }

    const targetWeekIdx = Number(trendsWeek.replace("w", "")) - 1;
    const dayMap = new Map<string, { completed: number; rescheduled: number }>(
      WEEKDAYS.map((d) => [d, { completed: 0, rescheduled: 0 }]),
    );
    for (const pt of trendPoints) {
      if (weekBucketIndex(pt.date) !== targetWeekIdx) continue;
      const dayName = weekdayShort(pt.date);
      const entry = dayMap.get(dayName);
      if (entry) {
        entry.completed += pt.visits;
        entry.rescheduled += pt.rescheduled ?? 0;
      }
    }
    return WEEKDAYS.map((day) => ({
      label: day,
      completed: dayMap.get(day)?.completed ?? 0,
      rescheduled: dayMap.get(day)?.rescheduled ?? 0,
    }));
  }, [report?.trend, trendsWeek]);

  // Independent 6-Month Revenue Growth (PKR): past 5 months + current month (Est)
  const { revenueGrowthSeries, revenueTicks } = useMemo(() => {
    const chronologicalMonths = [...months].reverse();
    const byMonth = new Map<string, number>(chronologicalMonths.map((m) => [m.value, 0]));
    for (const pt of sixMonthRemote.data?.trend ?? []) {
      const ym = pt.date.slice(0, 7);
      if (byMonth.has(ym)) {
        byMonth.set(ym, (byMonth.get(ym) ?? 0) + pt.revenue);
      }
    }
    const series = chronologicalMonths.map((m) => ({
      month: m.shortLabel,
      revenue: byMonth.get(m.value) ?? 0,
    }));
    const maxVal = Math.max(...series.map((s) => s.revenue), 0);
    const step = 50_000;
    const topTick = Math.max(150_000, Math.ceil(maxVal / step) * step);
    const ticks: number[] = [];
    for (let v = 0; v <= topTick; v += step) ticks.push(v);
    return { revenueGrowthSeries: series, revenueTicks: ticks };
  }, [months, sixMonthRemote.data?.trend]);

  // Weekly Patient Flow (Mon..Sun for selected week of selectedMonth)
  const dailyFlowSeries = useMemo(() => {
    const counts = new Map<string, number>(WEEKDAYS.map((d) => [d, 0]));
    const targetIdx = Number(flowWeek.replace("w", "")) - 1;
    for (const pt of report?.trend ?? []) {
      if (weekBucketIndex(pt.date) !== targetIdx) continue;
      const name = weekdayShort(pt.date);
      if (counts.has(name)) {
        counts.set(name, (counts.get(name) ?? 0) + pt.visits);
      }
    }
    return WEEKDAYS.map((day) => ({ day, patients: counts.get(day) ?? 0 }));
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
    return (
      <ClinicalLoading
        error={reportRemote.error}
        retry={reportRemote.reload}
        label="Loading practice analytics…"
      />
    );
  }

  const maxClinicRev = Math.max(...clinicRows.map((r) => r.revenue), 1);
  const activeMonthLabel =
    months.find((m) => m.value === selectedMonth)?.label.replace(" (Current)", "") ??
    selectedMonth;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900 tracking-tight">
            Practice &amp; Financial Analytics
          </h2>
          <p className="text-sm text-slate-500 mt-0.5">
            Monthly clinical throughput, PKR revenue growth, and clinic profitability.
          </p>
        </div>
        <div className="flex items-center gap-2 bg-white border border-slate-200 rounded-xl px-3 py-2 shadow-xs w-full sm:w-auto shrink-0">
          <Calendar className="w-4 h-4 text-slate-400 shrink-0" />
          <select
            value={selectedMonth}
            onChange={(e) => setSelectedMonth(e.target.value)}
            aria-label="Select month"
            className="w-full sm:w-auto flex-1 min-w-0 text-xs sm:text-sm font-medium text-slate-700 bg-transparent focus:outline-none cursor-pointer"
          >
            {months.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* 4-Column KPI Strip */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-100">
        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Completed Visits</p>
          <p className="text-3xl font-bold text-slate-900 mt-2 tracking-tight tabular-nums">
            {totals.completed.toLocaleString()}
          </p>
          <p className="text-xs font-medium text-emerald-600 mt-2">
            Completed in {activeMonthLabel}
          </p>
        </div>
        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Scheduled / Pending</p>
          <p className="text-3xl font-bold text-slate-900 mt-2 tracking-tight tabular-nums">
            {totals.scheduledCount}
          </p>
          <p className="text-xs font-medium text-slate-500 mt-2 flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-amber-500 inline-block" />
            <span>Upcoming scheduled slots</span>
          </p>
        </div>
        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Monthly Income</p>
          <p className="text-3xl font-bold text-slate-900 mt-2 tracking-tight tabular-nums">
            PKR {totals.revenue.toLocaleString()}
          </p>
          <p className="text-xs font-medium text-emerald-600 mt-2">Gross clinic revenue</p>
        </div>
        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Net Profit</p>
          <p className="text-3xl font-bold text-slate-900 mt-2 tracking-tight tabular-nums">
            {totals.netProfit < 0 ? "-" : ""}PKR {Math.abs(totals.netProfit).toLocaleString()}
            {totals.missingClinics.length > 0 ? "*" : ""}
          </p>
          <p className="text-xs font-medium text-slate-500 mt-2">
            {totals.missingClinics.length > 0 ? (
              <span className="text-amber-600">
                Partial ({totals.missingClinics.length} clinic missing expenses)
              </span>
            ) : (
              <span className={totals.netProfit >= 0 ? "text-emerald-600" : "text-rose-600"}>
                {totals.marginPct}% net margin
              </span>
            )}
          </p>
        </div>
      </div>

      {/* Middle Row: Monthly Appointment Trends & Independent 6-Month Revenue Growth */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-6 bg-white p-5 rounded-2xl border border-slate-200/80 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h3 className="font-semibold text-slate-900 text-base">
                Monthly Appointment Trends
              </h3>
              <p className="text-[11px] text-slate-400">
                Completed vs rescheduled appointments ({activeMonthLabel})
              </p>
            </div>
            <select
              value={trendsWeek}
              onChange={(e) => setTrendsWeek(e.target.value)}
              aria-label="Select week for appointment trends"
              className="text-xs font-semibold bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-slate-700 focus:outline-none focus:border-teal-500"
            >
              <option value="all">All Weeks</option>
              <option value="w1">Week 1</option>
              <option value="w2">Week 2</option>
              <option value="w3">Week 3</option>
              <option value="w4">Week 4</option>
            </select>
          </div>
          <div className="h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart
                data={appointmentTrendSeries}
                margin={{ top: 10, right: 16, left: -12, bottom: 4 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                <XAxis
                  dataKey="label"
                  interval={0}
                  tick={{ fontSize: 11, fill: "#64748b" }}
                  tickMargin={8}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fontSize: 11, fill: "#64748b" }}
                  width={36}
                />
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: 11, paddingTop: 6 }} />
                <Line
                  type="monotone"
                  dataKey="completed"
                  name="Completed"
                  stroke="#0f766e"
                  strokeWidth={2.5}
                  dot={{ r: 4, fill: "#0f766e", strokeWidth: 2, stroke: "#ffffff" }}
                  activeDot={{ r: 6 }}
                />
                <Line
                  type="monotone"
                  dataKey="rescheduled"
                  name="Rescheduled"
                  stroke="#f59e0b"
                  strokeWidth={2.5}
                  dot={{ r: 4, fill: "#f59e0b", strokeWidth: 2, stroke: "#ffffff" }}
                  activeDot={{ r: 6 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="lg:col-span-6 bg-white p-5 rounded-2xl border border-slate-200/80 shadow-xs">
          <div className="flex items-center justify-between gap-2 mb-3">
            <div>
              <h3 className="font-semibold text-slate-900 text-base">Revenue Growth (PKR)</h3>
              <p className="text-[11px] text-slate-400">
                Past 5 months &amp; current month (Est)
              </p>
            </div>
            <span className="text-[11px] font-semibold text-teal-700 bg-teal-50 px-2.5 py-1 rounded-lg">
              6-Month Trend
            </span>
          </div>
          <div className="h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={revenueGrowthSeries}
                margin={{ top: 10, right: 16, left: 4, bottom: 4 }}
                barCategoryGap="24%"
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                <XAxis
                  dataKey="month"
                  interval={0}
                  tick={{ fontSize: 11, fill: "#64748b" }}
                  tickMargin={8}
                />
                <YAxis
                  ticks={revenueTicks}
                  domain={[0, revenueTicks[revenueTicks.length - 1] ?? 150_000]}
                  tickFormatter={(v: number) => `${Math.round(v / 1000)}k`}
                  tick={{ fontSize: 11, fill: "#64748b" }}
                  width={44}
                />
                <Tooltip formatter={(val: number) => `PKR ${val.toLocaleString()}`} />
                <Bar
                  dataKey="revenue"
                  name="Revenue (PKR)"
                  fill="#4f46e5"
                  radius={[6, 6, 0, 0]}
                  maxBarSize={40}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Bottom Row: Clinic-Wise Capsule Breakdown & Weekly Patient Flow */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-5 bg-white p-5 rounded-2xl border border-slate-200/80 shadow-xs flex flex-col justify-between overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="min-w-0">
              <h3 className="font-semibold text-slate-900 text-base">
                Clinic-Wise Revenue (PKR)
              </h3>
              <p className="text-[11px] text-slate-500">Gross income per clinic</p>
            </div>
            <span className="text-xs font-medium text-slate-500 shrink-0">{activeMonthLabel}</span>
          </div>
          <div className="h-44 flex items-end justify-between sm:justify-around gap-2 sm:gap-3 pt-3 px-1 overflow-x-auto">
            {clinicRows.map((c, idx) => {
              const heightPct = Math.max(Math.round((c.revenue / maxClinicRev) * 100), 24);
              const shortLabel = c.name.split(" ")[0] ?? c.name;
              const revK = `${Math.round(c.revenue / 1000)}k`;
              const color = CAPSULE_COLORS[idx % CAPSULE_COLORS.length] ?? "bg-teal-600";
              return (
                <div
                  key={c.id}
                  className="flex flex-col items-center gap-2 flex-1 min-w-[44px] max-w-[64px]"
                >
                  <div className="w-full h-36 flex items-end justify-center">
                    <div
                      className={`w-full max-w-[42px] sm:max-w-[48px] ${color} rounded-2xl flex items-center justify-center text-white text-[11px] sm:text-xs font-bold shadow-xs transition-all duration-500`}
                      style={{ height: `${heightPct}%` }}
                    >
                      {revK}
                    </div>
                  </div>
                  <span className="text-[11px] sm:text-xs font-medium text-slate-600 truncate max-w-full text-center">
                    {shortLabel}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-7 bg-white p-5 rounded-2xl border border-slate-200/80 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h3 className="font-semibold text-slate-900 text-base">Weekly Patient Flow</h3>
              <p className="text-[11px] text-slate-400">
                Completed consultations by day ({activeMonthLabel})
              </p>
            </div>
            <select
              value={flowWeek}
              onChange={(e) => setFlowWeek(e.target.value)}
              aria-label="Select week for patient flow"
              className="text-xs font-semibold bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-slate-700 focus:outline-none focus:border-teal-500"
            >
              <option value="w1">Week 1</option>
              <option value="w2">Week 2</option>
              <option value="w3">Week 3</option>
              <option value="w4">Week 4</option>
            </select>
          </div>
          <div className="h-44 w-full">
            {dailyFlowSeries.every((d) => d.patients === 0) ? (
              <div className="h-full flex flex-col items-center justify-center text-center px-4">
                <p className="text-xs font-semibold text-slate-600">
                  No completed consultations recorded for Week {flowWeek.replace("w", "")} yet.
                </p>
                <p className="text-[11px] text-slate-400 mt-1">
                  Data appears once visits in this week are marked completed.
                </p>
              </div>
            ) : (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={dailyFlowSeries}
                margin={{ top: 10, right: 16, left: -12, bottom: 4 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                <XAxis
                  dataKey="day"
                  interval={0}
                  tick={{ fontSize: 11, fill: "#64748b" }}
                  tickMargin={8}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fontSize: 11, fill: "#64748b" }}
                  width={36}
                />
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
            )}
          </div>
        </div>
      </div>

      {/* Profitability Table */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="font-semibold text-slate-900 text-base">
              Profitability by Clinic (PKR)
            </h3>
            <p className="text-xs text-slate-500">Gross revenue vs logged operating expenses</p>
          </div>
          <button
            type="button"
            onClick={openExpenseModal}
            className="text-xs font-semibold text-teal-600 hover:text-teal-700 bg-teal-50 px-3 py-1.5 rounded-lg transition w-fit"
          >
            + Update Monthly Expenses
          </button>
        </div>

        {totals.missingClinics.length > 0 && (
          <div className="mx-5 mt-4 p-3.5 rounded-xl bg-amber-50 border border-amber-200/80 flex items-start gap-3">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div className="text-xs text-amber-900">
              <p className="font-semibold">Incomplete Expense Data Detected</p>
              <p className="mt-0.5 text-amber-800">
                Missing monthly operating expense inputs for: {totals.missingClinics.join(", ")}.
                Net profit for those clinics is withheld until expenses are entered.
              </p>
            </div>
          </div>
        )}

        <div className="overflow-x-auto mt-2">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50/70 border-b border-slate-100 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                <th className="py-3 px-5">Clinic Name</th>
                <th className="py-3 px-5">Completed Visits</th>
                <th className="py-3 px-5">Gross Revenue</th>
                <th className="py-3 px-5">Logged Expenses</th>
                <th className="py-3 px-5">Net Profit</th>
                <th className="py-3 px-5">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {clinicRows.map((row) => {
                const hasExpenses = row.expenses !== null;
                const net = hasExpenses ? row.revenue - (row.expenses ?? 0) : null;
                return (
                  <tr key={row.id} className="hover:bg-slate-50/70 transition">
                    <td className="py-3.5 px-5 font-semibold text-slate-900">{row.name}</td>
                    <td className="py-3.5 px-5 text-slate-600">{row.completedVisits} visits</td>
                    <td className="py-3.5 px-5 font-semibold text-slate-900">
                      PKR {row.revenue.toLocaleString()}
                    </td>
                    <td className="py-3.5 px-5 text-slate-600">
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
                      className={`py-3.5 px-5 font-bold ${
                        !hasExpenses
                          ? "text-slate-400"
                          : (net ?? 0) >= 0
                            ? "text-emerald-700"
                            : "text-rose-600"
                      }`}
                    >
                      {!hasExpenses
                        ? "Pending Input"
                        : `${(net ?? 0) < 0 ? "-" : ""}PKR ${Math.abs(net ?? 0).toLocaleString()}`}
                    </td>
                    <td className="py-3.5 px-5">
                      {!hasExpenses ? (
                        <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium bg-amber-50 text-amber-700 border border-amber-200">
                          Expense Input Needed
                        </span>
                      ) : (net ?? 0) > 50000 ? (
                        <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                          High Performing
                        </span>
                      ) : (net ?? 0) >= 0 ? (
                        <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium bg-blue-50 text-blue-700 border border-blue-200">
                          Profitable
                        </span>
                      ) : (
                        <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium bg-rose-50 text-rose-700 border border-rose-200">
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
      </div>

      {/* Update Monthly Clinic Expenses Modal */}
      {expenseModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4 overscroll-contain">
          <div className="bg-white rounded-2xl max-w-lg w-full shadow-xl border border-slate-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="font-bold text-slate-900 text-lg">Clinic Operating Expenses</h3>
                <p className="text-xs text-slate-500">{activeMonthLabel}</p>
              </div>
              <button
                type="button"
                onClick={() => setExpenseModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveExpenses} className="p-6 space-y-4">
              <div className="space-y-3 max-h-[60vh] overflow-y-auto overscroll-contain">
                {clinicRows.map((row) => (
                  <div
                    key={row.id}
                    className="p-3.5 rounded-xl border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900">{row.name}</p>
                      <p className="text-xs text-slate-500">
                        Gross Revenue: PKR {row.revenue.toLocaleString()}
                      </p>
                    </div>
                    <div className="w-full sm:w-40 shrink-0">
                      <label className="block text-[10px] font-semibold text-slate-400 uppercase mb-1">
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
                        className="w-full px-3 py-1.5 border border-slate-200 rounded-lg text-sm font-semibold text-slate-800 focus:outline-none focus:border-teal-500"
                      />
                    </div>
                  </div>
                ))}
              </div>
              <div className="pt-2 flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setExpenseModalOpen(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingExpenses}
                  className="px-5 py-2 bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white text-xs font-semibold rounded-xl shadow-xs transition"
                >
                  {savingExpenses ? "Saving…" : "Save Expenses"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
