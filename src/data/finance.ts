import { isAutomatic } from "../domain/settlement";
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
export function consistentEngine(
  data: Finance & { engine?: z.infer<typeof engineSchema> },
) {
  const { engine, cashFlows } = data;
  if (!engine) return !cashFlows.some(isAutomatic);
  return (
    engine.containsSalary ===
    (!!engine.profiles.length ||
      !!engine.payRuns.length ||
      cashFlows.some(salaryFlow))
  );
}
