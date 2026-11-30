import { useEffect, useState } from "react";
import { useClinicContext } from "@/providers/clinic-provider";
import { SelectField } from "@/components/form-controls";
import { Btn, Field, PageHeader } from "@/components/qc";
import { useClinicalData, ClinicalLoading } from "@/components/clinical";
import { friendlyError } from "@/services/errors";
import { money } from "@/types/operations";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

type Metrics = {
  patients: number;
  appointments: number;
  waiting: number;
  completed: number;
  cancelled: number;
  revenue: number;
  outstanding: number;
  documents: number;
  followups: number;
  averageWait: number;
};
type Report = {
  from: string;
  to: string;
  totals: Metrics;
  clinics: (Metrics & { id: string; name: string })[];
  trend: { date: string; visits: number; revenue: number; averageWait: number }[];
  statuses: { status: string; count: number }[];
  appointments: unknown[];
  visits: unknown[];
  payments: unknown[];
  invoices: unknown[];
};
const today = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
const inputClass = "mt-1 block w-full rounded-lg border border-input bg-card p-2.5 text-sm";
const STATUS_COLORS: Record<string, string> = {
  scheduled: "#0f766e",
  confirmed: "#0ea5e9",
  checked_in: "#6366f1",
  completed: "#10b981",
  cancelled: "#ef4444",
  no_show: "#f59e0b",
};

const CHART_PALETTE = ["#0f766e", "#0ea5e9", "#10b981", "#f59e0b", "#6366f1", "#ef4444"];

const formatShortDay = (isoDate: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate;
  const [, month, day] = isoDate.split("-");
  return `${day}/${month}`;
};

const formatCompactMoney = (value: number) => {
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (Math.abs(value) >= 1_000) return `${(value / 1_000).toFixed(0)}k`;
  return String(value);
};

