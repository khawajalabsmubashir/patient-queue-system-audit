import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Calendar, ChevronLeft, ChevronRight, Clock } from "lucide-react";
import { api } from "@/api/client";
import { Btn } from "@/components/qc";
import { formatTime12h } from "@/domain/date-format";
import { clinicToday } from "@/lib/appointment-time";
import { friendlyError } from "@/services/errors";

const DAY_HEADERS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"] as const;
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

function parseDayKey(dayKey: string): { year: number; month: number; date: number } {
  const [y, m, d] = dayKey.split("-").map(Number);
  return {
    year: y || 2026,
    month: (m || 1) - 1,
    date: d || 1,
  };
}

function toDayKey(year: number, monthZeroBased: number, day: number): string {
  const mm = String(monthZeroBased + 1).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return `${year}-${mm}-${dd}`;
}

function formatDisplayDate(dayKey: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) return "Select date";
  const [y, m, d] = dayKey.split("-");
  return `${m}/${d}/${y}`;
}

function findNextOpenDay(startKey: string, workingDays: number[]): string {
  if (!workingDays.length) return startKey;
  const start = new Date(startKey + "T12:00:00Z");
  for (let i = 0; i < 60; i++) {
    const candidate = new Date(start.getTime() + i * 86_400_000);
    if (workingDays.includes(candidate.getUTCDay())) {
      return candidate.toISOString().slice(0, 10);
    }
  }
  return startKey;
}

