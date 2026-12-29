import { z } from "zod";
import { day, daysBetween, plusDays } from "./civil";

const period = z
  .strictObject({
    id: z.string().trim().min(1),
    startDate: day,
    curveStartDate: day.optional(),
    endDate: day.nullable(),
    mode: z.enum(["log", "decay", "pause"]).default("log"),
    scaleDays: z.number().int().positive().optional(),
  })
  .refine(
    (p) => !p.curveStartDate || p.curveStartDate <= p.startDate,
    "衰减起点晚于时段",
  )
  .refine(
    (p) => p.endDate === null || p.endDate >= p.startDate,
    "结束日期早于开始日期",
  );

export const infrequentPeriods = z
  .array(period)
  .refine(
    (rows) => new Set(rows.map((p) => p.id)).size === rows.length,
    "重复时段标识",
  );
export type InfrequentPeriod = z.output<typeof period>;
type Input = z.input<typeof period>;

// Inclusive dates. A split changes the visible bounds, never the curve clock.
function overlaps(a: InfrequentPeriod, b: InfrequentPeriod) {
  return (
    (a.endDate === null || a.endDate >= b.startDate) &&
    (b.endDate === null || b.endDate >= a.startDate)
  );
}

function overlay(
  rows: InfrequentPeriod[],
  next: InfrequentPeriod,
  ids: Set<string>,
) {
  const periods: InfrequentPeriod[] = [];
  const affected: InfrequentPeriod[] = [];
  const intersections: {
    id: string;
    startDate: string;
    endDate: string | null;
  }[] = [];
  // Keep the draft ID for repeat previews. Derive unique stable IDs for
  // additional pieces without calling a random generator during render.
  function fragmentId(p: InfrequentPeriod, start: string) {
    let id = p.id + "@" + start;
    while (ids.has(id)) id += "#";
    ids.add(id);
    return id;
  }
  for (const p of rows) {
    if (!overlaps(p, next)) {
      periods.push(p);
      continue;
    }
    affected.push(p);
    const left = p.startDate < next.startDate;
    const right =
      next.endDate !== null && (p.endDate === null || p.endDate > next.endDate);
    intersections.push({
      id: p.id,
      startDate: left ? next.startDate : p.startDate,
      endDate: right ? next.endDate : p.endDate,
    });
    if (left)
      periods.push({
        ...p,
        id: p.id === next.id ? fragmentId(p, p.startDate) : p.id,
        endDate: plusDays(next.startDate, -1),
      });
    if (right) {
      const startDate = plusDays(next.endDate!, 1);
      periods.push({
        ...p,
        id: left || p.id === next.id ? fragmentId(p, startDate) : p.id,
        startDate,
        curveStartDate: p.curveStartDate ?? p.startDate,
      });
    }
  }
  periods.push(next);
  periods.sort((a, b) => a.startDate.localeCompare(b.startDate));
  return { periods, affected, intersections };
}

// Stored histories are normally already ordered and disjoint. For raw
// overlapping input, replay edits in their supplied order.
function normalize(rows: InfrequentPeriod[]) {
  const sorted = [...rows].sort((a, b) =>
    a.startDate.localeCompare(b.startDate),
  );
  if (!sorted.some((p, i) => i > 0 && overlaps(sorted[i - 1], p)))
    return sorted;
  const ids = new Set(rows.map((p) => p.id));
  return rows.reduce<InfrequentPeriod[]>(
    (result, p) => overlay(result, p, ids).periods,
    [],
  );
}

export function previewPeriod(history: readonly Input[], draft: Input) {
  const next = period.parse(draft);
  const rows = normalize(infrequentPeriods.parse(history));
  const ids = new Set(rows.map((p) => p.id));
  // Reusing an ID outside its original range must not delete that range.
  if (rows.some((p) => p.id === next.id && !overlaps(p, next)))
    throw RangeError("时段标识已存在");
  ids.add(next.id);
  return overlay(rows, next, ids);
}

// A closed override through today splits the original open curve. Its
// continuation starts tomorrow, but its clock is already running today.
function continuesAfter(p: InfrequentPeriod, on: string) {
  return (
    p.endDate === null &&
    p.curveStartDate !== undefined &&
    p.curveStartDate <= on &&
    daysBetween(on, p.startDate) === 1
  );
}

export function resumeUsage(history: readonly Input[], on: string) {
  day.parse(on);
  const rows = normalize(infrequentPeriods.parse(history));
  const tail = rows.at(-1);
  if (!tail || tail.endDate !== null) return rows;
  rows.pop();
  if (continuesAfter(tail, on) && rows.at(-1)?.endDate === on) {
    // Explicit recovery also ends today's override, leaving yesterday intact.
    const override = rows.pop()!;
    if (override.startDate < on)
      rows.push({ ...override, endDate: plusDays(on, -1) });
    return rows;
  }
  if (on < tail.startDate) throw RangeError("恢复日期早于开始日期");
  if (on > tail.startDate) rows.push({ ...tail, endDate: plusDays(on, -1) });
  return rows;
}

