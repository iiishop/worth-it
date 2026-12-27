import type { ItemRecord } from "./model";
import { daysBetween, plusDays } from "./civil";
import type { CostSource, CostGap, StartupQuery } from "./startupCost";

export type PurchaseFact = {
  kind: "consumable" | "instant";
  item: ItemRecord;
  minor: number;
  refundIds: string[];
};
type InstantSource = CostSource & {
  purchaseDate: string;
  amountMinor: number;
  refundIds: string[];
  days30: number;
  days90: number;
};
type UsageSource = CostSource & {
  basisMinor: number;
  days: number;
  openingBasis: "purchase" | "explicit" | "pool";
  sampleIds: string[];
  refundIds: string[];
};

// Sparse dates cannot prove continuous recording. Keep the latest segment,
// including quiet days up to a week. After a break require two observations
// spanning at least a week before retiring the warning.
export const instantPolicy = {
  maxDistanceDays: 7,
  recoverySpanDays: 7,
} as const;
export type InstantGap = CostGap & {
  ownerId: string;
  lastRecorded?: string;
  previousRecord?: string;
};
export function instantUsage(
  rows: PurchaseFact[],
  to: string,
  gaps: InstantGap[],
) {
  const owners = new Map<string, PurchaseFact[]>();
  for (const row of rows) {
    const owner = row.item.ownerId;
    const list = owners.get(owner) ?? [];
    list.push(row);
    owners.set(owner, list);
  }
  const sources: InstantSource[] = [];
  for (const list of owners.values()) {
    list.sort((a, b) => a.item.purchaseDate.localeCompare(b.item.purchaseDate));
    let from = to,
      index = list.length;
    while (index > 0) {
      const date = list[index - 1].item.purchaseDate;
      if (daysBetween(date, from) > instantPolicy.maxDistanceDays) break;
      from = date;
      index--;
    }
    const latest = list.at(-1)!.item;
    const span = daysBetween(from, to) + 1;
    if (
      index === list.length ||
      from === latest.purchaseDate ||
      (index &&
        daysBetween(from, latest.purchaseDate) + 1 <
          instantPolicy.recoverySpanDays)
    )
      gaps.push({
        id: latest.id,
        ownerId: latest.ownerId,
        lastRecorded: latest.purchaseDate,
        previousRecord:
          index && index < list.length
            ? list[index - 1].item.purchaseDate
            : undefined,
        reason:
          index === list.length
            ? "stale"
            : index
              ? "recording_gap"
              : "isolated",
      });
    const days30 = Math.min(30, span),
      days90 = Math.min(90, span);
    for (const { item, minor, refundIds } of list.slice(index)) {
      const age = daysBetween(item.purchaseDate, to);
      if (age >= 90) continue;
      sources.push({
        id: item.id,
        ownerId: item.ownerId,
        reason: "weighted",
        purchaseDate: item.purchaseDate,
        amountMinor: minor,
        refundIds,
        days30,
        days90,
        interval: { from: plusDays(to, 1 - days90), to },
        rawMinor:
          (age < 30 ? (minor * 7) / (10 * days30) : 0) +
          (minor * 3) / (10 * days90),
      });
    }
  }
  return sources;
}

