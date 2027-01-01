import { applyRefundToBasis } from "./itemRefund";
import type { BurnPool } from "./burnPool";
import { flowAmount, type CashFlowRecord } from "./cashflow";
import { daysBetween, plusDays } from "./civil";
import { product, tryConvert } from "./currency";
import { durableCost } from "./durableCost";
import type { ItemRecord } from "./model";
import {
  chargePaidDate,
  currentDue,
  periodKey,
  type Posting,
  type RecurringChargeRecord,
} from "./recurring";
import { automaticId, pairLedger } from "./settlement";
import {
  sumMinor,
  alignMinor,
  roundMinor,
  type CostSource,
  type InactiveSource,
  type CostGap,
  type StartupKind,
  type StartupQuery,
  type Availability,
} from "./startupCost";
import {
  instantPolicy,
  instantUsage,
  consumableUsage,
  poolUsage,
  observePool,
  type PoolObservation,
  type InstantGap,
  type PurchaseFact,
} from "./startupUsage";

// One decoded version per primary key. Explicit links only: never join on
// merchant, date or amount. Mirror rows are excluded even for pending pools.
export type StartupSnapshot = {
  items: readonly ItemRecord[];
  flows: readonly CashFlowRecord[];
  charges: readonly RecurringChargeRecord[];
  postings: readonly Posting[];
  opened?: Readonly<Record<string, string | null>>;
  // Raw storage rows replay at any date. Precomputed observations remain
  // supported for callers that only have a dated projection.
  burnPools?: readonly BurnPool[];
  pools?: readonly PoolObservation[];
  mirrorItemIds?: readonly string[];
  // creditMinor is the entitlement reduction in the query base, independent
  // of the refund transaction's FX rate. serviceEnd is exclusive.
  adjustments?: readonly {
    flowId: string;
    periodKey: string;
    creditMinor: number;
    serviceEnd?: string;
  }[];
};
function unique<T extends { id: string }>(rows: readonly T[]) {
  return [...new Map(rows.map((r) => [r.id, r])).values()].sort((a, b) =>
    a.id < b.id ? -1 : Number(a.id > b.id),
  );
}
function bucket<K extends StartupKind, S extends CostSource, G extends CostGap>(
  kind: K,
  query: StartupQuery,
  sources: S[],
  gaps: G[],
  known: boolean,
) {
  const rawMinor = sumMinor(sources);
  const state: Availability = gaps.length
    ? "insufficient_history"
    : !known
      ? "no_records"
      : rawMinor === 0
        ? "known_zero"
        : "ready";
  const interval = sources.length
    ? {
        from: sources.map((s) => s.interval.from).sort()[0],
        to: query.asOfDate,
      }
    : null;
  return { kind, query, sources, gaps, rawMinor, state, interval };
}
type FixedSource = CostSource & {
  periodKey: string;
  paidMinor: number;
  reversalId?: string;
  serviceCreditMinor: number;
  refunds: { id: string; cashMinor: number; creditMinor: number }[];
};
function fixedUsage(
  query: StartupQuery,
  s: StartupSnapshot,
  flows: CashFlowRecord[],
  includes: (id: string) => boolean,
  inactive: InactiveSource[],
) {
  const to = query.asOfDate;
  const posts = s.postings.filter(
    (p) =>
      p.date <= to ||
      (p.kind === "charge" && !p.skipped && chargePaidDate(p) <= to),
  );
  const rules = new Map(s.charges.map((c) => [c.id, c]));
  const { seen, conflicts, paired } = pairLedger(posts, flows, [
    ...rules.values(),
  ]);
  const gaps: CostGap[] = [],
    sources: FixedSource[] = [];
  const credits = new Map<
    string,
    NonNullable<StartupSnapshot["adjustments"]>[number][]
  >();
  const byId = new Map(flows.map((f) => [f.id, f]));
  const claimed = new Set<string>();
  for (const a of s.adjustments ?? []) {
    const f = byId.get(a.flowId);
    if (!f || claimed.has(f.id) || f.category !== "refund" || f.linkedItemId)
      continue;
    claimed.add(f.id);
    const list = credits.get(a.periodKey) ?? [];
    list.push(a);
    credits.set(a.periodKey, list);
  }
  for (const rule of rules.values()) {
    if (!includes(rule.ownerId)) continue;
    const due = currentDue(rule, to);
    if (!due) continue;
    const id = periodKey("charge", rule.id, due);
    if (!seen.has(id)) gaps.push({ id, reason: "pending_charge" });
  }
  const reversals = new Set<string>();
  let known = false;
  for (const p of posts) {
    if (p.kind !== "charge") continue;
    const id = p.periodKey,
      f = paired.get(id);
    const owner = rules.get(p.sourceId)?.ownerId;
    if (owner && !includes(owner)) continue;
    if (conflicts.has(id)) {
      gaps.push({ id, reason: "ledger_conflict" });
      continue;
    }
    if (p.reversed) reversals.add(periodKey("reversal", id));
    known = true;
    if (p.skipped || to < p.date || to >= p.end) {
      if (p.skipped || f!.baseCurrency === query.baseCurrency)
        inactive.push({ kind: "period", id, ownerId: owner! });
      else gaps.push({ id, reason: "base_mismatch" });
      continue;
    }
    if (f!.baseCurrency !== query.baseCurrency) {
      gaps.push({ id, reason: "base_mismatch" });
      continue;
    }
    const paidMinor = flowAmount(f!);
    let net = paidMinor,
      end = p.end;
    const refunds: FixedSource["refunds"] = [];
    for (const a of credits.get(id) ?? []) {
      const row = byId.get(a.flowId)!;
      if (
        row.ownerId !== owner ||
        row.date < p.date ||
        row.baseCurrency !== query.baseCurrency ||
        !Number.isSafeInteger(a.creditMinor) ||
        a.creditMinor < 0 ||
        a.creditMinor > net ||
        (a.serviceEnd && (a.serviceEnd < p.date || a.serviceEnd > p.end))
      ) {
        gaps.push({ id: row.id, reason: "invalid_credit" });
        continue;
      }
      if (a.serviceEnd && a.serviceEnd < end) end = a.serviceEnd;
      net -= a.creditMinor;
      refunds.push({
        id: row.id,
        cashMinor: flowAmount(row),
        creditMinor: a.creditMinor,
      });
    }
    // A reversal offsets cash only. The posting's refund offsets the
    // period share in the original base. Dated credits take precedence.
    if (p.refund && !credits.has(id)) {
      net -= product(
        [],
        BigInt(p.refund) * BigInt(paidMinor),
        BigInt(p.amount),
      );
      if (!p.reversed) gaps.push({ id, reason: "undated_refund" });
    }
    if (to < end)
      sources.push({
        id: f!.id,
        periodKey: id,
        ownerId: f!.ownerId,
        reason: "paid_service",
        paidMinor,
        reversalId: p.reversed
          ? automaticId(periodKey("reversal", id))
          : undefined,
        serviceCreditMinor: paidMinor - net,
        refunds,
        interval: { from: p.date, to: plusDays(end, -1) },
        rawMinor: net / daysBetween(p.date, end),
      });
    else inactive.push({ kind: "period", id, ownerId: owner! });
  }
  for (const row of flows)
    if (
      row.direction === "living" &&
      includes(row.ownerId) &&
      !paired.has(row.periodKey) &&
      !reversals.has(row.periodKey)
    )
      gaps.push({ id: row.id, reason: "unpaired" });
  return { fixed: bucket("fixed", query, sources, gaps, known), claimed };
}

