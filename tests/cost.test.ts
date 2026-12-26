import { expect, it } from "vitest";
import { cost, summary, formatMoney, localDay } from "../src/domain/cost";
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
