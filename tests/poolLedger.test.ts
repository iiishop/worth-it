import "fake-indexeddb/auto";
import { afterEach, beforeEach, it, expect } from "vitest";
import { Library } from "../src/data/library";
import { openingCost, withFixedCosts } from "../src/data/posting";
import { planBase } from "../src/services/exchange";
import { analyzePool, type BurnPool } from "../src/domain/burnPool";

let db: Library;
const card = {
  id: "bank",
  name: "银行",
  type: "debit",
  last4: "0318",
  themeToken: "metal",
  isDefault: true,
  archived: false,
  order: 0,
} as const;
const date = "2026-01-02";
const top = {
  id: "t",
  sequence: 0,
  date,
  amount: 10000,
  primaryAmountCents: 10000,
  lockedRate: "1",
  currency: "CNY" as const,
};
const pool: BurnPool = {
  id: "metro",
  categoryId: "other",
  ownerId: "self",
  name: "地铁",
  status: "active",
  currency: "CNY",
  baseCurrency: "CNY",
  startDate: "2026-01-01",
  opening: { balance: 2000, primaryAmountCents: 2000 },
  topUps: [top],
  checkpoints: [
    { id: "c", date, sequence: 1, balance: 11300, primaryAmountCents: 11300 },
  ],
};
beforeEach(async () => {
  db = new Library("pool-test");
  await db.initialize();
});
afterEach(async () => {
  await db.delete();
});
it("debits 100 once, consumes 7, and never replays the debit on restore", async () => {
  const slot = await db.createAccount(card, "CNY", 20000);
  const row = {
    ...pool,
    topUps: [{ ...top, accountId: card.id, potId: slot.potId }],
  };
  await Promise.all([db.savePool(row), db.savePool(row)]);
  expect(await openingCost(db, date)).toBe(700);
  expect(await db.items.count()).toBe(0);
  const raw = JSON.parse(await db.exportBackup());
  expect(raw.version).toBe(9);
  expect(raw.cashFlows).toHaveLength(1);
  expect(raw.potBalances[0].balanceCents).toBe(10000);
  await db.importBackup(JSON.stringify({ ...raw, version: 8 }));
  expect(await db.pools.get(row.id)).toEqual(row);
  await db.importBackup(JSON.stringify(raw));
  db.close();
  await db.open();
  expect((await db.potBalances.get(slot.id))?.balanceCents).toBe(10000);
  await expect(db.removeCashFlow(raw.cashFlows[0].id)).rejects.toThrow();
  await expect(db.saveCashFlow(raw.cashFlows[0])).rejects.toThrow();
  await expect(
    db.importBackup(JSON.stringify({ ...raw, cashFlows: [] })),
  ).rejects.toThrow();
  expect(await db.pools.get(row.id)).toEqual(row);
  await Promise.all([db.removePool(row), db.removePool(row)]);
  expect((await db.potBalances.get(slot.id))?.balanceCents).toBe(20000);
  expect(await db.cashFlows.count()).toBe(0);
});
it("rolls back both legs on insufficient funds and rejects stale replacement", async () => {
  const a = await db.createAccount(card, "CNY", 10000);
  const b = await db.createAccount(
    { ...card, id: "other", isDefault: false },
    "CNY",
    9000,
  );
  const old = (await db.savePool({
    ...pool,
    topUps: [{ ...top, accountId: card.id }],
  }))!;
  const move = { ...pool, topUps: [{ ...top, potId: b.potId }] };
  await expect(db.savePool(move, old)).rejects.toThrow();
  expect((await db.potBalances.get(a.id))?.balanceCents).toBe(0);
  expect(await db.pools.get(pool.id)).toEqual(old);
  const next = (await db.savePool(
    {
      ...move,
      topUps: [{ ...move.topUps[0], amount: 8000, primaryAmountCents: 8000 }],
    },
    old,
  ))!;
  await expect(db.removePool(old)).rejects.toThrow();
  expect((await db.potBalances.get(a.id))?.balanceCents).toBe(10000);
  expect((await db.potBalances.get(b.id))?.balanceCents).toBe(1000);
  await db.savePool({ ...next, topUps: [] }, next);
  expect((await db.potBalances.get(b.id))?.balanceCents).toBe(9000);
});
it("keeps historical USD locks through base changes and detects stale FX plans", async () => {
  const slot = await db.createAccount(card, "USD", 20000);
  const row: BurnPool = {
    ...pool,
    currency: "USD",
    opening: undefined,
    topUps: [
      {
        ...top,
        currency: "USD",
        lockedRate: "7.2",
        primaryAmountCents: 72000,
        potId: slot.potId,
      },
    ],
    checkpoints: [
      {
        ...pool.checkpoints[0],
        balance: 9000,
        lockedRate: "7",
        primaryAmountCents: 63000,
      },
    ],
  };
  const old = (await db.savePool(row))!;
  expect(await openingCost(db, date)).toBe(9000);
  const stale = await planBase(db, "USD");
  await db.savePool({ ...old, name: "API" }, old);
  await expect(stale.apply()).rejects.toThrow();
  await (await planBase(db, "USD")).apply();
  expect(await openingCost(db, date)).toBe(1000);
  await db.importBackup(await db.exportBackup());
  await (
    await planBase(db, "CNY", async () => {
      throw Error("lost lock");
    })
  ).apply();
  expect(await openingCost(db, date)).toBe(9000);
  expect((await db.potBalances.get(slot.id))?.balanceCents).toBe(10000);
  await db.removePool((await db.pools.get(row.id))!);
  expect((await db.potBalances.get(slot.id))?.balanceCents).toBe(20000);
});
it("imports v7 without replay and detaches wallet bindings on redaction", async () => {
  await db.createAccount(card, "CNY", 20000);
  const { pools, ...v7 } = JSON.parse(await db.exportBackup());
  await db.savePool({ ...pool, topUps: [{ ...top, accountId: card.id }] });
  await db.saveCashFlow({
    id: "salary",
    direction: "income",
    category: "salary",
    ownerId: "self",
    date,
    tags: [],
    amountCents: 1,
  });
  const masked = JSON.parse(await db.exportBackup());
  expect(masked.pools[0].topUps).toEqual([top]);
  expect(masked.accounts).toEqual([]);
  await db.importBackup(JSON.stringify(masked));
  expect(await openingCost(db, date)).toBe(700);
  await db.importBackup(JSON.stringify({ ...v7, version: 7 }));
  expect(await db.pools.count()).toBe(0);
  expect((await db.potBalances.toArray())[0].balanceCents).toBe(20000);
});
it("ignores future checkpoints, pending and archived pools and aggregates before rounding", async () => {
  const refill = {
    ...top,
    id: "r",
    amount: 50000,
    primaryAmountCents: 50000,
    date: "2026-01-03",
  };
  const input = {
    ...pool,
    opening: undefined,
    checkpoints: [],
    topUps: [
      { ...top, amount: 1, primaryAmountCents: 1, date: pool.startDate },
      refill,
    ],
  };
  await db.savePool(input);
  await db.savePool({ ...input, id: "two" });
  await db.savePool({ ...pool, id: "arch", status: "archived" });
  expect(await openingCost(db, date)).toBe(0);
  expect(await openingCost(db, refill.date)).toBe(1);
});
it("respects owner, date and tag filters for the same dashboard snapshot", () => {
  const cost = (owner: string, tag: string) =>
    withFixedCosts(
      10,
      [],
      [],
      date,
      owner,
      tag,
      [],
      [
        pool,
        {
          ...pool,
          id: "future",
          startDate: "2026-02-01",
          topUps: [],
          checkpoints: [],
        },
      ],
    );
  expect(cost("self", "")).toBe(710);
  expect(cost("other", "")).toBe(10);
  expect(cost("", "coffee")).toBe(10);
});
it("rejects inconsistent payment references and corrupted v9 pairs before clearing", async () => {
  const slot = await db.createAccount(card, "CNY", 20000);
  await expect(
    db.savePool({
      ...pool,
      topUps: [{ ...top, potId: slot.potId, accountId: "wrong" }],
    }),
  ).rejects.toThrow();
  await db.savePool(pool);
  const raw = JSON.parse(await db.exportBackup());
  for (const patch of [
    { pools: [] },
    { pools: [pool, pool] },
    { pools: [{ ...pool, ownerId: "unknown" }] },
    { cashFlows: [{ ...raw.cashFlows[0], amountCents: 1 }] },
  ]) {
    await expect(
      db.importBackup(JSON.stringify({ ...raw, ...patch })),
    ).rejects.toThrow();
    expect(await openingCost(db, date)).toBe(700);
  }
});

it("reproduces the observed estimate after reopening without spending wallet funds", async () => {
  const slot = await db.createAccount(card, "CNY", 30000);
  const input = {
    ...pool,
    opening: undefined,
    startDate: "2026-12-02",
    checkpoints: [],
    topUps: ["2026-12-02", "2026-12-22"].map((date) => ({
      ...top,
      id: date,
      date,
      potId: slot.potId,
    })),
  };
  const today = "2026-12-27";
  const preview = analyzePool(input, today);
  expect(preview).toMatchObject({ estimatedBalance: 7500, remainingDays: 15 });
  await db.savePool(input);
  db.close();
  await db.open();
  expect(analyzePool((await db.pools.get(input.id))!, today)).toEqual(preview);
  expect(await openingCost(db, today)).toBe(500);
  expect((await db.potBalances.get(slot.id))?.balanceCents).toBe(10000);
  expect(await db.cashFlows.count()).toBe(2);
});
