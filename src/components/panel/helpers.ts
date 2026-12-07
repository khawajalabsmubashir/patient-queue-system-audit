export const ALL_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

export function formatTime12Hour(value: string): string {
  if (!value) return "";
  const [hourRaw, minuteRaw] = value.split(":").map(Number);
  if (Number.isNaN(hourRaw) || Number.isNaN(minuteRaw)) return value;
  const period = hourRaw >= 12 ? "PM" : "AM";
  const hour12 = hourRaw % 12 === 0 ? 12 : hourRaw % 12;
  return `${hour12}:${String(minuteRaw).padStart(2, "0")} ${period}`;
}

export function formatDisplayDate(isoDate: string): string {
  if (!isoDate) return "";
  const parts = isoDate.split("-").map(Number);
  const dateObj = new Date(parts[0] ?? 0, (parts[1] ?? 1) - 1, parts[2] ?? 1);
  return dateObj.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

export function formatLongDate(isoDate: string): string {
  if (!isoDate) return "";
  const parts = isoDate.split("-").map(Number);
  const dateObj = new Date(parts[0] ?? 0, (parts[1] ?? 1) - 1, parts[2] ?? 1);
  return dateObj.toLocaleDateString("en-US", {
    weekday: "long",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function generateTimeSlots(start: string, end: string, durationMins: number): string[] {
  const [startH, startM] = start.split(":").map(Number);
  const [endH, endM] = end.split(":").map(Number);
  if ([startH, startM, endH, endM].some((n) => Number.isNaN(n)) || !durationMins) return [];
  let current = (startH ?? 0) * 60 + (startM ?? 0);
  const endMins = (endH ?? 0) * 60 + (endM ?? 0);
  const slots: string[] = [];
  while (current + durationMins <= endMins) {
    slots.push(
      `${String(Math.floor(current / 60)).padStart(2, "0")}:${String(current % 60).padStart(2, "0")}`,
    );
    current += durationMins;
  }
  return slots;
}

export function initialsOf(name: string): string {
  const parts = name
    .replace(/^Dr\.?\s*/i, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length >= 2) return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase();
  return (parts[0]?.slice(0, 2) || "DR").toUpperCase();
}

export function greetingFor(name: string): string {
  const hour = new Date().getHours();
  const period = hour < 12 ? "Morning" : hour < 17 ? "Afternoon" : "Evening";
  const firstName = name.replace(/^Dr\.?\s*/i, "").split(" ")[0] || "Doctor";
  return `Good ${period}, Dr. ${firstName}`;
}

export function formatPkr(value: number): string {
  return `PKR ${Math.round(value).toLocaleString()}`;
}

export function shortMonthLabel(monthKey: string): string {
  const [y, m] = monthKey.split("-").map(Number);
  if (!y || !m) return monthKey;
  return new Date(y, m - 1, 1).toLocaleDateString("en-US", { month: "short" });
}

export function monthLabelFromKey(monthKey: string): string {
  const [y, m] = monthKey.split("-").map(Number);
  if (!y || !m) return monthKey;
  return new Date(y, m - 1, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

export function relativeMonthKeys(count: number, end = new Date()): string[] {
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(end.getFullYear(), end.getMonth() - i, 1);
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

const DISEASE_KEYWORD_SYNONYMS: Record<string, string[]> = {
  fever: ["febrile", "pyrexia", "temperature", "chills"],
  febrile: ["fever", "pyrexia", "temperature"],
  cough: ["dry cough", "rhinitis", "respiratory", "throat", "chest"],
  cold: ["rhinitis", "nasal", "sneezing", "respiratory", "congestion"],
  allergy: ["allergic", "rhinitis", "loratadine", "fluticasone", "sneezing"],
  hypertension: ["blood pressure", "bp", "amlodipine", "high bp"],
  diabetes: ["glucose", "sugar", "hba1c", "insulin", "metformin"],
  thyroid: ["tsh", "t4", "hypothyroid", "hyperthyroid"],
  pain: ["ache", "sore", "discomfort", "paracetamol"],
};

export function getExpandedSearchTerms(query: string): string[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];
  const terms = new Set<string>([normalized]);
  normalized
    .split(/\s+/)
    .filter(Boolean)
    .forEach((token) => {
      terms.add(token);
      Object.entries(DISEASE_KEYWORD_SYNONYMS).forEach(([key, related]) => {
        if (key.includes(token) || token.includes(key) || related.some((r) => r.includes(token))) {
          terms.add(key);
          related.forEach((r) => terms.add(r));
        }
      });
    });
  return Array.from(terms);
}

export function matchesTerms(haystackParts: (string | undefined)[], terms: string[]): boolean {
  if (!terms.length) return true;
  const haystack = haystackParts.filter(Boolean).join(" ").toLowerCase();
  return terms.some((term) => haystack.includes(term));
}
