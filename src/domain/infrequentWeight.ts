import { z } from "zod";
import { daysBetween, plusDays } from "./civil";
import { day } from "./model";

const period = z
  .strictObject({
    id: z.string().trim().min(1),
    startDate: day,
    endDate: day.nullable(),
    mode: z.enum(["log", "decay", "pause"]).default("log"),
    scaleDays: z.number().int().positive().optional(),
  })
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

// Closed dates are inclusive. Within a connected overlap the last input
// owns the union, so a draft has priority independent of its start date.
function merge(rows: InfrequentPeriod[]) {
  const sorted = rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => a.row.startDate.localeCompare(b.row.startDate));
  const groups: {
    value: InfrequentPeriod;
    priority: number;
    members: InfrequentPeriod[];
  }[] = [];
  for (const { row, index } of sorted) {
    const group = groups.at(-1);
    if (
      !group ||
      (group.value.endDate !== null && group.value.endDate < row.startDate)
    ) {
      groups.push({ value: { ...row }, priority: index, members: [row] });
      continue;
    }
    const { startDate, endDate } = group.value;
    const winner = index > group.priority ? row : group.value;
    group.value = {
      ...winner,
      startDate,
      endDate:
        endDate === null || row.endDate === null
          ? null
          : endDate > row.endDate
            ? endDate
            : row.endDate,
    };
    group.priority = Math.max(group.priority, index);
    group.members.push(row);
  }
  return groups;
}

export function previewPeriod(history: readonly Input[], draft: Input) {
  const next = period.parse(draft);
  const rows = infrequentPeriods.parse(history).filter((p) => p.id !== next.id);
  const groups = merge([...rows, next]);
  return {
    periods: groups.map((g) => g.value),
    affected: groups
      .find((g) => g.value.id === next.id)!
      .members.filter((p) => p !== next),
  };
}

export function resumeUsage(history: readonly Input[], on: string) {
  day.parse(on);
  return merge(infrequentPeriods.parse(history)).flatMap(({ value: p }) => {
    if (p.endDate !== null) return [p];
    if (on < p.startDate) throw RangeError("恢复日期早于开始日期");
    return on === p.startDate ? [] : [{ ...p, endDate: plusDays(on, -1) }];
  });
}

// Integrate the instantaneous weight over [0, n] without daily rounding.
function curve(p: InfrequentPeriod, n: number) {
  const scale = p.scaleDays ?? 30;
  switch (p.mode) {
    case "pause":
      return { days: 0, weight: 0 };
    case "decay": {
      const rate = Math.LN2 / scale;
      return {
        days: -Math.expm1(-rate * n) / rate,
        weight: Math.exp(-rate * n),
      };
    }
    case "log":
      return {
        days: scale * Math.log1p(n / scale),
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
  targetCents: z.int().positive(),
});

// Only the personal-use view consumes this projection. The caller supplies
// the locked net amount and target in the same minor currency units.
export function weightedUsage(
  input: z.input<typeof observation>,
  history: readonly Input[],
) {
  const { purchaseDate, today, endedOn, netCents, targetCents } =
    observation.parse(input);
  const end = endedOn ?? today;
  if (end < purchaseDate || end > today) throw RangeError("无效持有期");
  const clipped: InfrequentPeriod[] = [];
  for (const p of infrequentPeriods.parse(history)) {
    if (p.startDate > end || (p.endDate !== null && p.endDate < purchaseDate))
      continue;
    const startDate = p.startDate < purchaseDate ? purchaseDate : p.startDate;
    const endDate =
      p.endDate === null && !endedOn
        ? null
        : p.endDate === null || p.endDate > end
          ? end
          : p.endDate;
    clipped.push({ ...p, startDate, endDate });
  }
  const periods = merge(clipped).map((g) => g.value);
  const naturalDays = daysBetween(purchaseDate, end) + 1;
  let normalDays = naturalDays,
    weightedDays = 0,
    currentWeight = 1;
  let active;
  for (const p of periods) {
    const last = p.endDate ?? end;
    const duration = daysBetween(p.startDate, last) + 1;
    const { days, weight } = curve(p, duration);
    normalDays -= duration;
    weightedDays += days;
    if (last === end) currentWeight = weight;
    if (p.endDate === null) active = { period: p, duration };
  }
  const effectiveDays = normalDays + weightedDays;
  return {
    periods,
    naturalDays,
    normalDays,
    effectiveDays,
    currentWeight,
    dailyCents: effectiveDays ? netCents / effectiveDays : null,
    milestone:
      endedOn || netCents === 0
        ? null
        : forecast(netCents / targetCents, effectiveDays, active),
  };
}
