import { currencies } from "./currency";
import { dueDate, nominalIndex } from "./chargeDates";
import type { CashFlowRecord } from "./cashflow";
import {
  chargePaidDate,
  type PayRun,
  type Posting,
  type RecurringChargeRecord,
} from "./recurring";

const prefix = "auto:";
export function periodKey(kind: string, id: string, date?: string) {
  return JSON.stringify(date ? [kind, id, date] : [kind, id]);
}
export function automaticId(key: string) {
  return prefix + key;
}
export function isAutomatic(f: CashFlowRecord) {
  return f.id.startsWith(prefix) || f.periodKey !== undefined;
}

function matchesFlow(p: Posting, f: CashFlowRecord | undefined) {
  if (p.kind === "fund" || (p.kind === "charge" && p.skipped)) return !f;
  const expectedDate = p.kind === "charge" ? chargePaidDate(p) : p.date;
  if (!f || f.date !== expectedDate || f.linkedItemId) return false;
  if (p.kind !== "charge")
    return (
      f.category === "salary" &&
      f.currency === "CNY" &&
      f.amountCents === p.amount &&
      f.ownerId === "self"
    );
  if (
    !p.fx ||
    f.direction !== "living" ||
    f.reversalOf !== undefined ||
    f.amountCents !== p.amountMinor ||
    f.currency !== p.currency ||
    f.shareBps !== p.shareBps
  )
    return false;
  const originalRate =
    f.baseCurrency === p.fx.baseCurrency
      ? f.fxRateToBase
      : f.priorRates?.[p.fx.baseCurrency];
  return originalRate === p.fx.fxRateToBase;
}

function matchesReversal(
  original: CashFlowRecord | undefined,
  mirror: CashFlowRecord | undefined,
) {
  return (
    original?.direction === "living" &&
    mirror?.direction === "living" &&
    mirror.reversalOf === original.periodKey &&
    !mirror.linkedItemId &&
    mirror.date === original.date &&
    mirror.ownerId === original.ownerId &&
    mirror.potBalanceId === original.potBalanceId &&
    mirror.amountCents === original.amountCents &&
    mirror.shareBps === original.shareBps &&
    mirror.currency === original.currency &&
    mirror.baseCurrency === original.baseCurrency &&
    mirror.fxRateToBase === original.fxRateToBase &&
    JSON.stringify(mirror.tags) === JSON.stringify(original.tags) &&
    currencies.every((c) => mirror.priorRates?.[c] === original.priorRates?.[c])
  );
}

// Price, share, and renewal state may change after payment. Only the
// original schedule determines the identity of a service interval.
function scheduled(rule: RecurringChargeRecord, date: string, end: string) {
  try {
    const i = nominalIndex(rule, date);
    return (
      i !== undefined &&
      dueDate(rule, i) === date &&
      dueDate(rule, i + 1) === end
    );
  } catch {
    // Invalid legacy dates are isolated without catching any storage errors.
    return false;
  }
}
type Sources = {
  charges: RecurringChargeRecord[];
  payRuns: PayRun[];
  postings: Posting[];
};

// Reconcile both unique keys before considering eligibility or quotes. A crossed
// row occupies two periods. Neither may be retried or silently marked paid.
export function pairLedger(
  postings: Posting[],
  cash: CashFlowRecord[],
  charges?: RecurringChargeRecord[],
) {
  const rules = charges && new Map(charges.map((r) => [r.id, r]));
  const conflicts = new Set<string>(),
    seen = new Set<string>();
  const paired = new Map<string, CashFlowRecord>();
  const manualIds = new Map<string, string>();
  for (const p of postings) {
    if (p.kind === "salary" && p.manualFlowId)
      manualIds.set(p.periodKey, p.manualFlowId);
  }
  const flows = new Map<string, CashFlowRecord>();
  for (const f of cash) {
    if (!isAutomatic(f)) continue;
    const key = f.periodKey;
    if (
      !key ||
      f.id !== (manualIds.get(key) ?? automaticId(key)) ||
      flows.has(key)
    ) {
      if (f.id.startsWith(prefix)) conflicts.add(f.id.slice(prefix.length));
      if (key) conflicts.add(key);
      continue;
    }
    flows.set(key, f);
  }
  for (const p of postings) {
    const key = p.periodKey;
    const expected = periodKey(
      p.kind,
      p.sourceId,
      p.kind === "charge" ? p.date : undefined,
    );
    const flow = flows.get(key);
    if (expected !== key || seen.has(key) || !matchesFlow(p, flow)) {
      conflicts.add(key);
      conflicts.add(expected);
    }
    if (p.kind === "charge") {
      const reverseKey = periodKey("reversal", key);
      const mirror = flows.get(reverseKey);
      if (
        conflicts.has(reverseKey) ||
        (p.reversed ? !matchesReversal(flow, mirror) : !!mirror)
      )
        conflicts.add(key);
      flows.delete(reverseKey);
    }
    if (rules && p.kind === "charge") {
      const rule = rules.get(p.sourceId);
      if (
        !rule ||
        !scheduled(rule, p.date, p.end) ||
        (flow && flow.ownerId !== rule.ownerId)
      )
        conflicts.add(key);
    }
    if (flow) paired.set(key, flow);
    seen.add(key);
    flows.delete(key);
  }
  for (const key of flows.keys()) conflicts.add(key);
  return { seen, conflicts, paired };
}

export function reconcile(
  { charges, payRuns, postings }: Sources,
  cash: CashFlowRecord[],
) {
  const { seen, conflicts } = pairLedger(postings, cash, charges);
  const runs = new Map(payRuns.map((r) => [r.id, r]));
  for (const p of postings) {
    const key = p.periodKey;

    if (p.kind !== "charge") {
      const run = runs.get(p.sourceId);
      if (
        !run?.confirmed ||
        p.date !== run.date ||
        !p.amount ||
        p.amount !== (p.kind === "salary" ? run.net : run.fund)
      )
        conflicts.add(key);
    }
  }
  return { seen, conflicts };
}