export function OperationalAnalytics({ reports = false }: { reports?: boolean }) {
  const { selected } = useClinicContext(),
    [from, setFrom] = useState(today),
    [to, setTo] = useState(today),
    [status, setStatus] = useState(""),
    [error, setError] = useState("");
  const params = new URLSearchParams({ clinicId: selected, from, to, status }),
    remote = useClinicalData<Report>(
      "/admin/" + (reports ? "reports" : "analytics") + "?" + params,
    );
  useEffect(() => {
    const refresh = () => remote.reload();
    window.addEventListener("queuecare:updated", refresh);
    return () => window.removeEventListener("queuecare:updated", refresh);
  }, [selected, from, to, status]);
  function period(value: string) {
    const d = new Date(today() + "T12:00:00");
    if (value === "week") d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    if (value === "month") d.setDate(1);
    setFrom(d.toISOString().slice(0, 10));
    setTo(today());
  }
  async function download(kind: string) {
    try {
      const r = await fetch("/api/admin/exports/" + kind + "?" + params, {
        credentials: "same-origin",
      });
      if (!r.ok) throw Error("Export unavailable. Please try again.");
      const url = URL.createObjectURL(await r.blob()),
        a = document.createElement("a");
      a.href = url;
      a.download = "queuecare-" + kind + ".csv";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError(friendlyError(e));
    }
  }
  const labels: Record<keyof Metrics, string> = {
    patients: "Patients",
    appointments: "Appointments",
    waiting: "Waiting now",
    completed: "Completed consultations",
    cancelled: "Cancelled / no-show",
    revenue: "Revenue received",
    outstanding: "Outstanding balance",
    documents: "Documents uploaded",
    followups: "Follow-ups due",
    averageWait: "Average wait (min)",
  };
  const data = remote.data;
  const totalStatuses = (data?.statuses ?? []).reduce((sum, item) => sum + item.count, 0);
  const clinicChartData = (data?.clinics ?? []).map((c) => ({
    name: c.name.length > 18 ? c.name.slice(0, 16) + "…" : c.name,
    fullName: c.name,
    Appointments: c.appointments,
    Completed: c.completed,
    Waiting: c.waiting,
  }));
  const trendChartData = (data?.trend ?? []).map((t) => ({
    ...t,
    label: formatShortDay(t.date),
  }));
  return (
    <>
      <PageHeader
        title="Analytics"
        sub="Visual clinic trends, queue throughput, appointment breakdown, and operational exports."
      />
      <div className="surface mb-6 flex flex-wrap items-end gap-3 p-4 print:hidden">
        <label className="text-sm">
          Period
          <SelectField
            aria-label="Report period"
            className={inputClass}
            defaultValue="today"
            onChange={(e) => period(e.target.value)}
          >
            <option value="today">Today</option>
            <option value="week">This week</option>
            <option value="month">This month</option>
            <option value="custom">Custom range</option>
          </SelectField>
        </label>
        <Field label="From" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <Field label="To" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        <label className="text-sm">
          Status
          <SelectField
            aria-label="Status filter"
            className={inputClass}
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">All statuses</option>
            {[
              "scheduled",
              "confirmed",
              "checked_in",
              "completed",
              "cancelled",
              "no_show",
              "unpaid",
              "partially_paid",
              "paid",
              "void",
            ].map((x) => (
              <option key={x} value={x}>
                {x.replaceAll("_", " ")}
              </option>
            ))}
          </SelectField>
        </label>
        <Btn variant="secondary" onClick={remote.reload}>
          Refresh
        </Btn>
      </div>
      {error && (
        <p role="alert" className="mb-4 text-sm text-destructive">
          {error}
        </p>
      )}
      {!data ? (
        <ClinicalLoading error={remote.error} retry={remote.reload} />
      ) : (
        <>
          <dl className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-5">
            {(Object.keys(labels) as (keyof Metrics)[]).map((k) => (
              <div className="surface p-4" key={k}>
                <dt className="text-xs text-muted-foreground">{labels[k]}</dt>
                <dd className="mt-2 break-words text-xl font-semibold tabular-nums">
                  {k === "revenue" || k === "outstanding" ? money(data.totals[k]) : data.totals[k]}
                </dd>
              </div>
            ))}
          </dl>
          <p className="mb-5 text-xs text-muted-foreground">
            Waiting is current today. Dates use clinic local time (Asia/Karachi).
          </p>

          <div className="grid gap-5 lg:grid-cols-2">
            {/* Patient visits chart */}
            <section className="surface min-w-0 p-5" aria-label="Patient visits chart">
              <div className="mb-4 flex items-baseline justify-between gap-2">
                <div>
                  <h2 className="font-semibold">Patient visits</h2>
                  <p className="text-xs text-muted-foreground">Daily consultations in selected range</p>
                </div>
                <span className="tabular-nums text-sm font-semibold text-primary">
                  {data.totals.completed} completed
                </span>
              </div>
              {trendChartData.length ? (
                <div className="h-60 w-full min-w-0">
                  <ResponsiveContainer width="100%" height={240} initialDimension={{ width: 480, height: 240 }}>
                    <AreaChart data={trendChartData} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
                      <defs>
                        <linearGradient id="visitsFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#0f766e" stopOpacity={0.28} />
                          <stop offset="95%" stopColor="#0f766e" stopOpacity={0.02} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                      <XAxis dataKey="label" tick={{ fontSize: 12 }} stroke="#64748b" />
                      <YAxis allowDecimals={false} tick={{ fontSize: 12 }} stroke="#64748b" />
                      <Tooltip
                        formatter={(value: number) => [value, "Visits"]}
                        labelFormatter={(label, payload) => payload?.[0]?.payload?.date ?? label}
                      />
                      <Area
                        type="monotone"
                        dataKey="visits"
                        stroke="#0f766e"
                        strokeWidth={2.5}
                        fill="url(#visitsFill)"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">No activity in this period.</p>
              )}
            </section>

            {/* Average queue wait chart */}
            <section className="surface min-w-0 p-5" aria-label="Average queue wait chart">
              <div className="mb-4 flex items-baseline justify-between gap-2">
                <div>
                  <h2 className="font-semibold">Average queue wait (minutes)</h2>
                  <p className="text-xs text-muted-foreground">Mean minutes from token issue to call</p>
                </div>
                <span className="tabular-nums text-sm font-semibold text-foreground">
                  {data.totals.averageWait} min avg
                </span>
              </div>
              {trendChartData.length ? (
                <div className="h-60 w-full min-w-0">
                  <ResponsiveContainer width="100%" height={240} initialDimension={{ width: 480, height: 240 }}>
                    <LineChart data={trendChartData} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                      <XAxis dataKey="label" tick={{ fontSize: 12 }} stroke="#64748b" />
                      <YAxis allowDecimals={false} tick={{ fontSize: 12 }} stroke="#64748b" />
                      <Tooltip
                        formatter={(value: number) => [`${value} min`, "Avg wait"]}
                        labelFormatter={(label, payload) => payload?.[0]?.payload?.date ?? label}
                      />
                      <Line
                        type="monotone"
                        dataKey="averageWait"
                        stroke="#0ea5e9"
                        strokeWidth={2.5}
                        dot={{ r: 3.5, fill: "#0ea5e9" }}
                        activeDot={{ r: 5 }}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">No activity in this period.</p>
              )}
            </section>

            {/* Revenue trend chart */}
            <section className="surface min-w-0 p-5" aria-label="Revenue trend chart">
              <div className="mb-4 flex items-baseline justify-between gap-2">
                <div>
                  <h2 className="font-semibold">Revenue trend</h2>
                  <p className="text-xs text-muted-foreground">Daily collected consultation revenue</p>
                </div>
                <span className="tabular-nums text-sm font-semibold text-foreground">
                  {money(data.totals.revenue)}
                </span>
              </div>
              {trendChartData.length ? (
                <div className="h-60 w-full min-w-0">
                  <ResponsiveContainer width="100%" height={240} initialDimension={{ width: 480, height: 240 }}>
                    <BarChart data={trendChartData} margin={{ top: 8, right: 12, left: -8, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                      <XAxis dataKey="label" tick={{ fontSize: 12 }} stroke="#64748b" />
                      <YAxis
                        tickFormatter={(val: number) => formatCompactMoney(val)}
                        tick={{ fontSize: 12 }}
                        stroke="#64748b"
                      />
                      <Tooltip
                        formatter={(value: number) => [money(value), "Revenue"]}
                        labelFormatter={(label, payload) => payload?.[0]?.payload?.date ?? label}
                      />
                      <Bar dataKey="revenue" fill="#10b981" radius={[6, 6, 0, 0]} maxBarSize={42} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">No activity in this period.</p>
              )}
            </section>

            {/* Appointment status breakdown chart */}
            <section className="surface min-w-0 p-5" aria-label="Appointment status chart">
              <div className="mb-4 flex items-baseline justify-between gap-2">
                <div>
                  <h2 className="font-semibold">Appointment status</h2>
                  <p className="text-xs text-muted-foreground">Distribution across booking states</p>
                </div>
                <span className="tabular-nums text-sm font-semibold text-foreground">
                  {data.totals.appointments} total
                </span>
              </div>
              {data.statuses.length ? (
                <div className="grid items-center gap-4 sm:grid-cols-[1fr_1.1fr]">
                  <div className="h-56 w-full min-w-0">
                    <ResponsiveContainer width="100%" height={224} initialDimension={{ width: 260, height: 224 }}>
                      <PieChart>
                        <Pie
                          data={data.statuses}
                          dataKey="count"
                          nameKey="status"
                          innerRadius={52}
                          outerRadius={82}
                          paddingAngle={2}
                        >
                          {data.statuses.map((entry, index) => (
                            <Cell
                              key={entry.status}
                              fill={
                                STATUS_COLORS[entry.status] ??
                                CHART_PALETTE[index % CHART_PALETTE.length]!
                              }
                            />
                          ))}
                        </Pie>
                        <Tooltip
                          formatter={(value: number, name: string) => [
                            value,
                            String(name).replaceAll("_", " "),
                          ]}
                        />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                  <ul className="space-y-2.5 text-sm">
                    {data.statuses.map((s, index) => {
                      const pct = totalStatuses
                        ? Math.round((s.count / totalStatuses) * 100)
                        : 0;
                      const color =
                        STATUS_COLORS[s.status] ?? CHART_PALETTE[index % CHART_PALETTE.length]!;
                      return (
                        <li key={s.status} className="flex items-center justify-between gap-3">
                          <span className="flex min-w-0 items-center gap-2">
                            <span
                              className="size-2.5 shrink-0 rounded-full"
                              style={{ backgroundColor: color }}
                              aria-hidden="true"
                            />
                            <span className="truncate capitalize">
                              {s.status.replaceAll("_", " ")}
                            </span>
                          </span>
                          <span className="tabular-nums shrink-0 font-medium text-foreground">
                            {s.count}{" "}
                            <span className="text-xs text-muted-foreground">({pct}%)</span>
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">No appointments in this period.</p>
              )}
            </section>
          </div>

          {/* Clinic comparison bar chart + compact table */}
          <section className="surface mt-6 min-w-0 p-5" aria-label="Clinic comparison chart">
            <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 className="font-semibold">Clinic comparison</h2>
                <p className="text-xs text-muted-foreground">
                  Side-by-side appointments, completed visits, and active waiting across clinics
                </p>
              </div>
            </div>
            {clinicChartData.length ? (
              <>
                <div className="mb-6 h-64 w-full min-w-0">
                  <ResponsiveContainer width="100%" height={256} initialDimension={{ width: 640, height: 256 }}>
                    <BarChart data={clinicChartData} margin={{ top: 8, right: 16, left: -16, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                      <XAxis dataKey="name" tick={{ fontSize: 12 }} stroke="#64748b" />
                      <YAxis allowDecimals={false} tick={{ fontSize: 12 }} stroke="#64748b" />
                      <Tooltip labelFormatter={(_, payload) => payload?.[0]?.payload?.fullName ?? ""} />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                      <Bar dataKey="Appointments" fill="#0f766e" radius={[4, 4, 0, 0]} maxBarSize={32} />
                      <Bar dataKey="Completed" fill="#10b981" radius={[4, 4, 0, 0]} maxBarSize={32} />
                      <Bar dataKey="Waiting" fill="#f59e0b" radius={[4, 4, 0, 0]} maxBarSize={32} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr>
                        {["Clinic", "Appointments", "Waiting", "Completed", "Avg wait", "Revenue"].map(
                          (x) => (
                            <th className="p-2 text-xs font-semibold text-muted-foreground" key={x}>
                              {x}
                            </th>
                          ),
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {data.clinics.map((c) => (
                        <tr key={c.id} className="border-t border-border">
                          <th className="p-2 font-medium">{c.name}</th>
                          <td className="tabular-nums p-2">{c.appointments}</td>
                          <td className="tabular-nums p-2">{c.waiting}</td>
                          <td className="tabular-nums p-2">{c.completed}</td>
                          <td className="tabular-nums p-2">{c.averageWait} min</td>
                          <td className="tabular-nums p-2">{money(c.revenue)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">No clinics found.</p>
            )}
          </section>

          <section className="surface mt-6 space-y-4 p-6 print:hidden">
            <h2 className="font-semibold">Operational CSV exports</h2>
            <div className="flex flex-wrap gap-2">
              {["patients", "appointments", "visits", "billing", "payments"].map((k) => (
                <Btn key={k} variant="secondary" onClick={() => void download(k)}>
                  Export {k}
                </Btn>
              ))}
            </div>
            <p className="text-sm text-muted-foreground">
              Authorized exports exclude private clinical notes and file URLs. Exports are audited.
            </p>
            <a href="/admin/data-management" className="text-sm text-primary underline">
              Data management and email delivery
            </a>
          </section>
        </>
      )}
    </>
  );
}
export const OperationalReports = OperationalAnalytics;
