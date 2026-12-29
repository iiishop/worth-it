import { it, expect } from "vitest";
import { analyzePool, type BurnPool } from "../src/domain/burnPool";
import { withFixedCosts } from "../src/data/posting";
const day = (d: number) => "2026-12-" + String(d).padStart(2, "0"),
  today = day(27);
type Event = [number, number, number?];
function make(
  credits: Event[],
  checks: Event[] = [],
  currency: BurnPool["currency"] = "CNY",
): BurnPool {
  const rate = currency === "USD" ? 7 : 1;
  const row = ([d, a, s = 0]: Event) => ({
    id: d + "-" + s,
    date: day(d),
    sequence: s,
    lockedRate: String(rate),
    primaryAmountCents: a * rate,
  });
  return {
    id: "m",
    name: "卡",
    categoryId: "other",
    ownerId: "self",
    currency,
    baseCurrency: "CNY",
    status: "active",
    startDate: day(2),
    topUps: credits.map((c) => ({ ...row(c), amount: c[1], currency })),
    checkpoints: checks.map((c) => ({ ...row(c), balance: c[1] })),
  };
}
const pair: Event[] = [
  [2, 10000],
  [22, 10000],
];
for (const [name, input, want] of [
  ["closed", make(pair), [7500, 15, "2027-01-11"]],
  ["calibrated", make(pair, [[27, 5000]]), [5000, 8, "2027-01-04"]],
  [
    "api",
    make(
      [
        [2, 10000],
        [27, 2000, 1],
      ],
      [
        [17, 7880],
        [27, 5000],
      ],
      "USD",
    ),
    [7000, 24, "2027-01-20"],
  ],
  [
    "same-day",
    make([
      [27, 10000],
      [27, 50000, 1],
    ]),
    [60000, null, null],
  ],
  ["future", make([...pair, [28, 50000]]), [7500, 15, "2027-01-11"]],
  [
    "refill after zero",
    make(
      [
        [2, 11000],
        [25, 5000],
      ],
      [[12, 1000]],
    ),
    [3000, 3, "2026-12-30"],
  ],
  ["fraction", make([[2, 2501]], [[27, 1]]), [1, 0, today]],
  [
    "two checks same date",
    make(
      [[2, 10000]],
      [
        [17, 7880],
        [27, 5500],
        [27, 5000, 1],
      ],
    ),
    [5000, 17, "2027-01-13"],
  ],
] as const)
  it(name, () => {
    const r = analyzePool(input, today);
    const total = withFixedCosts(0, [], [], today, "", "", [], [input]);
    expect(r.lessThanDay).toBe(name === "fraction");
    if (name === "same-day") {
      expect(total).toBe(0);
      expect(r.mode).toBe("pending");
      expect(r.estimatedBalance).toBeNull();
    } else expect(r.estimatedBalance).toBe(want[0]);
    if (name === "api") {
      expect(r.recent?.daily).toBe(288);
      expect(total).toBe(1400);
    }
    if (name === "calibrated")
      expect(r.overall).toMatchObject({ consumed: 15000, daily: 600 });
    if (name === "closed") expect(r.available).toBe(10000);
    expect([
      r.estimatedBalance ?? r.available,
      r.remainingDays,
      r.depletionDate,
    ]).toEqual(want);
  });

it("uses exact fractional burn across multiple refills and ignores future balances", () => {
  const input = make(
    [
      [2, 102],
      [6, 1],
      [7, 1],
    ],
    [
      [5, 100],
      [28, 0],
    ],
  );
  // 100 + 2 - 22 * (2/3) = 87 1/3 minor units, or exactly 131 days.
  expect(analyzePool(input, today)).toMatchObject({
    available: 102,
    estimatedBalance: 87,
    remainingDays: 131,
    overall: { consumed: 2 },
  });
  expect(analyzePool(input, day(1))).toMatchObject({
    available: 0,
    overall: null,
    estimatedBalance: null,
  });
});
it("distinguishes depletion from a positive fraction of one day", () => {
  expect(analyzePool(make([[2, 2501]], [[26, 1]]), today)).toMatchObject({
    estimatedBalance: 0,
    remainingDays: 0,
    lessThanDay: false,
    depletionDate: today,
  });
});
