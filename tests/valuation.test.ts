import { expect, it } from "vitest";
import {
  computeItemValuation,
  computePortfolioValuation,
} from "../src/domain/valuation";
import { item } from "./item";
const today = "2024-03-01";
const premium = { ...item, purchasePrice: 100, currentPrice: 151 };
const gift = { ...item, id: "g", purchasePrice: 0, currentPrice: 80 };
it("keeps signed daily depreciation and undefined denominators distinct from zero", () => {
  expect(computeItemValuation(item, today)).toBeNull();
  expect(computeItemValuation(premium, today)).toMatchObject({
    priceDeltaCents: 51,
    retentionRate: 151,
    depreciationCostCents: -51,
    estimatedDailyCostCents: -25.5,
  });
  expect(computeItemValuation(gift, today)?.retentionRate).toBeNull();
  expect(
    computeItemValuation({ ...item, currentPrice: 0 }, today)?.retentionRate,
  ).toBe(0);
  expect(
    computePortfolioValuation([gift], today).overallRetentionRate,
  ).toBeNull();
});
it("counts only priced active purchases, sorting by rate or absolute premium", () => {
  const rows = [
    premium,
    gift,
    { ...item, id: "z", currentPrice: 0 },
    { ...item, id: "m" },
    { ...premium, id: "s", status: "sold" as const, soldDate: today },
    { ...premium, id: "future", purchaseDate: "2026-01-01" },
  ];
  const result = computePortfolioValuation(rows, today);
  expect(result).toMatchObject({
    totalActiveCount: 4,
    pricedActiveCount: 3,
    totalOriginalCents: 201,
    totalCurrentMarketCents: 231,
    totalDeltaCents: 30,
    estimatedNetConsumptionCents: -30,
  });
  expect(result.overallRetentionRate).toBeCloseTo((231 / 201) * 100);
  expect(result.mostValueRetainingTop.map((r) => r.id)).toEqual(["a", "z"]);
  expect(
    computePortfolioValuation(rows, today, "premium").mostValueRetainingTop[0]
      .id,
  ).toBe("g");
});
it("rounds signed depreciation only after combining unlike day counts", () => {
  const rows = [
    { ...item, purchasePrice: 1, currentPrice: 0, purchaseDate: "2024-02-27" },
    {
      ...item,
      id: "b",
      purchasePrice: 0,
      currentPrice: 5,
      purchaseDate: "2024-02-24",
    },
  ];
  expect(computePortfolioValuation(rows, today).estimatedDailyCostCents).toBe(
    -1,
  );
});
it.each([
  [6, 120],
  [4, 80],
])(
  "aggregates 200 active depreciation fractions at %i cents",
  (purchasePrice, expected) => {
    const rows = Array.from({ length: 200 }, (_, id) => ({
      ...item,
      id: String(id),
      purchaseDate: "2024-02-20",
      purchasePrice,
      currentPrice: 0,
    }));
    expect(computePortfolioValuation(rows, today).estimatedDailyCostCents).toBe(
      expected,
    );
  },
);
