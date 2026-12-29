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
  type InfrequentPeriod,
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

it("applies only intersections across multiple rows and leaves adjacent history alone", () => {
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
  expect(result.intersections).toEqual([
    { id: "a", startDate: date(3), endDate: date(3) },
    { id: "b", startDate: date(6), endDate: date(6) },
  ]);
  expect(result.periods).toEqual([
    { ...a, endDate: date(2), mode: "log" },
    draft,
    { ...b, startDate: date(7), curveStartDate: date(6), mode: "log" },
    { ...c, mode: "log" },
  ]);
  expect(weightedUsage(window, result.periods)).toEqual(
    weightedUsage(window, [c, b, a, draft]),
  );
  expect(
    previewPeriod([c, b, a], { ...b, endDate: date(12) }).periods[2].endDate,
  ).toBeNull();
  expect(
    previewPeriod([c, b, a], { ...b, endDate: date(7) }).periods[1].endDate,
  ).toBe(date(7));
  expect(a.endDate).toBe(date(3));
});

it.each([30, 90, 365])("integrates log over %i civil days", (n) => {
  const r = weightedUsage({ ...window, today: date(n + 1) }, [open]);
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
  expect(r.naturalDays).toBe(5);
  expect(r.effectiveDays).toBeCloseTo(2 + 2 * Math.log(1.5) + 2 * Math.LN2, 12);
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
  const month = { ...window, today: date(31) };
  const decay = { ...open, mode: "decay" as const };
  const r = weightedUsage(month, [decay]);
  expect(r.currentWeight).toBe(0.5);
  expect(r.effectiveDays).toBeCloseTo(15 / Math.LN2, 12);
  expect(r.milestone).toEqual({
    status: "resume_required",
    daysAfterResume: 39,
  });
  for (const mode of ["log", "decay"] as const) {
    const opts = { ...month, netCents: 15000 };
    const periods = [{ ...open, mode }];
    const m = weightedUsage(opts, periods).milestone;
    if (m?.status !== "tracking") throw Error("reachable");
    const daily = (d: number) =>
      weightedUsage({ ...opts, today: date(31 + d) }, periods).dailyCents!;
    expect(daily(m.daysRemaining - 1)).toBeGreaterThan(500);
    expect(daily(m.daysRemaining)).toBeLessThanOrEqual(500);
  }
  expect(weightedUsage({ ...month, netCents: 15000 }, []).milestone).toEqual({
    status: "reached",
  });
  expect(
    weightedUsage(month, [{ ...decay, endDate: date(31) }]).milestone,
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
    const financial = (infrequentPeriods: InfrequentPeriod[]) => {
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
  expect(preview.periods).toMatchObject([
    { ...outer, endDate: date(2), mode: "log" },
    inner,
    {
      startDate: date(5),
      endDate: date(40),
      mode: "log",
      curveStartDate: start,
    },
  ]);
  expect(weightedUsage(window, [outer, inner]).periods[2].endDate).toBe(
    window.today,
  );
  expect(
    weightedUsage(window, [{ ...outer, endDate: date(0), startDate: date(-4) }])
      .normalDays,
  ).toBe(29);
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

it("matches legacy durable cost on purchase, next day and January 30", () => {
  const opts = {
    ...window,
    purchaseDate: "2026-01-01",
    today: "2026-01-30",
    netCents: 29000,
  };
  expect(weightedUsage(opts, [])).toMatchObject({
    naturalDays: 29,
    effectiveDays: 29,
    dailyCents: 1000,
  });
  for (const today of ["2026-01-01", "2026-01-02"]) {
    expect(weightedUsage({ ...opts, today }, [])).toMatchObject({
      naturalDays: 1,
      milestone: {
        status: "tracking",
        daysRemaining: today === opts.purchaseDate ? 58 : 57,
      },
    });
  }
});

it.each(["log", "decay"] as const)(
  "preserves every unselected %s day, including the open tail after serialization",
  (mode) => {
    const original = { ...open, mode, scaleDays: 11 };
    const draft = {
      id: "new",
      startDate: date(10),
      endDate: date(12),
      mode: "pause" as const,
    };
    const preview = previewPeriod([original], draft);
    const saved = infrequentPeriods.parse(
      JSON.parse(JSON.stringify(preview.periods)),
    );
    const at = (d: number, periods: typeof saved) =>
      weightedUsage({ ...window, today: date(d) }, periods);
    const before = [original];
    for (let i = 1; i <= 31; i++) {
      const selected = i >= 10 && i <= 12;
      expect(at(i, saved).currentWeight).toBe(
        selected ? 0 : at(i, before).currentWeight,
      );
      if (i > 1)
        expect(
          at(i, saved).effectiveDays - at(i - 1, saved).effectiveDays,
        ).toBeCloseTo(
          selected
            ? 0
            : at(i, before).effectiveDays - at(i - 1, before).effectiveDays,
          11,
        );
    }
    expect(saved[2]).toMatchObject({
      mode,
      scaleDays: 11,
      startDate: date(13),
      endDate: null,
      curveStartDate: start,
    });
    expect(at(31, resumeUsage(saved, date(31))).currentWeight).toBe(1);
    expect(at(31, saved)).toEqual(
      at(31, previewPeriod([original], draft).periods),
    );
    expect(original).toEqual({ ...open, mode, scaleDays: 11 });
  },
);

it("preserves the clock across repeated scale edits, ID collisions and a same-ID patch", () => {
  const original = { ...open, scaleDays: 7 };
  const collision = {
    id: "a@" + date(13),
    startDate: date(0),
    endDate: date(0),
  };
  const edit = {
    id: "a",
    startDate: date(10),
    endDate: date(12),
    scaleDays: 2,
  };
  const result = previewPeriod([collision, original], edit);
  expect(result.periods[3].id).toBe(collision.id + "#");
  expect(previewPeriod(result.periods, edit).periods).toEqual(result.periods);
  const second = previewPeriod(result.periods, {
    ...edit,
    id: "x",
    startDate: date(18),
    endDate: date(20),
  });
  expect(weightedUsage(window, second.periods).currentWeight).toBe(
    weightedUsage(window, [original]).currentWeight,
  );
  expect(
    weightedUsage({ ...window, today: date(12) }, second.periods).currentWeight,
  ).toBe(2 / 5);
  expect(() =>
    previewPeriod([collision], { ...edit, id: collision.id }),
  ).toThrow();
  expect(() =>
    infrequentPeriods.parse([{ ...open, curveStartDate: date(2) }]),
  ).toThrow();
});

it("counts the purchase day provisionally and includes the disposal or recovery day exactly once", () => {
  const pause = { ...open, mode: "pause" as const };
  const first = { ...window, today: start };
  expect(weightedUsage(first, [pause])).toMatchObject({
    effectiveDays: 0,
    milestone: { status: "resume_required", daysAfterResume: 60 },
  });
  expect(
    weightedUsage(first, [{ ...pause, endDate: start }]).milestone,
  ).toEqual({ status: "tracking", daysRemaining: 60 });
  expect(
    weightedUsage({ ...window, today: date(2) }, [{ ...pause, endDate: start }])
      .effectiveDays,
  ).toBe(1);
  const track = weightedUsage({ ...first, netCents: 1000 }, [open]).milestone;
  expect(track).toEqual({ status: "tracking", daysRemaining: 3 });
  expect(weightedUsage({ ...first, netCents: 1 }, [open]).milestone).toEqual({
    status: "reached",
  });
  for (const netCents of [30000, 15000, -1000]) {
    const terminal = { ...window, endedOn: date(20), netCents };
    const last = { ...pause, startDate: date(20) };
    expect(weightedUsage(terminal, [last])).toMatchObject({
      naturalDays: 19,
      effectiveDays: 18,
      currentWeight: 0,
      dailyCents: netCents / 18,
      milestone: null,
    });
    expect(
      weightedUsage(terminal, resumeUsage([pause], date(20))).effectiveDays,
    ).toBe(1);
  }
});

it("retains a small positive exponential tail when the prefix is paused", () => {
  const periods = previewPeriod([{ ...open, mode: "decay", scaleDays: 1 }], {
    id: "pause",
    mode: "pause",
    startDate: start,
    endDate: date(61),
  }).periods;
  const r = weightedUsage({ ...window, today: date(62) }, periods);
  expect(r.currentWeight).toBeCloseTo(2 ** -61, 30);
  expect(r.effectiveDays).toBeCloseTo(2 ** -61 / Math.LN2, 30);
});
