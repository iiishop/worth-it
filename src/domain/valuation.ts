import { add, cost, addDaily, roundedDaily } from "./cost";
import { convert, purchase, type Rates } from "./currency";
import type { ItemRecord } from "./model";

function retention(current: number, original: number) {
  return original > 0 ? (current / original) * 100 : null;
}

// ItemRecord prices already use integer cents. Keep fractions until display.
export function computeItemValuation(
  item: ItemRecord,
  today: string,
  rates: Rates = {},
) {
  if (item.itemKind !== "durable" || item.isReceivedGift) return null;
  const raw = item.currentPrice;
  if (raw === undefined || !Number.isSafeInteger(raw) || raw < 0) return null;
  const current = convert(raw, {
    ...item,
    fxRateToBase: rates[item.currency] ?? item.fxRateToBase,
  });
  const { days } = cost(item, today);
  const original = purchase(item);
  const depreciationCostCents = original - current;
  return {
    priceDeltaCents: current - original,
    retentionRate: retention(current, original),
    depreciationCostCents,
    estimatedDailyCostCents: days ? depreciationCostCents / days : null,
  };
}

export function computePortfolioValuation(
  items: readonly ItemRecord[],
  today: string,
  sortBy: "retention" | "premium" = "retention",
  rates: Rates = {},
) {
  let totalActiveCount = 0,
    totalOriginalCents = 0,
    pricedActiveCount = 0,
    purchasedMarketCents = 0,
    totalCurrentMarketCents = 0;
  const depreciation = new Map<number, bigint>();
  const valued = [];
  for (const item of items) {
    if (
      item.itemKind !== "durable" ||
      item.status !== "active" ||
      item.purchaseDate > today
    )
      continue;
    totalActiveCount++;
    const raw = item.currentPrice;
    if (raw === undefined || !Number.isSafeInteger(raw) || raw < 0) continue;
    const current = convert(raw, {
      ...item,
      fxRateToBase: rates[item.currency] ?? item.fxRateToBase,
    });
    pricedActiveCount++;
    totalCurrentMarketCents = add(totalCurrentMarketCents, current);
    const value = computeItemValuation(item, today, rates);
    if (!value) continue;
    totalOriginalCents = add(totalOriginalCents, purchase(item));
    purchasedMarketCents = add(purchasedMarketCents, current);
    addDaily(
      depreciation,
      cost(item, today).days,
      BigInt(value.depreciationCostCents),
    );
    valued.push({ id: item.id, ...value });
  }
  const mostValueRetainingTop = valued
    .filter((row) => sortBy === "premium" || row.retentionRate !== null)
    .sort(
      (a, b) =>
        (sortBy === "retention" ? b.retentionRate! - a.retentionRate! : 0) ||
        b.priceDeltaCents - a.priceDeltaCents ||
        a.id.localeCompare(b.id),
    );
  return {
    pricedActiveCount,
    estimatedDailyCostCents: roundedDaily(depreciation),
    totalActiveCount,
    totalOriginalCents,
    totalCurrentMarketCents,
    totalDeltaCents: purchasedMarketCents - totalOriginalCents,
    overallRetentionRate: retention(purchasedMarketCents, totalOriginalCents),
    estimatedNetConsumptionCents: totalOriginalCents - purchasedMarketCents,
    mostValueRetainingTop,
  };
}
