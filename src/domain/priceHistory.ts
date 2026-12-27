import { z } from "zod";
import { localDay } from "./cost";
import type { ItemRecord } from "./model";

import { pricePointSchema } from "./model";
export { pricePointSchema };
export type PricePoint = z.infer<typeof pricePointSchema>;
export type TrackedItem = ItemRecord;

function chronological(a: PricePoint, b: PricePoint) {
  return (
    Date.parse(a.recordedAt) - Date.parse(b.recordedAt) ||
    Number(b.source === "purchase") - Number(a.source === "purchase")
  );
}

function observationDay(point: PricePoint) {
  return point.source === "purchase"
    ? "purchase"
    : localDay(new Date(point.recordedAt));
}

export function appendPricePoint(
  history: readonly PricePoint[],
  point: PricePoint,
): PricePoint[] {
  // Persisted observations were already deduplicated where they were made.
  // In a different time zone several may now share a day. Only compare the
  // incoming point with the newest matching observation, never merge old rows.
  const incoming = pricePointSchema.parse(point);
  const points = [...history].sort(chronological);
  const key = observationDay(incoming);
  let index = points.length - 1;
  while (index >= 0 && observationDay(points[index]) !== key) index--;
  if (index < 0) points.push(incoming);
  else {
    const prior = points[index];
    if (chronological(prior, incoming) <= 0)
      points[index] =
        prior.priceCents === incoming.priceCents
          ? { ...prior, recordedAt: incoming.recordedAt }
          : incoming;
  }
  points.sort(chronological);
  const prices = points.map((p) => p.priceCents);
  const min = prices.indexOf(Math.min(...prices)),
    max = prices.indexOf(Math.max(...prices));
  return points.filter(
    (p, i) =>
      p.source === "purchase" ||
      i === min ||
      i === max ||
      i >= points.length - 120,
  );
}

export function historyForItem(item: TrackedItem): PricePoint[] {
  const purchase: PricePoint = {
    source: "purchase",
    recordedAt: new Date(item.purchaseDate + "T00:00:00").toISOString(),
    priceCents: item.purchasePrice,
  };
  if (item.priceHistory?.length)
    return appendPricePoint(
      item.priceHistory.filter((p) => p.source !== "purchase"),
      purchase,
    );
  if (item.currentPrice === undefined) return [purchase];
  // Old backups have no provenance. Treat existing values as user supplied.
  const date = new Date(item.currentPriceUpdatedAt ?? item.updatedAt);
  return appendPricePoint([purchase], {
    source: "manual",
    priceCents: item.currentPrice,
    recordedAt: Number.isFinite(date.getTime())
      ? date.toISOString()
      : purchase.recordedAt,
  });
}

export function summarizePriceTrend(
  purchasePriceCents: number,
  history: readonly PricePoint[],
) {
  const latestCents =
    [...history].sort(chronological).at(-1)?.priceCents ?? purchasePriceCents;
  const prices = history.map((p) => p.priceCents);
  const deltaFromPurchaseCents = latestCents - purchasePriceCents;
  const trendDirection: "down" | "up" | "flat" =
    deltaFromPurchaseCents < 0
      ? "down"
      : deltaFromPurchaseCents > 0
        ? "up"
        : "flat";
  return {
    minCents: Math.min(purchasePriceCents, ...prices),
    maxCents: Math.max(purchasePriceCents, ...prices),
    latestCents,
    deltaFromPurchaseCents,
    trendDirection,
  };
}
