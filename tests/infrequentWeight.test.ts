import { expect, it } from "vitest";
import { cashFlowSummary } from "../src/domain/cashflow";
import {
  computeDailyBreakEven,
  computeLiveEarnings,
} from "../src/domain/cnCalendar";
import { computeDailyLivingCost } from "../src/domain/cost";
import { plusDays } from "../src/domain/civil";
import {
  infrequentPeriods,
  previewPeriod,
  resumeUsage,
  weightedUsage,
} from "../src/domain/infrequentWeight";
import { item } from "./item";

const start = item.purchaseDate;
const date = (n: number) => plusDays(start, n - 1);
const open = { id: "a", startDate: start, endDate: null };
const window = {
  purchaseDate: start,
  today: date(30),
  netCents: 30000,
  targetCents: 500,
};

it("validates a unique identity, civil dates, interval direction and scale", () => {
  for (const patch of [
    { id: " " },
    { startDate: "2024-02-30" },
    { endDate: date(0) },
    { mode: "bad" },
    { scaleDays: 0 },
    { scaleDays: Infinity },
    { extra: true },
  ])
    expect(infrequentPeriods.safeParse([{ ...open, ...patch }]).success).toBe(
      false,
    );
  expect(infrequentPeriods.safeParse([open, open]).success).toBe(false);
  expect(infrequentPeriods.parse([open])[0].mode).toBe("log");
});

it("previews the whole connected union with the incoming mode and preserves adjacent history", () => {
  const b = { id: "b", startDate: date(6), endDate: date(9) };
  const c = { id: "c", startDate: date(10), endDate: null };
  const a = { ...open, endDate: date(3) };
  const draft = {
    id: "new",
    startDate: date(3),
    endDate: date(6),
    mode: "pause" as const,
  };
  const result = previewPeriod([c, b, a], draft);
  expect(result.affected.map((p) => p.id)).toEqual(["a", "b"]);
  expect(result.periods).toEqual([
    { ...draft, startDate: start, endDate: date(9) },
    { ...c, mode: "log" },
  ]);
  expect(weightedUsage(window, result.periods)).toEqual(
    weightedUsage(window, [c, b, a, draft]),
  );
  expect(
    previewPeriod([c, b, a], { ...b, endDate: date(12) }).periods[1].endDate,
  ).toBeNull();
  expect(
    previewPeriod([c, b, a], { ...b, endDate: date(7) }).periods[1].endDate,
  ).toBe(date(7));
  expect(a.endDate).toBe(date(3));
});

it.each([30, 90, 365])("integrates log over %i civil days", (n) => {
  const r = weightedUsage({ ...window, today: date(n) }, [open]);
  expect(r.effectiveDays).toBeCloseTo(30 * Math.log(1 + n / 30), 10);
  expect(r.currentWeight).toBeCloseTo(30 / (30 + n), 12);
  expect(r.dailyCents).toBeCloseTo(30000 / r.effectiveDays, 10);
});

it("clips both ends, freezes disposal, and resets the curve for separate segments", () => {
  const periods = [
    { ...open, startDate: date(-5), endDate: date(2), scaleDays: 2 },
    { ...open, id: "b", startDate: date(5), scaleDays: 2 },
    { ...open, id: "future", startDate: date(10) },
  ];
  const r = weightedUsage({ ...window, endedOn: date(6) }, periods);
  expect(r.naturalDays).toBe(6);
  expect(r.effectiveDays).toBeCloseTo(2 + 4 * Math.LN2, 12);
  expect(r.currentWeight).toBe(0.5);
  expect(r.periods.map((p) => [p.startDate, p.endDate])).toEqual([
    [start, date(2)],
    [date(5), date(6)],
  ]);
  expect(r.milestone).toBeNull();
});

it("restores full weight on the recovery date including same-day cancellation", () => {
  const pause = { ...open, mode: "pause" as const };
  expect(resumeUsage([pause], start)).toEqual([]);
  const closed = resumeUsage([pause], date(30));
  expect(closed[0].endDate).toBe(date(29));
  expect(resumeUsage(closed, date(30))).toEqual(closed);
  expect(() => resumeUsage([pause], date(0))).toThrow();
  expect(weightedUsage(window, closed)).toMatchObject({
    effectiveDays: 1,
    currentWeight: 1,
    dailyCents: 30000,
    milestone: { status: "tracking", daysRemaining: 59 },
  });
  expect(weightedUsage(window, [pause])).toMatchObject({
    effectiveDays: 0,
    currentWeight: 0,
    dailyCents: null,
    milestone: { status: "resume_required", daysAfterResume: 60 },
  });
});

