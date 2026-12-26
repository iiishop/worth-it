import { computeDailyLivingCost } from "../domain/cost";
import type { Library } from "./library";
import { day } from "../domain/model";
import {
  cashFlowSchema,
  flowAmount,
  type CashFlowRecord,
} from "../domain/cashflow";
import { convert, type Currency } from "../domain/currency";
import {
  periods,
  dailyLivingCost,
  periodKey,
  paySchema,
  postingSchema,
  share,
  type Quote,
  type Posting,
} from "../domain/recurring";

// Synchronous historical or manual quotes only. Never await network I/O in IndexedDB.
export type Lookup = (
  currency: Currency,
  minor: number,
  date: string,
  base: Currency,
) => Quote | undefined;
function tables(db: Library) {
  return [
    db.charges,
    db.payRuns,
    db.postings,
    db.cashFlows,
    db.settings,
    db.fxCache,
    db.owners,
    db.categories,
  ];
}
export function scanDue(db: Library, today: string, lookup?: Lookup) {
  day.parse(today);
  return db.transaction("rw", tables(db), async () => {
    const { baseCurrency } = await db.preferences();
    const rates = await db.fxCache.toArray();
    function lock(
      currency: Currency,
      minor: number,
      date: string,
    ): Quote | undefined {
      if (currency === baseCurrency)
        return {
          baseCurrency,
          fxRateToBase: "1",
          source: "同币",
          date,
          manual: false,
        };
      const supplied = lookup?.(currency, minor, date, baseCurrency);
      if (
        supplied &&
        supplied.baseCurrency === baseCurrency &&
        supplied.date <= date
      )
        return supplied;
      const cached = rates.find(
        (r) =>
          r.currency === currency &&
          r.baseCurrency === baseCurrency &&
          r.date <= date,
      );
      if (cached)
        return {
          baseCurrency,
          fxRateToBase: cached.rateToBase,
          source: "ECB",
          date: cached.date,
          manual: false,
        };
    }
    const seen = new Set(await db.postings.toCollection().primaryKeys());
    const rows: Posting[] = [],
      flows: CashFlowRecord[] = [],
      pending: string[] = [];
    let missingToday = false;
    for (const r of await db.charges.toArray()) {
      if (
        !(await db.owners.get(r.ownerId)) ||
        (r.categoryId && !(await db.categories.get(r.categoryId)))
      )
        throw Error("扣费计划归属或分类不存在");
      for (const p of periods(r, today)) {
        const key = periodKey("charge", r.id, p.date);
        if (seen.has(key)) continue;
        const fx = p.skipped
          ? undefined
          : lock(r.currency, p.amountMinor, p.date);
        if (!p.skipped && (!r.autoPost || !fx)) {
          pending.push(key);
          if (today < p.end) missingToday = true;
          continue;
        }
        const amount = fx
          ? share(
              convert(p.amountMinor, { currency: r.currency, ...fx }),
              r.shareBps,
            )
          : 0;
        rows.push(
          postingSchema.parse({
            ...p,
            sourceId: r.id,
            periodKey: key,
            kind: "charge",
            currency: r.currency,
            fx,
            shareBps: r.shareBps,
            amount,
          }),
        );
        if (fx)
          flows.push(
            cashFlowSchema.parse({
              id: "auto:" + key,
              periodKey: key,
              direction: "living",
              category: "recurring",
              date: p.date,
              ownerId: r.ownerId,
              tags: r.tags ?? [],
              note: r.name + " · 自动记录，未核销",
              amountCents: p.amountMinor,
              shareBps: r.shareBps,
              currency: r.currency,
              baseCurrency,
              fxRateToBase: fx.fxRateToBase,
            }),
          );
      }
    }
    for (const raw of await db.payRuns.toArray()) {
      const run = paySchema.parse(raw);
      if (!run.confirmed || run.date > today) continue;
      for (const kind of ["salary", "fund"] as const) {
        const key = periodKey(kind, run.id),
          amount = kind === "fund" ? run.fund : run.net;
        if (!amount || seen.has(key)) continue;
        if (kind === "salary") {
          const fx = lock("CNY", amount, run.date);
          if (!fx) {
            pending.push(key);
            continue;
          }
          flows.push(
            cashFlowSchema.parse({
              id: "auto:" + key,
              periodKey: key,
              direction: "income",
              category: "salary",
              date: run.date,
              ownerId: "self",
              tags: [],
              amountCents: amount,
              currency: "CNY",
              baseCurrency,
              fxRateToBase: fx.fxRateToBase,
            }),
          );
        }
        rows.push({
          kind,
          periodKey: key,
          amount,
          sourceId: run.id,
          date: run.date,
        });
      }
    }
    await db.cashFlows.bulkAdd(flows);
    await db.postings.bulkAdd(rows);
    return { added: rows.length, pending, missingToday };
  });
}

// Read the current base lock from the ledger. Receipts retain the original amount.
export function openingCost(
  db: Library,
  today: string,
  lookup?: Lookup,
  windowDays = 30,
) {
  return db.transaction("rw", [db.items, ...tables(db)], async () => {
    const scan = await scanDue(db, today, lookup);
    if (scan.missingToday) return null;
    const items = computeDailyLivingCost(
      await db.items.toArray(),
      windowDays,
      today,
    );
    return withFixedCosts(
      items.totalDailyLivingCents,
      await db.postings.toArray(),
      await db.cashFlows.toArray(),
      today,
    );
  });
}
export function withFixedCosts(
  items: number,
  rows: Posting[],
  cash: CashFlowRecord[],
  today: string,
  owner = "",
  tag = "",
) {
  const flows = new Map(cash.map((f) => [f.periodKey, f]));
  const current: Posting[] = [];
  for (const p of rows) {
    if (p.kind !== "charge" || p.skipped || p.date > today || p.end <= today)
      continue;
    const flow = flows.get(p.periodKey);
    if (!flow) throw Error("周期流水缺失");
    if ((owner && flow.ownerId !== owner) || (tag && !flow.tags.includes(tag)))
      continue;
    current.push({ ...p, amount: flowAmount(flow) });
  }
  return dailyLivingCost(items, current, today);
}
