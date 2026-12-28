import { analyzePool, type BurnPool } from "../domain/burnPool";
import { cashFlowSchema, type CashFlowRecord } from "../domain/cashflow";
import { convert, validLock, type Currency } from "../domain/currency";
import type { PotRecord, PotBalanceRecord } from "../domain/accountModel";

export function poolFlow(row: CashFlowRecord) {
  return row.direction === "non_living_outflow" && !!row.poolId;
}
export function fundingId(poolId: string, id: string) {
  return "pool:" + JSON.stringify([poolId, id]);
}

// Resolve the primary pot only on input. Store both IDs so changing defaults
// cannot move an existing debit or its eventual reversal.
export function fundingLedger(pots: PotRecord[], slots: PotBalanceRecord[]) {
  const groups = new Map(pots.map((p) => [p.id, p]));
  const defaults = new Map(
    pots.filter((p) => p.isPrimary).map((p) => [p.accountId, p]),
  );
  const balances = new Map(
    slots.map((b) => [JSON.stringify([b.potId, b.currency]), b.id]),
  );
  return (pool: BurnPool) => {
    analyzePool(pool);
    const { currency, baseCurrency } = pool;
    for (const row of [
      ...pool.checkpoints,
      ...(pool.opening ? [pool.opening] : []),
    ]) {
      const lock = {
        currency,
        baseCurrency,
        fxRateToBase: row.lockedRate ?? (currency === baseCurrency ? "1" : ""),
      };
      if (
        !validLock(lock) ||
        convert(row.balance, lock) !== row.primaryAmountCents
      )
        throw Error("盘点锁汇不一致");
    }
    return pool.topUps.map((t) => {
      let potBalanceId: string | undefined;
      if (t.accountId || t.potId) {
        const pot = t.potId ? groups.get(t.potId) : defaults.get(t.accountId!);
        potBalanceId = balances.get(JSON.stringify([pot?.id, currency]));
        if (
          !pot ||
          !potBalanceId ||
          (t.accountId && pot.accountId !== t.accountId)
        )
          throw Error("充值账户、口袋或币种不符");
        t.accountId = pot.accountId;
        t.potId = pot.id;
      }
      return cashFlowSchema.parse({
        id: fundingId(pool.id, t.id),
        poolId: pool.id,
        direction: "non_living_outflow",
        category: "other_out",
        currency,
        baseCurrency,
        fxRateToBase: t.lockedRate,
        amountCents: t.amount,
        date: t.date,
        ownerId: pool.ownerId,
        tags: [],
        note: t.note ?? "储值充值",
        potBalanceId,
      });
    });
  };
}

export function checkPools(data: {
  pools: BurnPool[];
  pots: PotRecord[];
  potBalances: PotBalanceRecord[];
  cashFlows: CashFlowRecord[];
  settings: { baseCurrency: Currency };
  owners: { id: string }[];
  categories: { id: string }[];
}) {
  const derive = fundingLedger(data.pots, data.potBalances);
  const actual = new Map(data.cashFlows.filter(poolFlow).map((f) => [f.id, f]));
  const ids = new Set<string>();
  for (const pool of data.pools) {
    if (
      ids.has(pool.id) ||
      pool.baseCurrency !== data.settings.baseCurrency ||
      !data.owners.some((o) => o.id === pool.ownerId) ||
      !data.categories.some((c) => c.id === pool.categoryId)
    )
      throw Error("额度池重复或引用无效");
    ids.add(pool.id);
    for (const flow of derive(pool)) {
      const stored = actual.get(flow.id);
      if (
        !stored ||
        JSON.stringify({ ...stored, priorRates: undefined }) !==
          JSON.stringify(flow)
      )
        throw Error("充值流水不一致");
      actual.delete(flow.id);
    }
  }
  if (actual.size) throw Error("缺少对应充值");
}
