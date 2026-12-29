import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { bundled } from "../src/domain/holidayData";
import {
  monthDay,
  plusDays,
  shanghaiDate,
  shanghaiTime,
} from "../src/domain/civil";
import { it, expect, vi } from "vitest";
import {
  resolveDay,
  periodFor,
  payDate,
  countWorkdays,
  nextPay,
  computeLiveEarnings,
  computeDailyBreakEven,
  unwrapShifts,
} from "../src/domain/cnCalendar";
import { schedule } from "../src/pages/pay/plan";
import { syncHolidays, readCalendar } from "../src/services/cnHolidaySync";
import { Library } from "../src/data/library";
it("distinguishes statutory holidays, make-up weekends and personal overrides", () => {
  for (const d of ["2025-01-26", "2026-01-04", "2027-02-14"])
    expect(resolveDay(d).work).toBe(true);
  expect(resolveDay("2026-01-02")).toMatchObject({
    work: false,
    statutory: false,
  });
  expect(
    resolveDay("2026-01-01", { overrides: { "2026-01-01": "overtime" } }),
  ).toMatchObject({ work: true, statutory: true });
  expect(resolveDay("2028-01-08", { longWeek: "2027-12-20" })).toMatchObject({
    known: false,
    work: true,
  });
  expect(resolveDay("2028-01-01", { longWeek: "2027-12-20" }).work).toBe(false);
  const period = periodFor("2026-01-04", 25);
  expect(period).toEqual({ start: "2025-12-26", end: "2026-01-26" });
  expect(countWorkdays(period)).toBe(20);
  expect(payDate("2026-01-03")).toBe("2025-12-31");
  expect(
    payDate("2026-01-03", "after", { overrides: { "2026-01-04": "leave" } }),
  ).toBe("2026-01-04");
  expect(payDate("2026-10-05")).toBe("2026-09-30");
  expect(payDate("2026-02-18", "after")).toBe("2026-02-24");
  expect(nextPay("2025-12-30", 3)).toMatchObject({
    date: "2025-12-31",
    days: 1,
    workdays: 1,
  });
  expect(nextPay("2024-02-01", 31, "none")).toMatchObject({
    date: "2024-02-29",
    known: false,
  });
});
const at = (t: string) => Date.parse("2026-01-04T" + t + "+08:00");
const shifts: [number, number][] = [
  [32400, 43200],
  [48600, 64800],
];
it("calculates earned seconds, lunch plateau, and exact crossing from absolute time", () => {
  const net = countWorkdays(periodFor("2026-01-04", 31)) * 75000;
  const live = (t: string) => computeLiveEarnings({ net, shifts }, {}, at(t));
  expect(
    ["08:59:59", "12:00:00", "13:29:59", "18:00:00"].map((t) => live(t).today),
  ).toEqual([0, 30000, 30000, 75000]);
  expect(live("13:30:01").today).toBe(30002);
  expect(live("18:00:00").period).toBe(75000);
  expect(computeDailyBreakEven(live("15:00:00"), 40000)).toMatchObject({
    at: at("14:30:00"),
    surplus: 5000,
  });
  expect(computeDailyBreakEven(live("15:00:00"), 30000).at).toBe(
    at("12:00:00"),
  );
  for (const cost of [null, 0, 80000])
    expect(computeDailyBreakEven(live("15:00:00"), cost).at).toBeNull();
  expect(() =>
    computeLiveEarnings(
      {
        net,
        shifts: [
          [1, 5],
          [4, 6],
        ],
      },
      {},
      at("12:00:00"),
    ),
  ).toThrow();
  expect(
    computeLiveEarnings({ net, shifts: [] }, {}, at("12:00:00")).missing,
  ).toBe(true);
  expect(
    computeLiveEarnings({ net, shifts: [[79200, 7200]] }, {}, at("23:00:00"))
      .today,
  ).toBeGreaterThan(0);
});
it("never fetches without consent and preserves previous cache on bad data", async () => {
  const db = new Library("sync");
  const request = vi.fn(async () => new Response("{}"));
  expect(await syncHolidays(db, 2026, false, request)).toBe("offline");
  expect(request).not.toHaveBeenCalled();
  expect(await syncHolidays(db, 2026, true, request)).toBe("failed");
  expect(await syncHolidays(db, 2026, true, request)).toBe("cached");
  expect((await readCalendar(db)).years).toEqual({});
  expect(request).toHaveBeenCalledTimes(1);
  await db.delete();
});
it("accepts the pinned upstream bytes and rejects bad or stale updates", async () => {
  const db = new Library("verified");
  const bytes = readFileSync("tests/fixtures/holiday-2026.json", "utf8");
  const request = vi.fn(async () => new Response(bytes));
  expect(await syncHolidays(db, 2026, true, request, 1)).toBe("updated");
  expect(request).toHaveBeenCalledWith(
    expect.stringMatching(/\/2026.json$/),
    expect.objectContaining({
      credentials: "omit",
      referrerPolicy: "no-referrer",
    }),
  );
  expect(await syncHolidays(db, 2026, true, request, 2)).toBe("cached");
  const week = 604800000;
  expect(await syncHolidays(db, 2026, true, request, week + 1)).toBe("updated");
  const saved = await db.holidays.get(2026);
  expect(saved?.previous).toEqual(saved?.data);
  expect((await readCalendar(db)).years[2026].work).toEqual(bundled[2026].work);
  const first = { date: "2026-01-01", isOffDay: true };
  let attempt = 1;
  for (const bad of [
    new Response(null, { status: 404 }),
    new Response("x".repeat(65537)),
    new Response(null, { headers: { "content-length": "70000" } }),
    Response.json({ year: 2026, days: [first, first] }),
    Response.json({ year: 2026, days: [{ ...first, date: "2025-01-01" }] }),
    Response.json({ year: 2026, days: [first] }),
    new Response("invalid"),
  ]) {
    expect(
      await syncHolidays(db, 2026, true, async () => bad, ++attempt * week + 1),
    ).toBe("failed");
    expect(await db.holidays.get(2026)).toEqual(saved);
  }
  await db.delete();
});
it("rejects invalid anchors, impossible schedules, bad shifts and unsafe amounts", () => {
  expect(() => monthDay("2026-01-01", 0, 32)).toThrow();
  const closed = {
    years: {
      2026: {
        work: [],
        off: Array.from({ length: 365 }, (_, i) => plusDays("2026-01-01", i)),
      },
    },
  };
  expect(() =>
    payDate("2026-12-31", "before", {
      years: { ...closed.years, 2025: { off: ["2025-12-31"], work: [] } },
    }),
  ).toThrow();
  expect(() => nextPay("2026-02-01", 1, "before", closed)).toThrow();
  for (const config of [
    { shifts, net: -1 },
    { net: 1, shifts: [[0, 0] as [number, number]] },
  ])
    expect(() => computeLiveEarnings(config, {}, at("12:00:00"))).toThrow();
  expect(() =>
    computeDailyBreakEven(
      computeLiveEarnings({ net: 1, shifts }, {}, at("12:00:00")),
      -1,
    ),
  ).toThrow();
  expect(
    resolveDay("2026-01-04", { overrides: { "2026-01-04": "leave" } }).work,
  ).toBe(false);
});
it("rolls forward after cutoff and ignores obsolete cache and a trailing response", async () => {
  expect(periodFor("2026-01-26", 25)).toEqual({
    start: "2026-01-26",
    end: "2026-02-26",
  });
  const db = new Library("race-calendar");
  const data = { off: [], work: [] };
  await db.holidays.add({ year: 2026, checked: 0, digest: "obsolete", data });
  expect((await readCalendar(db)).years).toEqual({});
  const bytes = readFileSync("tests/fixtures/holiday-2026.json", "utf8");
  const request = async () => {
    await db.holidays.put({
      year: 2026,
      checked: 900000000,
      digest: bundled[2026].digest,
      data,
    });
    return new Response(bytes);
  };
  expect(await syncHolidays(db, 2026, true, request, 700000000)).toBe("stale");
  expect((await db.holidays.get(2026))?.checked).toBe(900000000);
  await db.delete();
});
it("conserves residual fen over the entire month and crosses on the final second", () => {
  const config = { net: 1, shifts };
  const days = Array.from({ length: 31 }, (_, i) =>
    computeLiveEarnings(config, {}, at("18:00:00") + (i - 3) * 86400000),
  );
  expect(days.reduce((s, d) => s + d.today, 0)).toBe(1);
  expect(computeDailyBreakEven(days[29], 1).at).toBe(
    at("18:00:00") + 26 * 86400000,
  );
});

