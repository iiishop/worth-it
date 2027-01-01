import { fundingId } from "../data/poolLedger";
import { burnPoolSchema, type BurnPool } from "../domain/burnPool";
import type { Library } from "../data/library";
import { sale, cashFlowSchema } from "../domain/cashflow";
import {
  convert,
  decimal,
  resaleLock,
  type Currency,
  type Rates,
} from "../domain/currency";
import { localDay } from "../domain/cost";
import { itemSchema } from "../domain/model";
import { summarizeSnapshotPlan } from "../domain/worthHistory";
import { fetchFxRate } from "./fxProvider";
import { fallback, refreshRate } from "./fxRates";

export type Quote = { rate: string; source: string };
export async function quote(
  db: Library,
  currency: Currency,
  baseCurrency: Currency,
  date: string,
  cachedOnly = false,
): Promise<Quote> {
  if (currency === baseCurrency) return { rate: "1", source: "同币" };
  const today = localDay(new Date());
  if (!cachedOnly && date === today) {
    const r = await refreshRate(db, { currency, baseCurrency });
    return {
      rate: r.rateToBase,
      source:
        "date" in r && r.date
          ? (r.date === date ? "ECB " : "沿用 ") + r.date
          : "内置参考",
    };
  }
  const cached = await db.fxCache.get([currency, baseCurrency]);
  if (!cachedOnly && date < today && cached?.date !== date) {
    const r = await fetchFxRate({ currency, baseCurrency, date });
    if (r.status === "ok" && decimal.safeParse(r.rateToBase).success)
      return { rate: r.rateToBase, source: "ECB " + r.date };
  }
  return cached
    ? { rate: cached.rateToBase, source: "沿用 " + cached.date }
    : { rate: fallback(currency, baseCurrency), source: "内置参考" };
}

