import { z } from "zod";
import type { engineSchema } from "../domain/recurring";
import { cashFlowSchema, sale, type CashFlowRecord } from "../domain/cashflow";
import { fxSchema, type Currency } from "../domain/currency";
import { holdingSchema, snapshotSchema } from "../domain/holdings";
import type { ItemRecord, OwnerRecord } from "../domain/model";

export const financeFields = {
  cashFlows: z.array(cashFlowSchema),
  holdings: z.array(holdingSchema),
  netWorthSnapshots: z.array(snapshotSchema),
  fxCache: z.array(fxSchema),
};
type Finance = z.infer<z.ZodObject<typeof financeFields>>;
export function legacyFinance(items: ItemRecord[]): Finance {
  const cashFlows: CashFlowRecord[] = [];
  for (const i of items) {
    const row = sale(i);
    if (row) cashFlows.push(row);
  }
  return { cashFlows, holdings: [], netWorthSnapshots: [], fxCache: [] };
}
function unique(keys: string[]) {
  return new Set(keys).size === keys.length;
}
export function consistent(
  data: Finance & {
    items: ItemRecord[];
    owners: OwnerRecord[];
    settings: { baseCurrency: Currency };
  },
) {
  const {
    items,
    owners,
    cashFlows,
    holdings,
    netWorthSnapshots,
    fxCache,
    settings,
  } = data;
  const ids = new Set(items.map((i) => i.id)),
    people = new Set(owners.map((o) => o.id));
  const expected = new Map(
    legacyFinance(items).cashFlows.map((f) => [f.id, JSON.stringify(f)]),
  );
  for (const f of cashFlows) {
    if (
      !people.has(f.ownerId) ||
      f.baseCurrency !== settings.baseCurrency ||
      (f.linkedItemId && !ids.has(f.linkedItemId))
    )
      return false;
    if (f.category === "resale" && f.linkedItemId) {
      if (expected.get(f.id) !== JSON.stringify(f)) return false;
      expected.delete(f.id);
    }
  }
  return (
    !expected.size &&
    items.every((i) => i.baseCurrency === settings.baseCurrency) &&
    unique(cashFlows.map((f) => f.id)) &&
    unique(holdings.map((h) => h.id)) &&
    unique(netWorthSnapshots.map((s) => s.date)) &&
    unique(fxCache.map((r) => r.currency + r.baseCurrency))
  );
}

export function salaryFlow(f: CashFlowRecord) {
  return f.category === "salary" || f.category === "bonus";
}
// A receipt and its ledger entry must survive replacement together. Skips
// and restricted housing funds intentionally have no cash counterpart.
export function consistentEngine(
  data: Finance & { engine?: z.infer<typeof engineSchema> },
) {
  const { engine, cashFlows } = data;
  const auto = cashFlows.filter((f) => f.periodKey);
  if (!engine) return !auto.length;
  if (
    engine.containsSalary !==
    (!!engine.profiles.length ||
      !!engine.payRuns.length ||
      cashFlows.some(salaryFlow))
  )
    return false;
  const flows = new Map(auto.map((f) => [f.periodKey, f]));
  if (flows.size !== auto.length) return false;
  const runs = new Map(engine.payRuns.map((r) => [r.id, r]));
  for (const p of engine.postings) {
    if (p.kind !== "charge") {
      const run = runs.get(p.sourceId);
      if (
        !run?.confirmed ||
        run.date !== p.date ||
        p.amount !== (p.kind === "salary" ? run.net : run.fund)
      )
        return false;
      if (p.kind === "fund") continue;
    } else if (p.skipped) continue;
    const f = flows.get(p.periodKey);
    if (
      !f ||
      f.id !== "auto:" + p.periodKey ||
      f.date !== p.date ||
      f.linkedItemId
    )
      return false;
    if (p.kind === "charge") {
      if (
        f.direction !== "living" ||
        p.amountMinor !== f.amountCents ||
        f.currency !== p.currency ||
        f.shareBps !== p.shareBps ||
        !p.fx
      )
        return false;
      const originalRate =
        f.baseCurrency === p.fx.baseCurrency
          ? f.fxRateToBase
          : f.priorRates?.[p.fx.baseCurrency];
      if (originalRate !== p.fx.fxRateToBase) return false;
    } else if (
      f.category !== "salary" ||
      f.currency !== "CNY" ||
      f.amountCents !== p.amount ||
      f.ownerId !== "self"
    )
      return false;
    flows.delete(p.periodKey);
  }
  return !flows.size;
}
