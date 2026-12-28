import { analyzePool, type BurnPool } from "../domain/burnPool";
import {
  addDaily,
  roundedDaily,
  add,
  computeDailyLivingCost,
} from "../domain/cost";
import { automaticId, reconcile, pairLedger } from "../domain/settlement";
import type { Library } from "./library";
import { day } from "../domain/model";
import {
  cashFlowSchema,
  flowAmount,
  type CashFlowRecord,
} from "../domain/cashflow";
import { tryConvert, type Currency, type FxRecord } from "../domain/currency";
import {
  chargeSchema,
  currentDue,
  periods,
  type RecurringChargeRecord,
  dailyLivingCost,
  periodKey,
  paySchema,
  type PayRun,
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
    ...db.balanceTables,
    db.charges,
    db.payRuns,
    db.profiles,
    db.postings,
    db.cashFlows,
    db.settings,
    db.fxCache,
    db.owners,
    db.categories,
  ];
}
// Preview, replacement and live posting all evaluate the same immutable
// snapshot. Only scanDue owns a database transaction or performs writes.
export function trialDue(
  today: string,
  baseCurrency: Currency,
  rates: FxRecord[],
  charges: RecurringChargeRecord[],
  payRuns: PayRun[],
  { seen, conflicts }: ReturnType<typeof reconcile>,
  lookup?: Lookup,
) {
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

  const rows: Posting[] = [],
    flows: CashFlowRecord[] = [],
    pending: string[] = [...conflicts],
    invalid: string[] = [];
  let missingToday = false;
  for (const r of charges) {
    // Older versions could persist impossible dates. Leave the rule intact
    // for repair and keep the rest of the library available.
    if (!chargeSchema.safeParse(r).success) {
      invalid.push(r.id);
      missingToday = true;
      continue;
    }
    for (const p of periods(r, today)) {
      const key = periodKey("charge", r.id, p.date);
      if (conflicts.has(key)) {
        if (today < p.end) missingToday = true;
        continue;
      }
      if (seen.has(key)) continue;
      const fx = p.skipped
        ? undefined
        : lock(r.currency, p.amountMinor, p.date);
      const converted = fx
        ? tryConvert(p.amountMinor, { currency: r.currency, ...fx })
        : undefined;
      if (fx && converted === undefined) {
        invalid.push(key);
        if (today < p.end) missingToday = true;
        continue;
      }
      if (!p.skipped && (!r.autoPost || !fx)) {
        pending.push(key);
        if (today < p.end) missingToday = true;
        continue;
      }
      const amount = converted === undefined ? 0 : share(converted, r.shareBps);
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
            id: automaticId(key),
            periodKey: key,
            direction: "living",
            category: "recurring",
            date: p.date,
            ownerId: r.ownerId,
            potBalanceId: r.potBalanceId,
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
  for (const raw of payRuns) {
    const run = paySchema.parse(raw);
    if (!run.confirmed || run.date > today) continue;
    for (const kind of ["salary", "fund"] as const) {
      const key = periodKey(kind, run.id),
        amount = kind === "fund" ? run.fund : run.net;
      if (!amount || seen.has(key) || conflicts.has(key)) continue;
      if (kind === "salary") {
        const fx = lock("CNY", amount, run.date);
        if (!fx) {
          pending.push(key);
          continue;
        }
        if (tryConvert(amount, { currency: "CNY", ...fx }) === undefined) {
          invalid.push(key);
          continue;
        }
        flows.push(
          cashFlowSchema.parse({
            id: automaticId(key),
            periodKey: key,
            direction: "income",
            category: "salary",
            date: run.date,
            ownerId: "self",
            potBalanceId: run.potBalanceId,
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
  return { rows, flows, pending, invalid, missingToday };
}
export function scanDue(db: Library, today: string, lookup?: Lookup) {
  day.parse(today);
  return db.transaction("rw", tables(db), async () => {
    const { baseCurrency } = await db.preferences();
    const rates = await db.fxCache.toArray();
    const charges = await db.charges.toArray();
    for (const r of charges) {
      if (
        !(await db.owners.get(r.ownerId)) ||
        (r.categoryId && !(await db.categories.get(r.categoryId)))
      )
        throw Error("扣费计划归属或分类不存在");
    }
    const payRuns = await db.payRuns.toArray();
    // v6 confirmed runs predate profiles. With a profile, the same
    // transaction that writes receipts must observe its current permission.
    const profile = await db.profiles.toCollection().first();
    const cash = await db.cashFlows.toArray();
    const ledger = reconcile(
      { charges, payRuns, postings: await db.postings.toArray() },
      cash,
    );
    const {
      rows: planned,
      flows,
      ...report
    } = trialDue(
      today,
      baseCurrency,
      rates,
      charges,
      profile?.autoPost === false
        ? []
        : payRuns.map((r) => ({
            ...r,
            potBalanceId: r.potBalanceId ?? profile?.potBalanceId,
          })),
      ledger,
      lookup,
    );
    const declined = await db.settleDue(flows, planned, cash);
    report.pending.push(...declined);
    const rows = planned.filter((p) => !declined.has(p.periodKey));
    if (
      planned.some(
        (p) =>
          declined.has(p.periodKey) && p.kind === "charge" && today < p.end,
      )
    )
      report.missingToday = true;
    await db.postings.bulkAdd(rows);
    const chargeKeys = rows.flatMap((p) =>
      p.kind === "charge" && !p.skipped ? [p.periodKey] : [],
    );
    return { added: rows.length, chargeKeys, ...report };
  });
}

// Undo cash only. Keep the paid service interval and its original lock.
export function reverseCharge(db: Library, key: string) {
  return correctCharge(db, key);
}

type ChargeReceipt = Extract<Posting, { kind: "charge" }>;

export function cancelChargeShare(db: Library, expected: ChargeReceipt) {
  return correctCharge(db, expected.periodKey, expected);
}

function correctCharge(db: Library, key: string, cancel?: ChargeReceipt) {
  return db.transaction(
    "rw",
    [db.charges, db.postings, db.cashFlows, ...db.balanceTables],
    async () => {
      const receipt = await db.postings.get(key);
      if (receipt?.kind !== "charge" || receipt.skipped)
        throw Error("本期没有可冲正的扣费");
      const reverseKey = periodKey("reversal", key);
      const keys = [key, reverseKey];
      // Check both unique identities, including crossed id/period pairs.
      const flows = await db.cashFlows
        .where("periodKey")
        .anyOf(keys)
        .or("id")
        .anyOf(keys.map(automaticId))
        .toArray();
      const { paired, conflicts } = pairLedger(
        [receipt],
        flows,
        await db.charges.where("id").equals(receipt.sourceId).toArray(),
      );
      const original = paired.get(key);
      if (!original || conflicts.has(key))
        throw Error("扣费与流水不一致，请先核对");
      if (cancel) {
        if (!receipt.reversed) throw Error("请先撤销入账");
        if (receipt.refund === receipt.amount) return false;
        if (
          JSON.stringify(postingSchema.parse(cancel)) !==
          JSON.stringify(postingSchema.parse(receipt))
        )
          throw Error("期次已变化，请重新核对");
        // v6 offsets service cost in the original locked share's units.
        // The existing reversal already offsets cash. Keep both rows and the period key.
        await db.postings.put(
          postingSchema.parse({ ...receipt, refund: receipt.amount }),
        );
        return true;
      }
      if (receipt.reversed) return false;
      await db.addPostedFlows([
        cashFlowSchema.parse({
          ...original,
          id: automaticId(reverseKey),
          periodKey: reverseKey,
          reversalOf: key,
          note: "冲正 · " + (original.note ?? "周期扣费"),
        }),
      ]);
      await db.postings.put(
        postingSchema.parse({ ...receipt, reversed: true }),
      );
      return true;
    },
  );
}

// Read the current base lock from the ledger. Receipts retain the original amount.
export function openingCost(
  db: Library,
  today: string,
  lookup?: Lookup,
  windowDays = 30,
) {
  return db.transaction("rw", [db.items, db.pools, ...tables(db)], async () => {
    const { missingToday } = await scanDue(db, today, lookup);
    if (missingToday) return null;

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
      "",
      "",
      await db.charges.toArray(),
      await db.pools.toArray(),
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
  charges?: RecurringChargeRecord[],
  pools: BurnPool[] = [],
) {
  // Derive pending state from the same snapshot as the displayed cost. A
  // previous scan result may already be stale after a restore or FX update.
  const { seen: settled, conflicts, paired } = pairLedger(rows, cash, charges);
  for (const r of charges ?? []) {
    if ((owner && owner !== r.ownerId) || (tag && !r.tags?.includes(tag)))
      continue;
    if (!chargeSchema.safeParse(r).success) return null;
    const date = currentDue(r, today);
    if (date) {
      const key = periodKey("charge", r.id, date);
      if (!settled.has(key) || conflicts.has(key)) return null;
    }
  }

  const current: Posting[] = [];
  for (const p of rows) {
    if (p.kind !== "charge" || p.skipped || p.date > today || p.end <= today)
      continue;
    const flow = paired.get(p.periodKey);
    if (!flow || conflicts.has(p.periodKey)) return null;
    if ((owner && flow.ownerId !== owner) || (tag && !flow.tags.includes(tag)))
      continue;
    const amount = flowAmount(flow);
    // Refunds are recorded in the original base's minor units. Carry the
    // refunded fraction to the new locked share without mutating history.
    const refund = p.refund
      ? Number(
          (BigInt(p.refund) * BigInt(amount) * 2n + BigInt(p.amount)) /
            (2n * BigInt(p.amount)),
        )
      : 0;
    current.push({ ...p, amount, refund });
  }
  return dailyLivingCost(
    add(items, poolDaily(pools, today, owner, tag)),
    current,
    today,
  );
}

export function poolDaily(
  pools: BurnPool[] = [],
  today: string,
  owner = "",
  tag = "",
) {
  const totals = new Map<number, bigint>();
  if (!tag)
    for (const pool of pools) {
      if (
        pool.status !== "active" ||
        pool.startDate > today ||
        (owner && owner !== pool.ownerId)
      )
        continue;
      const { overall } = analyzePool(pool, today);
      if (overall)
        addDaily(totals, overall.days, BigInt(overall.primaryConsumed));
    }
  return roundedDaily(totals);
}
