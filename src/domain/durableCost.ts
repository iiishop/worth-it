import { applyRefundToBasis } from "./itemRefund";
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
const halfLife = 365;
const dailyFraction = -Math.expm1(-Math.LN2 / halfLife);

function decayed(principal: number, days: number) {
  const whole = Math.floor(days / halfLife);
  return principal * 2 ** -whole * 2 ** (-(days % halfLife) / halfLife);
}

// Every 365 days halves the principal exactly. For age = 365*q + d,
// sum P / 2^q in integer units of 2^-maxYears before applying the
// shared fractional decay for d. This also nets split purchases exactly.
function dailyTotal(sources: readonly DurableSource[]) {
  const terms = sources.map(({ interval, principalMinor }) => {
    const days = daysBetween(interval.from, interval.to);
    return {
      years: Math.floor(days / halfLife),
      phase: days % halfLife,
      principalMinor,
    };
  });
  const maxYears = terms.reduce((max, t) => Math.max(max, t.years), 0);
  const balances = new Map<number, bigint>();
  for (const { years, phase, principalMinor } of terms) {
    const units = BigInt(principalMinor) << BigInt(maxYears - years);
    balances.set(phase, (balances.get(phase) ?? 0n) + units);
  }
  return sumMinor(
    Array.from(balances, ([phase, units]) => {
      // Limit the conversion to significant bits even for dates millennia apart.
      const magnitude = units < 0n ? -units : units;
      const shift = Math.max(0, magnitude.toString(2).length - 64);
      const leading = Number(magnitude >> BigInt(shift));
      const principal =
        (units < 0n ? -leading : leading) * 2 ** (shift - maxYears);
      return { rawMinor: decayed(principal, phase) * dailyFraction };
    }),
  );
}

function contribution(
  item: ItemRecord,
  reason: DurableSource["reason"],
  from: string,
  to: string,
  principalMinor: number,
  refunds: Refund[] = [],
): DurableSource {
  const age = daysBetween(from, to);
  const remainingMinor = decayed(principalMinor, age + 1);
  return {
    id: reason + ":" + item.id,
    itemId: item.id,
    ownerId: item.ownerId,
    reason,
    interval: { from, to },
    principalMinor,
    refunds,
    rawMinor: decayed(principalMinor, age) * dailyFraction,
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
  const refunds = new Map<
    string,
    { flow: CashFlowRecord; amountMinor: number }[]
  >();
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
    list.push({ flow: f, amountMinor: value });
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
      const balance = {
        item,
        remainingCents: item.isReceivedGift ? 0 : item.purchasePrice,
        minor: paid,
      };
      const applied: Refund[] = [];
      for (const { flow, amountMinor } of (refunds.get(item.id) ?? []).sort(
        (a, b) =>
          compare(a.flow.date, b.flow.date) || compare(a.flow.id, b.flow.id),
      )) {
        if (!applyRefundToBasis(balance, flow, amountMinor)) {
          gaps.push({ id: flow.id, reason: "over_refund" });
          continue;
        }
        applied.push({ id: flow.id, date: flow.date, amountMinor });
      }
      sources.push(
        contribution(
          item,
          item.isReceivedGift ? "gift" : "purchase",
          item.purchaseDate,
          to,
          balance.minor,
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
  const rawMinor = dailyTotal(sources);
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