export function AppointmentSlotPicker({
  clinicId,
  exclude,
  defaultValue = "",
  refresh = 0,
  variant = "default",
}: {
  clinicId: string;
  exclude?: string | undefined;
  defaultValue?: string;
  refresh?: number;
  variant?: "default" | "portal";
}) {
  const todayKey = clinicToday();
  const initialDay = defaultValue.slice(0, 10) || todayKey;
  const [day, setDay] = useState(initialDay);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [viewYear, setViewYear] = useState(() => parseDayKey(initialDay).year);
  const [viewMonth, setViewMonth] = useState(() => parseDayKey(initialDay).month);

  const [workingDays, setWorkingDays] = useState<number[] | null>(null);
  const [openingTime, setOpeningTime] = useState("");
  const [closingTime, setClosingTime] = useState("");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const calendarRef = useRef<HTMLDivElement | null>(null);
  const [popoverPos, setPopoverPos] = useState<{
    mobile: boolean;
    top?: number;
    bottom?: number;
    left?: number;
  }>({ mobile: false });

  useEffect(() => {
    if (!calendarOpen) return;
    const updatePosition = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      if (vw < 640) {
        setPopoverPos({ mobile: true });
        return;
      }
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = 288;
      const left = Math.max(12, Math.min(rect.left, vw - width - 12));
      const spaceBelow = vh - rect.bottom;
      if (spaceBelow < 320 && rect.top > spaceBelow) {
        setPopoverPos({ mobile: false, bottom: vh - rect.top + 6, left });
      } else {
        setPopoverPos({ mobile: false, top: rect.bottom + 6, left });
      }
    };
    updatePosition();
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        popoverRef.current &&
        !popoverRef.current.contains(target) &&
        (!calendarRef.current || !calendarRef.current.contains(target))
      ) {
        setCalendarOpen(false);
      }
    };
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [calendarOpen]);

  useEffect(() => {
    const controller = new AbortController();
    setWorkingDays(null);
    setOpeningTime("");
    setClosingTime("");
    setError("");
    if (!clinicId || clinicId === "all") return;
    const queryDate = /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : todayKey;
    void api<{
      slots: { value: string; label: string }[];
      workingDays?: number[];
      openingTime?: string;
      closingTime?: string;
    }>(
      `/appointments/available-slots?clinicId=${encodeURIComponent(clinicId)}&date=${encodeURIComponent(queryDate)}${exclude ? "&exclude=" + encodeURIComponent(exclude) : ""}`,
      { signal: controller.signal },
    )
      .then((data) => {
        if (controller.signal.aborted) return;
        const wDays = data.workingDays ?? [];
        setWorkingDays(wDays);
        setOpeningTime(data.openingTime ?? "");
        setClosingTime(data.closingTime ?? "");
        if (wDays.length > 0 && /^\d{4}-\d{2}-\d{2}$/.test(queryDate)) {
          const wd = new Date(queryDate + "T12:00:00Z").getUTCDay();
          if (queryDate < todayKey || !wDays.includes(wd)) {
            const nextOpen = findNextOpenDay(todayKey, wDays);
            setDay(nextOpen);
            const parsed = parseDayKey(nextOpen);
            setViewYear(parsed.year);
            setViewMonth(parsed.month);
          }
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(friendlyError(e));
      });
    return () => controller.abort();
  }, [clinicId, day, exclude, refresh, attempt, todayKey]);

  const calendarCells = useMemo(() => {
    const firstDayOfMonth = new Date(Date.UTC(viewYear, viewMonth, 1)).getUTCDay();
    const daysInMonth = new Date(Date.UTC(viewYear, viewMonth + 1, 0)).getUTCDate();
    const cells: ({ key: string; dayNum: number; weekday: number; open: boolean } | null)[] = [];
    for (let i = 0; i < firstDayOfMonth; i++) cells.push(null);
    for (let d = 1; d <= daysInMonth; d++) {
      const key = toDayKey(viewYear, viewMonth, d);
      const weekday = new Date(Date.UTC(viewYear, viewMonth, d)).getUTCDay();
      const isWorking = !workingDays || workingDays.length === 0 || workingDays.includes(weekday);
      const isNotPast = key >= todayKey;
      cells.push({
        key,
        dayNum: d,
        weekday,
        open: isWorking && isNotPast,
      });
    }
    return cells;
  }, [viewYear, viewMonth, workingDays, todayKey]);

  const goPrevMonth = () => {
    if (viewMonth === 0) {
      setViewYear((y) => y - 1);
      setViewMonth(11);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const goNextMonth = () => {
    if (viewMonth === 11) {
      setViewYear((y) => y + 1);
      setViewMonth(0);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const isPortal = variant === "portal";
  const scheduledAtValue =
    day && openingTime && /^\d{4}-\d{2}-\d{2}$/.test(day) ? `${day}T${openingTime}` : "";
  const timingLabel =
    openingTime && closingTime
      ? `${formatTime12h(openingTime)} – ${formatTime12h(closingTime)}`
      : clinicId
        ? "Loading…"
        : "Select a clinic";

  return (
    <div className="space-y-2.5">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {/* Appointment Date with Open-Days-Only Calendar */}
        <div className="relative" ref={popoverRef}>
          <label className="mb-1.5 block text-sm font-medium text-foreground">
            {isPortal ? (
              <>
                Appointment Date <span className="text-destructive">*</span>
              </>
            ) : (
              "Appointment Date"
            )}
          </label>
          <button
            ref={triggerRef}
            type="button"
            disabled={!clinicId || clinicId === "all"}
            onClick={() => {
              const parsed = parseDayKey(day || todayKey);
              setViewYear(parsed.year);
              setViewMonth(parsed.month);
              setCalendarOpen((o) => !o);
            }}
            className="flex h-11 w-full items-center justify-between rounded-xl border border-input bg-card px-3.5 text-sm font-medium text-foreground shadow-2xs transition hover:border-slate-300 focus:outline-none focus:border-ring disabled:opacity-50"
          >
            <span className="tabular-nums">{formatDisplayDate(day)}</span>
            <Calendar className="size-4 text-slate-500 shrink-0" aria-hidden="true" />
          </button>

          {calendarOpen &&
            typeof document !== "undefined" &&
            createPortal(
              popoverPos.mobile ? (
                <div
                  data-appointment-calendar="true"
                  className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-[1px]"
                  onPointerDown={(e) => e.stopPropagation()}
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    if (e.target === e.currentTarget) setCalendarOpen(false);
                  }}
                >
                  <div
                    ref={calendarRef}
                    className="w-full max-w-[300px] rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl"
                  >
              <div className="mb-3 flex items-center justify-between">
                <button
                  type="button"
                  onClick={goPrevMonth}
                  aria-label="Previous month"
                  className="grid size-7 place-items-center rounded-lg text-slate-600 hover:bg-slate-100"
                >
                  <ChevronLeft className="size-4" />
                </button>
                <span className="text-sm font-bold text-slate-900">
                  {MONTH_NAMES[viewMonth]} {viewYear}
                </span>
                <button
                  type="button"
                  onClick={goNextMonth}
                  aria-label="Next month"
                  className="grid size-7 place-items-center rounded-lg text-slate-600 hover:bg-slate-100"
                >
                  <ChevronRight className="size-4" />
                </button>
              </div>

              <div className="grid grid-cols-7 gap-1 text-center mb-1.5">
                {DAY_HEADERS.map((h) => (
                  <span key={h} className="text-[11px] font-semibold text-slate-500 py-1">
                    {h}
                  </span>
                ))}
              </div>

              <div className="grid grid-cols-7 gap-1 text-center">
                {calendarCells.map((cell, idx) => {
                  if (!cell) return <span key={`empty-${idx}`} className="h-8" />;
                  const isWorkingDay =
                    !workingDays || workingDays.length === 0 || workingDays.includes(cell.weekday);
                  if (!isWorkingDay) {
                    return <span key={cell.key} className="h-8" aria-hidden="true" />;
                  }
                  const selected = cell.key === day;
                  return (
                    <button
                      key={cell.key}
                      type="button"
                      disabled={!cell.open}
                      onClick={() => {
                        setDay(cell.key);
                        setCalendarOpen(false);
                      }}
                      className={`h-8 w-full rounded-lg text-xs font-semibold transition ${
                        selected
                          ? "bg-teal-600 text-white shadow-2xs"
                          : cell.open
                            ? "text-slate-800 hover:bg-teal-50 hover:text-teal-700"
                            : "text-slate-300 cursor-not-allowed"
                      }`}
                    >
                      {cell.dayNum}
                    </button>
                  );
                })}
              </div>

              {workingDays && workingDays.length > 0 && (
                <p className="mt-2.5 border-t border-slate-100 pt-2 text-[11px] font-medium text-slate-600 text-center">
                  Open: {workingDays.map((d) => DAY_NAMES[d]).filter(Boolean).join(", ")}
                </p>
              )}
                  </div>
                </div>
              ) : (
                <div
                  ref={calendarRef}
                  data-appointment-calendar="true"
                  onPointerDown={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                  style={{
                    position: "fixed",
                    top: popoverPos.top,
                    bottom: popoverPos.bottom,
                    left: popoverPos.left,
                    zIndex: 80,
                  }}
                  className="w-72 rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xl"
                >
                  <div className="mb-3 flex items-center justify-between">
                    <button
                      type="button"
                      onClick={goPrevMonth}
                      aria-label="Previous month"
                      className="grid size-7 place-items-center rounded-lg text-slate-600 hover:bg-slate-100"
                    >
                      <ChevronLeft className="size-4" />
                    </button>
                    <span className="text-sm font-bold text-slate-900">
                      {MONTH_NAMES[viewMonth]} {viewYear}
                    </span>
                    <button
                      type="button"
                      onClick={goNextMonth}
                      aria-label="Next month"
                      className="grid size-7 place-items-center rounded-lg text-slate-600 hover:bg-slate-100"
                    >
                      <ChevronRight className="size-4" />
                    </button>
                  </div>

                  <div className="grid grid-cols-7 gap-1 text-center mb-1.5">
                    {DAY_HEADERS.map((h) => (
                      <span key={h} className="text-[11px] font-semibold text-slate-500 py-1">
                        {h}
                      </span>
                    ))}
                  </div>

                  <div className="grid grid-cols-7 gap-1 text-center">
                    {calendarCells.map((cell, idx) => {
                      if (!cell) return <span key={`empty-${idx}`} className="h-8" />;
                      const isWorkingDay =
                        !workingDays || workingDays.length === 0 || workingDays.includes(cell.weekday);
                      if (!isWorkingDay) {
                        return <span key={cell.key} className="h-8" aria-hidden="true" />;
                      }
                      const selected = cell.key === day;
                      return (
                        <button
                          key={cell.key}
                          type="button"
                          disabled={!cell.open}
                          onClick={() => {
                            setDay(cell.key);
                            setCalendarOpen(false);
                          }}
                          className={`h-8 w-full rounded-lg text-xs font-semibold transition ${
                            selected
                              ? "bg-teal-600 text-white shadow-2xs"
                              : cell.open
                                ? "text-slate-800 hover:bg-teal-50 hover:text-teal-700"
                                : "text-slate-300 cursor-not-allowed"
                          }`}
                        >
                          {cell.dayNum}
                        </button>
                      );
                    })}
                  </div>

                  {workingDays && workingDays.length > 0 && (
                    <p className="mt-2.5 border-t border-slate-100 pt-2 text-[11px] font-medium text-slate-600 text-center">
                      Open: {workingDays.map((d) => DAY_NAMES[d]).filter(Boolean).join(", ")}
                    </p>
                  )}
                </div>
              ),
              document.body,
            )}
        </div>

        {/* Clinic Timing (Info only) */}
        <div>
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-sm font-medium text-foreground">Clinic Timing</span>
            <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
              Info only
            </span>
          </div>
          <div className="flex h-11 w-full items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 text-sm font-medium text-slate-800">
            <span className="truncate">{timingLabel}</span>
            <Clock className="size-4 text-teal-600 shrink-0" aria-hidden="true" />
          </div>
        </div>
      </div>

      {error && (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
          <Btn type="button" variant="secondary" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </Btn>
        </div>
      )}

      <input type="hidden" name="scheduledAt" value={scheduledAtValue} />
      <input
        type="text"
        tabIndex={-1}
        aria-label="Selected appointment date"
        className="sr-only"
        required
        value={scheduledAtValue}
        onChange={() => {}}
      />
    </div>
  );
}
