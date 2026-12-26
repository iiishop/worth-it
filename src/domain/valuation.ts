import { add, cost } from "./cost";
import type { ItemRecord } from "./model";

function retention(current: number, original: number) {
  return original > 0 ? (current / original) * 100 : null;
}

// ItemRecord prices already use integer cents. Keep fractions until display.
export function computeItemValuation(item: ItemRecord, today: string) {
  if (item.itemKind !== "durable") return null;
  const current = item.currentPrice;
  if (current === undefined || !Number.isSafeInteger(current) || current < 0)
    return null;
  const { days } = cost(item, today);
  const depreciationCostCents = item.purchasePrice - current;
  return {
    priceDeltaCents: current - item.purchasePrice,
    retentionRate: retention(current, item.purchasePrice),
    depreciationCostCents,
    estimatedDailyCostCents: days ? depreciationCostCents / days : null,
  };
}

export function computePortfolioValuation(
  items: readonly ItemRecord[],
  today: string,
  sortBy: "retention" | "premium" = "retention",
) {
  let totalActiveCount = 0,
    totalOriginalCents = 0,
    totalCurrentMarketCents = 0;
  const valued = [];
  for (const item of items) {
    if (
      item.itemKind !== "durable" ||
      item.status !== "active" ||
      item.purchaseDate > today
    )
      continue;
    totalActiveCount++;
    const value = computeItemValuation(item, today);
    if (!value) continue;
    totalOriginalCents = add(totalOriginalCents, item.purchasePrice);
    totalCurrentMarketCents = add(totalCurrentMarketCents, item.currentPrice!);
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
    pricedActiveCount: valued.length,
    totalActiveCount,
    totalOriginalCents,
    totalCurrentMarketCents,
    totalDeltaCents: totalCurrentMarketCents - totalOriginalCents,
    overallRetentionRate: retention(
      totalCurrentMarketCents,
      totalOriginalCents,
    ),
    estimatedNetConsumptionCents: totalOriginalCents - totalCurrentMarketCents,
    mostValueRetainingTop,
  };
}
