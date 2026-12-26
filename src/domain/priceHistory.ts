import { z } from "zod";
import { localDay } from "./cost";
import type { ItemRecord } from "./model";

export const pricePointSchema = z.strictObject({
  recordedAt: z.iso.datetime({ offset: true }),
  priceCents: z.int().nonnegative(),
  source: z.enum(["purchase", "auto_fetch", "manual", "screenshot_ocr"]),
});
export type PricePoint = z.infer<typeof pricePointSchema>;
export type TrackedItem = ItemRecord & {
  priceHistory?: PricePoint[];
  lastPriceAutoCheckAt?: string;
};

function chronological(a: PricePoint, b: PricePoint) {
  return (
    Date.parse(a.recordedAt) - Date.parse(b.recordedAt) ||
    Number(b.source === "purchase") - Number(a.source === "purchase")
  );
}

export function appendPricePoint(
  history: readonly PricePoint[],
  point: PricePoint,
): PricePoint[] {
  const days = new Map<string, PricePoint>();
  for (const p of [...history, pricePointSchema.parse(point)].sort(
    chronological,
  )) {
    // The purchase is a separate series even on the first observation day.
    const key =
      p.source === "purchase" ? "purchase" : localDay(new Date(p.recordedAt));
    const prior = days.get(key);
    days.set(
      key,
      prior?.priceCents === p.priceCents
        ? { ...prior, recordedAt: p.recordedAt }
        : p,
    );
  }
  const points = [...days.values()].sort(chronological);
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