type Sample = { id: string; days: number; minor: number; refundIds: string[] };
export function consumableUsage(
  rows: PurchaseFact[],
  to: string,
  opened: Readonly<Record<string, string | null>>,
  gaps: CostGap[],
) {
  const groups = new Map<string, Sample[]>();
  const active: { row: PurchaseFact; key: string; from: string }[] = [];
  for (const row of rows) {
    const { item, minor, refundIds } = row;
    const from = Object.hasOwn(opened, item.id)
      ? opened[item.id]
      : item.purchaseDate;
    if (from === null || from > to) continue;
    const key = JSON.stringify([
      item.ownerId,
      item.categoryId,
      item.name.normalize("NFKC").trim(),
      item.skuSpec,
      item.quantity,
    ]);
    if (
      from < item.purchaseDate ||
      (item.status === "finished" && from > item.finishedDate)
    ) {
      gaps.push({ id: item.id, reason: "invalid_opening" });
      continue;
    }
    if (item.status === "finished" && item.finishedDate <= to) {
      const samples = groups.get(key) ?? [];
      samples.push({
        id: item.id,
        minor,
        refundIds,
        days: daysBetween(from, item.finishedDate) + 1,
      });
      groups.set(key, samples);
    } else active.push({ row, key, from });
  }
  return active.map(({ row, key, from }): UsageSource => {
    const samples = groups.get(key) ?? [];
    const days = samples.reduce((n, s) => n + s.days, 0) || 30;
    const basisMinor = samples.length
      ? samples.reduce((n, s) => n + s.minor, 0)
      : row.minor;
    if (!samples.length) gaps.push({ id: row.item.id, reason: "no_cycle" });
    return {
      id: row.item.id,
      ownerId: row.item.ownerId,
      interval: { from, to },
      reason: samples.length ? "completed_cycles" : "estimated_30d",
      basisMinor,
      days,
      openingBasis: Object.hasOwn(opened, row.item.id)
        ? "explicit"
        : "purchase",
      sampleIds: samples.map((s) => s.id),
      refundIds: samples.length
        ? samples.flatMap((s) => s.refundIds)
        : row.refundIds,
      rawMinor: basisMinor / days,
    };
  });
}

// Projection of analyzePool on a snapshot truncated to asOfDate.
// Pass the unrounded overall numerator, never primaryDaily.
export type PoolObservation = {
  id: string;
  ownerId: string;
  startDate: string;
  status: "active" | "archived";
  baseCurrency: StartupQuery["baseCurrency"];
  asOfDate: string;
  through: string;
  mode: "pending" | "checkpoint" | "closed";
  needsReview: boolean;
  overall: { primaryConsumed: number; days: number } | null;
};
export function poolUsage(
  pools: PoolObservation[],
  query: StartupQuery,
  gaps: CostGap[],
) {
  const sources: UsageSource[] = [];
  for (const p of pools) {
    if (p.status === "archived") continue;
    if (
      p.asOfDate !== query.asOfDate ||
      p.through > query.asOfDate ||
      p.baseCurrency !== query.baseCurrency ||
      p.needsReview ||
      !p.overall ||
      p.overall.days <= 0
    ) {
      gaps.push({
        id: p.id,
        reason: p.mode === "pending" ? "pending_pool" : "review_pool",
      });
      continue;
    }
    const { days, primaryConsumed: basisMinor } = p.overall;
    sources.push({
      id: "pool:" + p.id,
      ownerId: p.ownerId,
      reason: p.mode,
      interval: { from: p.startDate, to: p.through },
      basisMinor,
      days,
      openingBasis: "pool",
      sampleIds: [],
      refundIds: [],
      rawMinor: basisMinor / days,
    });
  }
  return sources;
}

// Inject DEA-924's analyzePool until the storage branch lands. No event
// aggregation here: only the analyzer decides which cycles are closed.
type PoolHeader = Pick<
  PoolObservation,
  "id" | "ownerId" | "status" | "baseCurrency" | "startDate"
>;
type PoolEvent = { date: string };
export function observePool<
  T extends PoolHeader & {
    topUps: readonly PoolEvent[];
    checkpoints: readonly PoolEvent[];
  },
>(
  pool: T,
  asOfDate: string,
  analyze: (
    input: T,
  ) => Pick<PoolObservation, "mode" | "overall" | "needsReview">,
): PoolObservation {
  const visible = (event: PoolEvent) => event.date <= asOfDate;
  const topUps = pool.topUps.filter(visible),
    checkpoints = pool.checkpoints.filter(visible);
  const { mode, overall, needsReview } = analyze({
    ...pool,
    topUps,
    checkpoints,
  });
  const dates = (mode === "checkpoint" ? checkpoints : topUps)
    .map((r) => r.date)
    .sort();
  return {
    id: pool.id,
    ownerId: pool.ownerId,
    status: pool.status,
    baseCurrency: pool.baseCurrency,
    startDate: mode === "closed" ? dates[0] : pool.startDate,
    asOfDate,
    through: dates.at(-1) ?? pool.startDate,
    mode,
    overall,
    needsReview,
  };
}
