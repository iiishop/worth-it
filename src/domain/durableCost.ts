import { saleId, type CashFlowRecord } from "./cashflow";
import { day, daysBetween } from "./civil";
import { resaleLock, tryConvert, validLock, type Locked } from "./currency";
import type { ItemRecord } from "./model";
import {
  alignMinor,
  roundMinor,
  sumMinor,
  type CostSource,
  type StartupBucket,
  type StartupQuery,
} from "./startupCost";

type GapReason =
  | "unknown_sale"
  | "invalid_lock"
  | "base_mismatch"
  | "unlinked_refund"
  | "unlinked_resale"
  | "before_purchase"
  | "over_refund"
  | "owner_mismatch"
  | "invalid_amount"
  | "invalid_date";
type Refund = { id: string; date: string; amountMinor: number };
export type DurableSource = CostSource & {
  itemId: string;
  reason: "gift" | "purchase" | "sale";
  principalMinor: number;
  accruedMinor: number;
  remainingMinor: number;
  refunds: Refund[];
};
const dailyFraction = -Math.expm1(-Math.LN2 / 365);

function contribution(
  item: ItemRecord,
  reason: DurableSource["reason"],
  from: string,
  to: string,
  principalMinor: number,
  refunds: Refund[] = [],
): DurableSource {
  const age = daysBetween(from, to);
  const remainingMinor = principalMinor * 2 ** (-(age + 1) / 365);
  return {
    id: reason + ":" + item.id,
    itemId: item.id,
    ownerId: item.ownerId,
    reason,
    interval: { from, to },
    principalMinor,
    refunds,
    rawMinor: principalMinor * dailyFraction * 2 ** (-age / 365),
    accruedMinor: principalMinor - remainingMinor,
    remainingMinor,
  };
}

function amount(
  lock: Required<Locked> | undefined,
  value: number,
  query: StartupQuery,
) {
  if (!Number.isSafeInteger(value) || value < 0) return "invalid_amount";
  if (!lock || !validLock(lock)) return "invalid_lock";
  if (lock.baseCurrency !== query.baseCurrency) return "base_mismatch";
  return tryConvert(value, lock) ?? "invalid_lock";
}

function compare(a: string, b: string) {
  return a < b ? -1 : Number(a > b);
}

// Pass a complete, schema-decoded snapshot (one version per primary key).
// Never pass the currently filtered ledger or pre-net a purchase against a sale.
export function durableCost(
  query: StartupQuery,
  items: readonly ItemRecord[],
  flows: readonly CashFlowRecord[],
): StartupBucket<"durable", DurableSource> {
  const { asOfDate: to, ownerScope } = query;
  day.parse(to);
  const includes = (id: string) =>
    ownerScope === "all" || ownerScope.ownerId === id;
  const byId = new Map(items.map((i) => [i.id, i]));
  const gaps: { id: string; reason: GapReason }[] = [];
  const refunds = new Map<string, Refund[]>();
  const sources: DurableSource[] = [];
  for (const f of new Map(flows.map((f) => [f.id, f])).values()) {
    if (
      f.date > to ||
      f.direction !== "income" ||
      (f.category !== "refund" && f.category !== "resale")
    )
      continue;
    const item = f.linkedItemId ? byId.get(f.linkedItemId) : undefined;
    if (!item) {
      if (includes(f.ownerId))
        gaps.push({
          id: f.id,
          reason:
            f.category === "refund" ? "unlinked_refund" : "unlinked_resale",
        });
      continue;
    }
    if (
      item.itemKind !== "durable" ||
      !includes(item.ownerId) ||
      f.id === saleId(item.id)
    )
      continue;
    if (f.category === "resale") {
      gaps.push({ id: f.id, reason: "unlinked_resale" });
      continue;
    }
    if (f.ownerId !== item.ownerId) {
      gaps.push({ id: f.id, reason: "owner_mismatch" });
      continue;
    }
    if (!day.safeParse(f.date).success) {
      gaps.push({ id: f.id, reason: "invalid_date" });
      continue;
    }
    if (f.date < item.purchaseDate) {
      gaps.push({ id: f.id, reason: "before_purchase" });
      continue;
    }
    const value = amount(f, f.amountCents, query);
    if (typeof value === "string") {
      gaps.push({ id: f.id, reason: value });
      continue;
    }
    const list = refunds.get(item.id) ?? [];
    list.push({ id: f.id, date: f.date, amountMinor: value });
    refunds.set(item.id, list);
  }
  for (const item of byId.values()) {
    if (item.itemKind !== "durable" || !includes(item.ownerId)) continue;
    // A missing purchase date invalidates the purchase curve only.
    const dated = day.safeParse(item.purchaseDate).success;
    if (dated && item.purchaseDate > to) continue;
    const paid = dated
      ? amount(item, item.isReceivedGift ? 0 : item.purchasePrice, query)
      : "invalid_date";
    if (typeof paid === "string") gaps.push({ id: item.id, reason: paid });
    else {
      let principal = paid;
      const applied: Refund[] = [];
      for (const r of (refunds.get(item.id) ?? []).sort(
        (a, b) => compare(a.date, b.date) || compare(a.id, b.id),
      )) {
        if (r.amountMinor > principal) {
          gaps.push({ id: r.id, reason: "over_refund" });
          continue;
        }
        principal -= r.amountMinor;
        applied.push(r);
      }
      sources.push(
        contribution(
          item,
          item.isReceivedGift ? "gift" : "purchase",
          item.purchaseDate,
          to,
          principal,
          applied,
        ),
      );
    }
    if (item.status !== "sold") continue;
    const id = saleId(item.id);
    if (
      !day.safeParse(item.soldDate).success ||
      (dated && item.soldDate < item.purchaseDate)
    ) {
      gaps.push({ id, reason: "invalid_date" });
      continue;
    }
    if (item.soldDate > to) continue;
    if (item.resalePrice === undefined) {
      gaps.push({ id, reason: "unknown_sale" });
      continue;
    }
    const proceeds = amount(resaleLock(item), item.resalePrice, query);
    if (typeof proceeds === "string") gaps.push({ id, reason: proceeds });
    else
      sources.push(
        contribution(
          item,
          "sale",
          item.soldDate,
          to,
          proceeds === 0 ? 0 : -proceeds,
        ),
      );
  }
  sources.sort((a, b) => compare(a.id, b.id));
  gaps.sort((a, b) => compare(a.id, b.id));
  let from: string | undefined;
  for (const { interval } of sources)
    if (!from || interval.from < from) from = interval.from;
  const rawMinor = sumMinor(sources);
  const displayMinor = roundMinor(rawMinor);
  return {
    kind: "durable",
    query,
    interval: from ? { from, to } : null,
    gaps,
    rawMinor,
    displayMinor,
    sources: alignMinor(sources, displayMinor),
    state: gaps.length
      ? "insufficient_history"
      : !sources.length
        ? "no_records"
        : rawMinor === 0
          ? "known_zero"
          : "ready",
  };
}