export function startupSummary(query: StartupQuery, s: StartupSnapshot) {
  const { ownerScope, asOfDate: to } = query;
  const includes = (id: string) =>
    ownerScope === "all" || id === ownerScope.ownerId;
  const mirrors = new Set(s.mirrorItemIds);
  const items = unique(s.items).filter((i) => !mirrors.has(i.id));
  const flows = unique(s.flows).filter((f) => f.date <= to);
  const inactive: InactiveSource[] = [];
  const { fixed, claimed } = fixedUsage(query, s, flows, includes, inactive);
  const durable = durableCost(
    query,
    items,
    flows.filter((f) => !claimed.has(f.id)),
  );
  const gaps: { instant: InstantGap[]; consumable: CostGap[] } = {
    instant: [],
    consumable: [],
  };
  const facts = new Map<string, PurchaseFact & { remainingCents: number }>();
  for (const item of items) {
    if (
      item.itemKind === "durable" ||
      item.purchaseDate > to ||
      !includes(item.ownerId)
    )
      continue;
    if (item.baseCurrency !== query.baseCurrency) {
      gaps[item.itemKind].push({
        id: item.id,
        ownerId: item.ownerId,
        reason: "base_mismatch",
      });
      continue;
    }
    const minor = tryConvert(item.purchasePrice, item);
    if (minor === undefined) {
      gaps[item.itemKind].push({
        id: item.id,
        ownerId: item.ownerId,
        reason: "invalid_lock",
      });
      continue;
    }
    facts.set(item.id, {
      remainingCents: item.purchasePrice,
      kind: item.itemKind,
      item,
      minor,
      refundIds: [],
    });
  }
  for (const f of flows.sort((a, b) => a.date.localeCompare(b.date))) {
    if (f.category !== "refund" || !f.linkedItemId) continue;
    const fact = facts.get(f.linkedItemId);
    if (!fact) continue;
    const amount = tryConvert(f.amountCents, f);
    if (
      f.ownerId !== fact.item.ownerId ||
      f.baseCurrency !== query.baseCurrency ||
      f.date < fact.item.purchaseDate ||
      amount === undefined ||
      !applyRefundToBasis(fact, f, amount)
    ) {
      gaps[fact.kind].push({
        id: f.id,
        ownerId: fact.item.ownerId,
        reason: "invalid_refund",
      });
      continue;
    }
    fact.refundIds.push(f.id);
  }
  const usage = [...facts.values()];
  const ordinary = usage.filter((r) => r.kind === "consumable");
  const pools = unique([...(s.pools ?? []), ...(s.burnPools ?? [])])
    .filter((p) => includes(p.ownerId) && p.startDate <= to)
    .map((p) => ("topUps" in p ? observePool(p, to) : p));
  const consumable = bucket(
    "consumable",
    query,
    [
      ...consumableUsage(
        ordinary,
        to,
        s.opened ?? {},
        gaps.consumable,
        inactive,
      ),
      ...poolUsage(pools, query, gaps.consumable, inactive),
    ],
    gaps.consumable,
    !!(ordinary.length || pools.length),
  );
  const recent = instantUsage(
    usage.filter((r) => r.kind === "instant"),
    to,
    gaps.instant,
  );
  const instant = bucket(
    "instant",
    query,
    recent,
    gaps.instant,
    !!recent.length,
  );
  const ordered = [durable, consumable, fixed, instant];
  const rawMinor = sumMinor(ordered),
    displayMinor = roundMinor(rawMinor);
  const [d, c, f, i] = alignMinor(ordered, displayMinor);
  return {
    query,
    rawMinor,
    displayMinor,
    instantPolicy,
    inactive,
    buckets: {
      durable: {
        ...durable,
        displayMinor: d.displayMinor,
        sources: alignMinor(durable.sources, d.displayMinor),
      },
      consumable: {
        ...consumable,
        displayMinor: c.displayMinor,
        sources: alignMinor(consumable.sources, c.displayMinor),
      },
      fixed: {
        ...fixed,
        displayMinor: f.displayMinor,
        sources: alignMinor(fixed.sources, f.displayMinor),
      },
      instant: {
        ...instant,
        displayMinor: i.displayMinor,
        sources: alignMinor(instant.sources, i.displayMinor),
      },
    },
  };
}

// Read the already allocated display amounts, including a separate sale leg.
// No source (e.g. a stale meal) is distinct from a known zero contribution.
export function itemContribution(
  summary: ReturnType<typeof startupSummary>,
  item: ItemRecord,
) {
  const { durable, consumable, instant } = summary.buckets;
  const sources =
    item.itemKind === "durable"
      ? durable.sources.filter((s) => s.itemId === item.id)
      : item.itemKind === "instant"
        ? instant.sources.filter((s) => s.id === item.id)
        : consumable.sources.filter(
            (s) => s.openingBasis !== "pool" && s.id === item.id,
          );
  if (!sources.length) return undefined;
  return {
    sources,
    rawMinor: sumMinor(sources),
    displayMinor: sources.reduce((n, s) => n + s.displayMinor, 0),
  };
}