// Integrate [offset, n] directly. Subtracting cumulative areas loses small
// positive tails once the exponential approaches its asymptote.
function curve(p: InfrequentPeriod, n: number, offset = 0) {
  const scale = p.scaleDays ?? 30;
  switch (p.mode) {
    case "pause":
      return { days: 0, weight: 0 };
    case "decay": {
      const rate = Math.LN2 / scale;
      return {
        days:
          (Math.exp(-rate * offset) * -Math.expm1(-rate * (n - offset))) / rate,
        weight: Math.exp(-rate * n),
      };
    }
    case "log":
      return {
        days: scale * Math.log1p((n - offset) / (scale + offset)),
        weight: 1 / (1 + n / scale),
      };
  }
}

function forecast(
  required: number,
  effective: number,
  active?: { period: InfrequentPeriod; duration: number },
) {
  const gap = required - effective;
  if (gap <= 0) return { status: "reached" } as const;
  const daysAfterResume = Math.ceil(gap);
  if (!active)
    return { status: "tracking", daysRemaining: daysAfterResume } as const;
  const { period: p, duration } = active;
  const scale = p.scaleDays ?? 30;
  const weight = curve(p, duration).weight;
  // The remaining exponential area is an open upper bound.
  if (
    p.mode === "pause" ||
    (p.mode === "decay" && gap >= (weight * scale) / Math.LN2)
  )
    return { status: "resume_required", daysAfterResume } as const;
  const remaining =
    p.mode === "log"
      ? (duration + scale) * Math.expm1(gap / scale)
      : (-Math.log1p((-gap * Math.LN2) / (scale * weight)) * scale) / Math.LN2;
  if (remaining > Number.MAX_SAFE_INTEGER)
    return { status: "beyond_range", daysAfterResume } as const;
  return { status: "tracking", daysRemaining: Math.ceil(remaining) } as const;
}

const observation = z.strictObject({
  purchaseDate: day,
  today: day,
  endedOn: day.optional(),
  netCents: z.int(),
});

// Only the personal-use view consumes this projection. The caller supplies
// the locked net amount and target in the same minor currency units.
export function usageProjection(
  input: z.input<typeof observation>,
  history: readonly Input[],
) {
  const { purchaseDate, today, endedOn, netCents } = observation.parse(input);
  const end = endedOn ?? today;
  if (end < purchaseDate || end > today) throw RangeError("无效持有期");
  const periods = boundedPeriods(history, purchaseDate, end, !!endedOn);
  // Like cost(), count elapsed days, with a single provisional day on
  // purchase. Attribute each elapsed day to its closing date (recovery
  // takes effect immediately on that date).
  const sameDay = purchaseDate === end;
  const first = sameDay ? purchaseDate : plusDays(purchaseDate, 1);
  const naturalDays = Math.max(1, daysBetween(purchaseDate, end));
  let normalDays = naturalDays,
    weightedDays = 0,
    currentWeight = 1;
  let active: { period: InfrequentPeriod; duration: number } | undefined;
  for (const p of periods) {
    const last = p.endDate ?? end;
    if (last < first) continue;
    const origin = p.curveStartDate ?? p.startDate;
    const from = origin < first ? first : origin;
    const visible = p.startDate < first ? first : p.startDate;
    const duration = daysBetween(from, last) + 1;
    // The open clock drives tomorrow's forecast even when today's
    // contribution belongs entirely to a different, closed period.
    if (p.endDate === null) active = { period: p, duration };
    if (visible > last) continue;
    const offset = daysBetween(from, visible);
    const { days, weight } = curve(p, duration, offset);
    normalDays -= duration - offset;
    weightedDays += days;
    if (last === end) currentWeight = weight;
  }
  const effectiveDays = normalDays + weightedDays;
  // Tomorrow replaces the provisional purchase day. A closed purchase-only
  // period drops out, while an open period still has age one tomorrow.
  function milestone(targetCents: number) {
    if (endedOn || netCents === 0) return null;
    const required = netCents / targetCents;
    if (sameDay && required > effectiveDays)
      return forecast(
        required,
        0,
        active && { period: active.period, duration: 0 },
      );
    return forecast(required, effectiveDays, active);
  }
  return {
    periods,
    naturalDays,
    normalDays,
    effectiveDays,
    currentWeight,
    dailyCents: effectiveDays ? netCents / effectiveDays : null,
    milestone,
  };
}

export function boundedPeriods(
  history: readonly Input[],
  purchaseDate: string,
  end: string,
  terminal: boolean,
) {
  const clipped: InfrequentPeriod[] = [];
  const rows = infrequentPeriods.parse(history);
  const closedToday = rows.some((p) => p.endDate === end);
  for (const p of rows) {
    if (p.startDate > end) {
      if (!terminal && closedToday && continuesAfter(p, end)) clipped.push(p);
      continue;
    }
    if (p.endDate !== null && p.endDate < purchaseDate) continue;
    const startDate = p.startDate < purchaseDate ? purchaseDate : p.startDate;
    const endDate =
      p.endDate === null && !terminal
        ? null
        : p.endDate === null || p.endDate > end
          ? end
          : p.endDate;
    clipped.push({ ...p, startDate, endDate });
  }
  return normalize(clipped);
}

const target = z.int().positive();
export function weightedUsage(
  input: z.input<typeof observation> & { targetCents: number },
  history: readonly Input[],
) {
  const { targetCents, ...window } = input;
  const projection = usageProjection(window, history);
  return {
    ...projection,
    milestone: projection.milestone(target.parse(targetCents)),
  };
}