it("distinguishes the exponential ceiling from reachable targets and checks the first crossing", () => {
  const decay = { ...open, mode: "decay" as const };
  const r = weightedUsage(window, [decay]);
  expect(r.currentWeight).toBe(0.5);
  expect(r.effectiveDays).toBeCloseTo(15 / Math.LN2, 12);
  expect(r.milestone).toEqual({
    status: "resume_required",
    daysAfterResume: 39,
  });
  for (const mode of ["log", "decay"] as const) {
    const opts = { ...window, netCents: 15000 };
    const periods = [{ ...open, mode }];
    const m = weightedUsage(opts, periods).milestone;
    if (m?.status !== "tracking") throw Error("reachable");
    const daily = (d: number) =>
      weightedUsage({ ...opts, today: date(30 + d) }, periods).dailyCents!;
    expect(daily(m.daysRemaining - 1)).toBeGreaterThan(500);
    expect(daily(m.daysRemaining)).toBeLessThanOrEqual(500);
  }
  expect(weightedUsage({ ...window, netCents: 15000 }, []).milestone).toEqual({
    status: "reached",
  });
  expect(
    weightedUsage(window, [{ ...decay, endDate: date(30) }]).milestone,
  ).toEqual({ status: "tracking", daysRemaining: 39 });
});

it.each(["log", "pause", "decay"] as const)(
  "isolates %s from living cost, break-even and cash flow",
  (mode) => {
    const live = computeLiveEarnings(
      { net: 800000, shifts: [[32400, 64800]] },
      {},
      Date.parse(window.today + "T12:00:00+08:00"),
    );
    const financial = (infrequentPeriods: unknown[]) => {
      const row = {
        ...item,
        purchasePrice: window.netCents,
        infrequentPeriods,
      };
      const living = computeDailyLivingCost([row], 30, window.today);
      return [
        living.durableDailyCents,
        living.totalDailyLivingCents,
        computeDailyBreakEven(live, living.totalDailyLivingCents),
        cashFlowSummary([row], [], start, window.today),
      ];
    };
    expect(financial([])[0]).toBe(1034);
    expect(financial([])[2]).toMatchObject({ at: expect.any(Number) });
    expect(financial([])[3]).toMatchObject({ livingCents: 30000 });
    const p = { ...open, mode };
    for (const periods of [
      [p],
      resumeUsage([p], date(25)),
      [{ ...p, startDate: date(4), endDate: date(12) }],
    ]) {
      const result = weightedUsage(window, periods);
      expect(result.dailyCents).not.toBe(weightedUsage(window, []).dailyCents);
      expect(result.milestone).not.toEqual(weightedUsage(window, []).milestone);
      expect(financial(periods)).toEqual(financial([]));
    }
  },
);

it("keeps both edges when a new mode covers only the middle", () => {
  const outer = { ...open, endDate: date(40) };
  const inner = {
    id: "b",
    startDate: date(3),
    endDate: date(4),
    mode: "pause" as const,
  };
  const preview = previewPeriod([outer], inner);
  expect(preview.periods).toEqual([{ ...outer, id: "b", mode: "pause" }]);
  expect(weightedUsage(window, [outer, inner]).periods[0].endDate).toBe(
    window.today,
  );
  expect(
    weightedUsage(window, [{ ...outer, endDate: date(0), startDate: date(-4) }])
      .normalDays,
  ).toBe(30);
});

it("rejects invalid windows and distinguishes overflow from an unreachable ceiling", () => {
  expect(() => weightedUsage({ ...window, endedOn: date(31) }, [])).toThrow();
  expect(() => weightedUsage({ ...window, today: date(0) }, [])).toThrow();
  expect(() => weightedUsage({ ...window, targetCents: 0 }, [])).toThrow();
  expect(
    weightedUsage({ ...window, targetCents: 1 }, [open]).milestone,
  ).toEqual({ status: "beyond_range", daysAfterResume: 29980 });
});

it("does not award an undefined zero-over-zero milestone", () => {
  expect(
    weightedUsage({ ...window, netCents: 0 }, [{ ...open, mode: "pause" }]),
  ).toMatchObject({ dailyCents: null, milestone: null });
});