async function snapshot(db: Library) {
  return {
    base: (await db.preferences()).baseCurrency,
    items: await db.items.toArray(),
    flows: await db.cashFlows.toArray(),
    pools: await db.pools.toArray(),
  };
}
// Freeze direct original-to-target rates. Never chain a previously rounded conversion.
export async function planBase(
  db: Library,
  target: Currency,
  read = quote,
  signal?: AbortSignal,
) {
  const tables = [
    db.settings,
    db.pools,
    db.items,
    db.cashFlows,
    db.netWorthSnapshots,
  ];
  const { before, snapshotRows } = await db.transaction(
    "r",
    tables,
    async () => ({
      before: await snapshot(db),
      snapshotRows: await db.netWorthSnapshots.toArray(),
    }),
  );
  if (before.base === target) throw Error("主币种已变更");
  const snapshots = summarizeSnapshotPlan(
    snapshotRows,
    before.base,
    target,
    localDay(new Date()),
  );
  const sources = new Map<string, number>();
  const jobs = new Map<string, Promise<Quote>>();
  // Bound outstanding requests and stop starting new network work after
  // one lookup window. Remaining pairs still prefer cache over the seed.
  const deadline = Date.now() + 8000;
  const lanes = Array.from({ length: 4 }, () => Promise.resolve());
  let example: { currency: Currency; amount: number }[] = [];
  async function project(
    currency: Currency,
    rate: string,
    history: Rates | undefined,
    date: string,
    amount: number,
  ) {
    signal?.throwIfAborted();
    const priorRates = { ...history, [before.base]: rate };
    let next = currency === target ? "1" : priorRates[target];
    if (!next) {
      const key = currency + date;
      if (!jobs.has(key)) {
        const lane = jobs.size % lanes.length;
        const job = lanes[lane].then(() => {
          signal?.throwIfAborted();
          return read(db, currency, target, date, Date.now() >= deadline);
        });
        lanes[lane] = job.then(
          () => {},
          () => {},
        );
        jobs.set(key, job);
      }
      const q = await jobs.get(key)!;
      sources.set(q.source, (sources.get(q.source) ?? 0) + 1);
      next = q.rate;
    }
    const value = convert(amount, {
      currency,
      baseCurrency: target,
      fxRateToBase: next,
    });
    if (!example.length)
      example = [
        { amount, currency },
        {
          amount: convert(amount, {
            currency,
            baseCurrency: before.base,
            fxRateToBase: rate,
          }),
          currency: before.base,
        },
        { amount: value, currency: target },
      ];
    return { priorRates, baseCurrency: target, fxRateToBase: next };
  }
  const items = await Promise.all(
    before.items.map(async (i) => {
      const buy = await project(
        i.currency,
        i.fxRateToBase,
        i.priorRates,
        i.purchaseDate,
        i.purchasePrice,
      );
      if (i.status !== "sold" || i.resalePrice === undefined)
        return itemSchema.parse({ ...i, ...buy });
      const lock = resaleLock(i)!;
      const sold = await project(
        lock.currency,
        lock.fxRateToBase,
        i.priorResaleRates,
        i.soldDate,
        i.resalePrice,
      );
      const proceeds = Number(sold.fxRateToBase);
      if (
        convert(i.resalePrice, { ...sold, currency: lock.currency }) !==
        convert(i.resalePrice, {
          ...sold,
          currency: lock.currency,
          fxRateToBase: String(proceeds),
        })
      )
        throw Error("回血精度不足");
      return itemSchema.parse({
        ...i,
        ...buy,
        priorResaleRates: sold.priorRates,
        resaleFxRateToBase: proceeds,
      });
    }),
  );
  const flows = await Promise.all(
    before.flows
      .filter((f) => !(f.category === "resale" && f.linkedItemId))
      .map(async (f) =>
        cashFlowSchema.parse({
          ...f,
          ...(await project(
            f.currency,
            f.fxRateToBase,
            f.priorRates,
            f.date,
            f.amountCents,
          )),
        }),
      ),
  );
  const locks = new Map(flows.map((f) => [f.id, f]));
  const pools = await Promise.all(
    before.pools.map(async (pool) => {
      const currency = pool.currency;
      async function translate<T extends NonNullable<BurnPool["opening"]>>(
        row: T,
        date: string,
      ) {
        const lock = await project(
          currency,
          row.lockedRate ?? "1",
          row.priorRates,
          date,
          row.balance,
        );
        return {
          ...row,
          priorRates: lock.priorRates,
          lockedRate: lock.fxRateToBase,
          primaryAmountCents: convert(row.balance, { currency, ...lock }),
        };
      }
      return burnPoolSchema.parse({
        ...pool,
        baseCurrency: target,
        opening:
          pool.opening && (await translate(pool.opening, pool.startDate)),
        checkpoints: await Promise.all(
          pool.checkpoints.map((c) => translate(c, c.date)),
        ),
        topUps: pool.topUps.map((t) => {
          const flow = locks.get(fundingId(pool.id, t.id));
          if (!flow) throw Error("缺少充值流水");
          return {
            ...t,
            lockedRate: flow.fxRateToBase,
            primaryAmountCents: convert(t.amount, flow),
          };
        }),
      });
    }),
  );
  for (const i of items) {
    const row = sale(i);
    if (row) flows.push(row);
  }
  return {
    target,
    from: before.base,
    example,
    sources: [...sources],
    snapshots,
    apply: () =>
      db.transaction("rw", tables, async () => {
        signal?.throwIfAborted();
        if (JSON.stringify(await snapshot(db)) !== JSON.stringify(before))
          throw Error("记录已变化，请重新确认");
        // Older snapshots implicitly use the active base. Stamp it once
        // before changing settings, without converting snapshot amounts.
        await db.netWorthSnapshots
          .filter((s) => !s.baseCurrency)
          .modify({ baseCurrency: before.base });
        await db.pools.bulkPut(pools);
        await db.items.bulkPut(items);
        await db.cashFlows.bulkPut(flows);
        await db.settings.put(
          {
            ...(await db.preferences()),
            baseCurrency: target,
          },
          "app",
        );
      }),
  };
}