it("rolls the journal date and clock together at Shanghai midnight", () => {
  const midnight = Date.parse("2026-03-31T16:00:00Z");
  expect([shanghaiDate(midnight - 1), shanghaiTime(midnight - 1)]).toEqual([
    "2026-03-31",
    "23:59",
  ]);
  expect([shanghaiDate(midnight), shanghaiTime(midnight)]).toEqual([
    "2026-04-01",
    "00:00",
  ]);
});

it("keeps originating day attribution across overnight breaks and stays compatible with independent shifts", () => {
  const cases: Array<{
    pause: [string, string];
    satParts: [number, number][];
    monParts: [number, number][];
  }> = [
    {
      pause: ["23:00", "23:30"],
      satParts: [[0, 21600]],
      monParts: [
        [79200, 82800],
        [84600, 86400],
      ],
    },
    {
      pause: ["23:30", "00:00"],
      satParts: [[0, 21600]],
      monParts: [[79200, 84600]],
    },
    {
      pause: ["23:30", "00:30"],
      satParts: [[1800, 21600]],
      monParts: [[79200, 84600]],
    },
    {
      pause: ["00:00", "00:30"],
      satParts: [[1800, 21600]],
      monParts: [[79200, 86400]],
    },
    {
      pause: ["01:00", "01:30"],
      satParts: [
        [0, 3600],
        [5400, 21600],
      ],
      monParts: [[79200, 86400]],
    },
  ];
  for (const { pause, satParts, monParts } of cases) {
    const night = schedule("22:00", "06:00", pause);
    const sat = computeLiveEarnings(
      { net: 840000, shifts: night },
      {},
      Date.parse("2026-04-11T03:00:00+08:00"),
    );
    expect(sat.parts).toEqual(satParts);
    expect(sat.workParts).toEqual(satParts);
    expect(sat.today).toBeGreaterThan(0);
    const mon = computeLiveEarnings(
      { net: 840000, shifts: night },
      {},
      Date.parse("2026-04-13T03:00:00+08:00"),
    );
    expect(mon.parts).toEqual(monParts);
    expect(mon.today).toBe(0);
  }
  // Conserves residual fen over a full month with a midnight-starting break.
  const midnightBreak = schedule("22:00", "06:00", ["00:00", "00:30"]);
  const aprilSum = Array.from({ length: 30 }, (_, i) =>
    computeLiveEarnings(
      { net: 840001, shifts: midnightBreak },
      {},
      Date.parse("2026-04-01T23:59:59+08:00") + i * 86400000 + 1000 - 1,
    ),
  ).reduce((sum, d) => sum + d.dayLimit, 0);
  expect(aprilSum).toBe(840001);

  // Independent early + evening same-day shifts stay on the current workday.
  const splitSameDay: [number, number][] = [
    [0, 21600],
    [79200, 84600],
  ];
  expect(
    computeLiveEarnings(
      { net: 840000, shifts: splitSameDay },
      {},
      Date.parse("2026-04-11T03:00:00+08:00"),
    ).parts,
  ).toEqual([]);
  expect(
    computeLiveEarnings(
      { net: 840000, shifts: splitSameDay },
      {},
      Date.parse("2026-04-13T03:00:00+08:00"),
    ).parts,
  ).toEqual(splitSameDay);

  // Independent daytime + overnight shift keeps daytime on current and tail on next day.
  const dayPlusNight: [number, number][] = [
    [32400, 43200],
    [79200, 21600],
  ];
  expect(
    computeLiveEarnings(
      { net: 840000, shifts: dayPlusNight },
      {},
      Date.parse("2026-04-11T03:00:00+08:00"),
    ).parts,
  ).toEqual([[0, 21600]]);

  // Shift ending at 00:00 does not spill into the following day.
  const endsAtMidnight = schedule("16:00", "00:00", ["20:00", "20:30"]);
  expect(
    computeLiveEarnings(
      { net: 840000, shifts: endsAtMidnight },
      {},
      Date.parse("2026-04-11T03:00:00+08:00"),
    ).parts,
  ).toEqual([]);

  // Legacy unordered multi-segment profiles remain readable without losing saved hours.
  const legacyUnordered: [number, number][] = [
    [28800, 36000],
    [50400, 64800],
    [39600, 43200],
  ];
  expect(
    computeLiveEarnings(
      { net: 840000, shifts: legacyUnordered },
      {},
      Date.parse("2026-04-10T15:00:00+08:00"),
    ).parts,
  ).toEqual([
    [28800, 36000],
    [39600, 43200],
    [50400, 64800],
  ]);
  expect(
    computeLiveEarnings(
      { net: 840000, shifts: legacyUnordered },
      {},
      Date.parse("2026-04-11T03:00:00+08:00"),
    ).parts,
  ).toEqual([]);
  expect(
    unwrapShifts([
      [50000, 60000],
      [30000, 40000],
      [10000, 20000],
    ]),
  ).toEqual([
    [50000, 60000],
    [30000, 40000],
    [10000, 20000],
  ]);
  expect(
    unwrapShifts([
      [50400, 64800],
      [28800, 36000],
      [79200, 7200],
    ]),
  ).toEqual([
    [50400, 64800],
    [28800, 36000],
    [79200, 93600],
  ]);

  // Rejects post-midnight overlaps, double midnight wrap, and spans over 24h.
  for (const invalid of [
    [
      [79200, 3600],
      [1800, 5400],
    ],
    [
      [79200, 3600],
      [7200, 5400],
    ],
    [
      [79200, 3600],
      [5400, 82800],
    ],
  ] as [number, number][][])
    expect(() => unwrapShifts(invalid)).toThrow();
});
