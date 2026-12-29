import { day } from "./model";
import { bundled, type YearData } from "./holidayData";
import { daysBetween, monthDay, plusDays, shanghaiDate } from "./civil";

export interface Calendar {
  weekdays?: number[];
  years?: Record<number, YearData>;
  longWeek?: string; // Monday of a six-day work week
  overrides?: Record<
    string,
    "leave" | "paidLeave" | "overtime" | "work" | "rest"
  >;
}
const lunarAndQingming = new Set([
  "2025-01-28",
  "2025-01-29",
  "2025-01-30",
  "2025-01-31",
  "2025-04-04",
  "2025-05-31",
  "2025-10-06",
  "2026-02-16",
  "2026-02-17",
  "2026-02-18",
  "2026-02-19",
  "2026-04-05",
  "2026-06-19",
  "2026-09-25",
  "2027-02-05",
  "2027-02-06",
  "2027-02-07",
  "2027-02-08",
  "2027-04-05",
  "2027-06-09",
  "2027-09-15",
]);
export function resolveDay(date: string, c: Calendar = {}) {
  const year = Number(day.parse(date).slice(0, 4)),
    data = c.years?.[year] ?? bundled[year];
  const weekday = new Date(date).getUTCDay();
  const saturday =
    weekday === 6 &&
    !!c.longWeek &&
    Math.floor(daysBetween(c.longWeek, date) / 7) % 2 === 0;
  const scheduled =
    data?.work.includes(date) ||
    (!data?.off.includes(date) &&
      (saturday ||
        (c.weekdays?.includes(weekday) ?? (weekday >= 1 && weekday <= 5))));
  const statutory =
    lunarAndQingming.has(date) ||
    ["01-01", "05-01", "05-02", "10-01", "10-02", "10-03"].includes(
      date.slice(5),
    );
  const override = c.overrides?.[date];
  return {
    known: !!data,
    statutory,
    scheduled,
    work: override ? override === "work" || override === "overtime" : scheduled,
    paidLeave: override === "paidLeave",
  };
}
export function periodFor(date: string, cutoff = 31) {
  const offset = date > monthDay(date, 0, cutoff) ? 1 : 0;
  return {
    start: plusDays(monthDay(date, offset - 1, cutoff), 1),
    end: plusDays(monthDay(date, offset, cutoff), 1),
  };
}
export function countWorkdays(
  { start, end }: { start: string; end: string },
  c: Calendar = {},
) {
  let count = 0;
  for (let d = start; d < end; d = plusDays(d, 1))
    if (resolveDay(d, c).work) count++;
  return count;
}
type Move = "before" | "after" | "none";
export function payDate(
  nominal: string,
  move: Move = "before",
  c: Calendar = {},
) {
  let d = day.parse(nominal);
  if (move === "none") return d;
  for (let i = 0; i < 366; i++) {
    if (resolveDay(d, c).scheduled) return d;
    d = plusDays(d, move === "before" ? -1 : 1);
  }
  throw RangeError("无发薪工作日");
}
export function nextPay(
  today: string,
  anchor: number,
  move: Move = "before",
  c: Calendar = {},
) {
  for (let offset = -1; offset < 3; offset++) {
    const nominal = monthDay(today, offset, anchor),
      date = payDate(nominal, move, c);
    if (date >= today)
      return {
        date,
        nominal,
        known: resolveDay(nominal, c).known && resolveDay(date, c).known,
        days: daysBetween(today, date),
        workdays: countWorkdays(
          { start: plusDays(today, 1), end: plusDays(date, 1) },
          c,
        ),
      };
  }
  throw RangeError("未找到发薪日");
}
export type Shift = [number, number]; // seconds from Shanghai midnight; end < start crosses midnight
interface Config {
  net: number;
  cutoff?: number;
  shifts: Shift[];
}
// Validate that shifts do not overlap on the 24-hour clock. When they form
// one circular workday starting at shifts[0][0] (all UI schedules and ordered
// multi-shifts), unwrap them onto a continuous [start0, start0 + 86400]
// timeline so post-midnight resumes stay anchored to the originating day.
// Legacy unordered multi-segment profiles fall back to per-segment intervals
// so backups, upgrades and saved hours remain intact.
export function unwrapShifts(shifts: Shift[]): Shift[] {
  const flat: Shift[] = [];
  for (const [start, end] of shifts) {
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      start >= 86400 ||
      end < 0 ||
      end > 86400 ||
      start === end
    )
      throw RangeError("无效班段");
    if (end < start) {
      flat.push([start, 86400]);
      if (end) flat.push([0, end]);
    } else flat.push([start, end]);
  }
  flat.sort((a, b) => a[0] - b[0]);
  if (flat.some(([s], i) => i && s < flat[i - 1][1]))
    throw RangeError("班段重叠");
  if (!shifts.length) return [];

  const firstStart = shifts[0][0];
  const circular: Shift[] = [];
  let dayOffset = 0;
  let prevEnd = 0;
  let ordered = true;
  for (let i = 0; i < shifts.length; i++) {
    const [start, end] = shifts[i];
    let s = start + dayOffset;
    if (i > 0 && s < prevEnd) {
      if (dayOffset) {
        ordered = false;
        break;
      }
      dayOffset = 86400;
      s = start + dayOffset;
    }
    if (end < start) {
      if (dayOffset) {
        ordered = false;
        break;
      }
      dayOffset = 86400;
    }
    const e = end + dayOffset;
    if (e > firstStart + 86400) {
      ordered = false;
      break;
    }
    circular.push([s, e]);
    prevEnd = e;
  }
  return ordered
    ? circular
    : shifts.map(([start, end]): Shift => [
        start,
        end < start ? end + 86400 : end,
      ]);
}
// Keep the originating shift's attendance when splitting at midnight.
// Both kinds accrue salary, but only worked intervals can trigger feedback.
type PaidSegment = [start: number, end: number, worked: boolean];
function segments(date: string, c: Calendar, unwrapped: Shift[]) {
  const current = resolveDay(date, c),
    previous = resolveDay(plusDays(date, -1), c);
  const result: PaidSegment[] = [];
  for (const [start, end] of unwrapped) {
    if (start < 86400 && (current.work || current.paidLeave))
      result.push([start, Math.min(end, 86400), current.work]);
    if (end > 86400 && (previous.work || previous.paidLeave))
      result.push([Math.max(start, 86400) - 86400, end - 86400, previous.work]);
  }
  result.sort((a, b) => a[0] - b[0]);
  return result;
}
function duration(parts: PaidSegment[], until = 86400) {
  return parts.reduce(
    (t, [s, e]) => t + Math.max(0, Math.min(until, e) - s),
    0,
  );
}
export function computeLiveEarnings(config: Config, c: Calendar, now: number) {
  if (!Number.isSafeInteger(config.net) || config.net < 0)
    throw RangeError("无效薪资");
  const unwrapped = unwrapShifts(config.shifts);
  const date = shanghaiDate(now),
    midnight = Date.parse(date + "T00:00:00+08:00");
  const { start, end } = periodFor(date, config.cutoff);
  let before = 0,
    total = 0,
    known = true;
  for (let d = start; d < end; d = plusDays(d, 1)) {
    const seconds = duration(segments(d, c, unwrapped));
    total += seconds;
    if (d < date) before += seconds;
    known &&= resolveDay(d, c).known;
  }
  const parts = segments(date, c, unwrapped),
    elapsed = duration(parts, Math.floor((now - midnight) / 1000));
  const earned = (seconds: number) =>
    total ? Number((BigInt(seconds) * BigInt(config.net)) / BigInt(total)) : 0;
  return {
    date,
    midnight,
    parts: parts.map(([s, e]): Shift => [s, e]),
    workParts: parts
      .filter(([, , worked]) => worked)
      .map(([s, e]): Shift => [s, e]),
    net: config.net,
    total,
    known,
    missing: !total,
    paidLeave: resolveDay(date, c).paidLeave,
    // Differences of cumulative amounts preserve residual fen across days.
    remainder: total
      ? (BigInt(before) * BigInt(config.net)) % BigInt(total)
      : 0n,
    today: earned(before + elapsed) - earned(before),
    period: earned(before + elapsed),
    dayLimit: earned(before + duration(parts)) - earned(before),
  };
}
export function computeDailyBreakEven(
  live: ReturnType<typeof computeLiveEarnings>,
  cost: number | null,
) {
  if (cost === null || live.missing)
    return { at: null, progress: null, surplus: null };
  if (!Number.isSafeInteger(cost) || cost < 0) throw RangeError("无效成本");
  let at: number | null = null;
  if (cost && cost <= live.dayLimit) {
    let remaining = Number(
      (BigInt(cost) * BigInt(live.total) -
        live.remainder +
        BigInt(live.net) -
        1n) /
        BigInt(live.net),
    );
    for (const [s, e] of live.parts) {
      if (remaining <= e - s) {
        at = live.midnight + (s + remaining) * 1000;
        break;
      }
      remaining -= e - s;
    }
  }
  return {
    at,
    progress: cost ? Math.min(100, (live.today / cost) * 100) : 100,
    surplus: Math.max(0, live.today - cost),
    shortfall: Math.max(0, cost - live.today),
  };
}
