import { expect, it } from "vitest";
import {
  computeDailyLivingCost,
  additionsToday,
  contributesToday,
  cost,
  summary,
  formatMoney,
  localDay,
} from "../src/domain/cost";
import { item } from "./item";
const today = "2024-03-01";
it("counts local calendar boundaries including leap day and DST", () => {
  expect(localDay(new Date(2024, 0, 2, 0, 1))).toBe("2024-01-02");
  expect(cost(item, today)).toEqual({ days: 2, net: 101, daily: 51 });
  expect(cost(item, item.purchaseDate).days).toBe(1);
  expect(cost({ ...item, purchaseDate: "2024-03-09" }, "2024-03-11").days).toBe(
    2,
  );
  expect(() => cost(item, "2024-02-30")).toThrow();
});
it("freezes disposal dates and rounds half away from zero", () => {
  expect(cost({ ...item, status: "sold", soldDate: today }, today).net).toBe(
    101,
  );
  expect(
    cost(
      { ...item, status: "sold", soldDate: today, resalePrice: 202 },
      "2025-01-01",
    ),
  ).toEqual({ days: 2, net: -101, daily: -51 });
  expect(
    cost({ ...item, status: "retired", retiredDate: "2024-02-29" }, today).days,
  ).toBe(1);
  expect(formatMoney(-51)).toBe("-0.51");
  expect(formatMoney(0)).toBe("0.00");
  expect(formatMoney(101)).toBe("1.01");
});
it("keeps future purchases pending and outside realized totals", () => {
  const future = { ...item, purchaseDate: "2025-01-01" };
  expect(cost(future, today)).toEqual({ days: 0, net: 101, daily: 0 });
  expect(summary([future], today)).toEqual(summary([], today));
  expect(
    summary([{ ...item, purchasePrice: 0 }], today).categories[0].basisPoints,
  ).toBe(0);
});
it("balances shares and sorts periods and both rankings", () => {
  const s = summary(
    [
      { ...item, id: "c", categoryId: "c", purchaseDate: today },
      item,
      {
        ...item,
        id: "b",
        categoryId: "b",
        status: "sold",
        soldDate: today,
        resalePrice: 101,
      },
    ],
    today,
  );
  expect(s).toMatchObject({
    investment: 303,
    resale: 101,
    net: 202,
    active: 2,
    daily: 152,
    months: [
      { month: "2024-02", amount: 202 },
      { month: "2024-03", amount: 101 },
    ],
  });
  expect(s.categories.map((c) => c.basisPoints)).toEqual([3334, 3333, 3333]);
  expect(s.cheapestDaily).toEqual(["b", "a", "c"]);
  const t = summary(
    [
      item,
      { ...item, id: "b", purchasePrice: 203, categoryId: "b" },
      { ...item, id: "c", purchasePrice: 101 },
    ],
    today,
  );
  expect(t.expensive).toEqual(["b", "a", "c"]);
  expect(t.categories.reduce((n, c) => n + c.basisPoints, 0)).toBe(10000);
  expect(() =>
    summary([item, { ...item, purchasePrice: Number.MAX_SAFE_INTEGER }], today),
  ).toThrow();
});

it("intersects owner and tag across totals, periods, shares and net cost", () => {
  const rows = [
    { ...item, tags: ["拍照", "出行"] },
    {
      ...item,
      id: "b",
      ownerId: "partner",
      tags: ["拍照"],
      purchaseDate: today,
      status: "sold" as const,
      soldDate: today,
      resalePrice: 50,
    },
    { ...item, id: "c", ownerId: "partner", tags: [] },
  ];
  const all = summary(rows, today);
  expect(all.ownerBreakdown).toEqual([
    {
      ownerId: "partner",
      count: 2,
      investment: 202,
      net: 152,
      basisPoints: 6667,
    },
    { ownerId: "self", count: 1, investment: 101, net: 101, basisPoints: 3333 },
  ]);
  expect(all.tagBreakdown[0]).toEqual({
    tag: "拍照",
    count: 2,
    investment: 202,
    net: 152,
  });
  expect(
    summary(rows, today, { ownerId: "partner", tag: "拍照" }),
  ).toMatchObject({
    investment: 101,
    months: [{ month: today.slice(0, 7), amount: 101 }],
    expensive: ["b"],
  });
});
it("breaks equal spending and frequency ties by stable identifiers", () => {
  const report = summary(
    [
      { ...item, tags: ["b", "a"] },
      { ...item, id: "b", ownerId: "other", tags: ["c"], purchasePrice: 50 },
      { ...item, id: "c", ownerId: "third" },
    ],
    today,
  );
  expect(report.tagBreakdown.map((r) => r.tag)).toEqual(["a", "b", "c"]);
  expect(report.ownerBreakdown.map((r) => r.ownerId)).toEqual([
    "self",
    "third",
    "other",
  ]);
});

it.each([
  [6, 120],
  [4, 80],
])(
  "rounds 200 items at %i cents over ten days only after summing",
  (purchasePrice, expected) => {
    const rows = Array.from({ length: 200 }, (_, id) => ({
      ...item,
      id: String(id),
      purchasePrice,
      purchaseDate: "2024-02-20",
    }));
    expect(summary(rows, today).daily).toBe(expected);
    expect(computeDailyLivingCost(rows, 30, today).durableDailyCents).toBe(
      expected,
    );
  },
);
it("excludes even a profitable sale from active daily costs", () => {
  expect(
    summary(
      [
        { ...item, purchasePrice: 1, purchaseDate: "2024-02-27" },
        {
          ...item,
          id: "b",
          status: "sold",
          purchaseDate: "2024-02-24",
          purchasePrice: 0,
          resalePrice: 5,
          soldDate: today,
        },
      ],
      today,
    ).daily,
  ).toBe(0);
});

it("counts local creations in active daily costs and rounds once", () => {
  const createdAt = new Date(2024, 2, 1).getTime();
  const added = { ...item, createdAt };
  const rows = [
    added,
    { ...added, id: "b" },
    { ...added, id: "old", createdAt: createdAt - 1 },
    { ...added, id: "future", purchaseDate: "2024-03-02" },
    { ...added, id: "sold", status: "sold", soldDate: today } as const,
    { ...added, id: "retired", status: "retired", retiredDate: today } as const,
    { ...added, id: "other", itemKind: "instant" } as const,
  ];
  expect(additionsToday(rows, today)).toEqual({ count: 2, daily: 101 });
  expect(summary(rows, today).daily).toBe(152);
  const period = {
    id: "one",
    startDate: added.purchaseDate,
    endDate: null,
    mode: "pause" as const,
  };
  const paused = { ...added, infrequentPeriods: [period] };
  expect(additionsToday([paused], today)).toEqual({ count: 0, daily: 0 });
  expect(contributesToday(paused, today)).toBe(false);
  const weighted = {
    ...added,
    infrequentPeriods: [{ ...period, mode: "log" as const }],
  };
  expect(contributesToday(weighted, today)).toBe(true);
  expect(additionsToday([weighted], today).daily).toBe(
    summary([weighted], today).daily,
  );
  expect(additionsToday([], today)).toEqual({ count: 0, daily: 0 });
  expect(additionsToday([{ ...added, purchasePrice: 0 }], today)).toEqual({
    count: 1,
    daily: 0,
  });
});
