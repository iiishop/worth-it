import "fake-indexeddb/auto";
import { startupComparison } from "../src/domain/startupComparison";
import { expect, it } from "vitest";
import { Library } from "../src/data/library";
import { reverseCharge, cancelChargeShare, scanDue } from "../src/data/posting";
import { startupSummary } from "../src/domain/startupSummary";
import { periodKey } from "../src/domain/recurring";
import { cashFlowSummary } from "../src/domain/cashflow";
import { item } from "./item";
import { readStartupSnapshot } from "../src/data/startupSnapshot";

const first = "2024-02-15",
  leap = "2024-02-29";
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
const rule = {
  id: "rent",
  ownerId: "self",
  name: "R",
  unit: "days",
  step: 30,
  firstDue: first,
  autoPost: true,
  active: true,
  skip: [],
  amountMinor: 10000,
  currency: "USD",
  shareBps: 5000,
} as const;
const key = periodKey("charge", rule.id, first);
const quote = () => ({
  baseCurrency: "CNY" as const,
  fxRateToBase: "6",
  source: "synthetic",
  date: first,
  manual: false,
});
it("reads a consistent v9 snapshot, replays four buckets and restores wallet and ledger without writes", async () => {
  const db = new Library(crypto.randomUUID());
  try {
    await db.initialize();
    const a = await db.createAccount(card, "CNY", 200000);
    const b = await db.createAccount(
      { ...card, id: "other", isDefault: false },
      "CNY",
      1000000,
    );
    await db.transfer({
      id: "move",
      amount: 1000,
      received: 1000,
      fromId: a.id,
      toId: b.id,
    });
    const top = {
      date: first,
      amount: 50000,
      currency: "CNY" as const,
      lockedRate: "1",
      primaryAmountCents: 50000,
      accountId: card.id,
    };
    await db.savePool({
      id: "p",
      categoryId: "other",
      ownerId: "self",
      name: "P",
      status: "active",
      currency: "CNY",
      baseCurrency: "CNY",
      startDate: first,
      topUps: [
        { ...top, id: "one", sequence: 0 },
        { ...top, id: "two", sequence: 1 },
        { ...top, id: "three", sequence: 0, date: "2024-02-25" },
      ],
      checkpoints: [
        {
          id: "check",
          date: leap,
          sequence: 0,
          balance: 136000,
          primaryAmountCents: 136000,
        },
      ],
    });
    await db.saveItem({
      ...item,
      purchasePrice: 1000000,
      potBalanceId: b.id,
      currentPrice: 1,
      currentPriceUpdatedAt: 1,
    });
    await db.saveItem({
      ...item,
      id: "meal",
      itemKind: "instant",
      purchaseDate: first,
      purchasePrice: 7500,
    });
    await db.saveItem({
      ...item,
      id: "b1",
      name: "星河",
      skuSpec: "500 mL",
      itemKind: "consumable",
      purchasePrice: 3000,
      purchaseDate: first,
      status: "finished",
      finishedDate: "2024-02-24",
    });
    await db.saveItem({
      ...item,
      id: "b2",
      name: "星河",
      skuSpec: "0.5 L",
      quantity: "2瓶",
      itemKind: "consumable",
      purchasePrice: 6000,
      purchaseDate: "2024-02-25",
    });
    await db.charges.add({ ...rule, skip: [] });
    await scanDue(db, leap, quote);
    const json = await db.exportBackup();
    const snapshot = await readStartupSnapshot(db);
    const read = (asOfDate: string, s = snapshot) =>
      startupSummary({ asOfDate, baseCurrency: "CNY", ownerScope: "all" }, s);
    expect(read(first).buckets.consumable.gaps).toContainEqual({
      id: "p",
      reason: "pending_pool",
    });
    expect(read("2024-02-25").buckets.consumable.rawMinor).toBe(10300);
    const result = read(leap);
    expect(result.buckets).toMatchObject({
      durable: { sources: [{ itemId: item.id }] },
      instant: { rawMinor: 500 },
      fixed: { rawMinor: 1000 },
      consumable: {
        rawMinor: 1300,
        sources: [
          { sampleIds: ["b1"] },
          { id: "pool:p", reason: "checkpoint" },
        ],
      },
    });
    expect(snapshot.flows).toHaveLength(4);
    expect(await db.transfers.count()).toBe(1);
    expect((await db.potBalances.get(a.id))?.balanceCents).toBe(49000);
    const before = JSON.parse(json);
    expect(before.version).toBe(9);
    expect(JSON.parse(await db.exportBackup())).toEqual({
      ...before,
      exportedAt: expect.any(String),
    });
    await db.removeItem("meal");
    await db.importBackup(json);
    db.close();
    await db.open();
    const restored = await readStartupSnapshot(db);
    expect(read(leap, restored)).toEqual(result);
    expect(restored).toEqual(snapshot);
    expect((await db.potBalances.get(a.id))?.balanceCents).toBe(49000);
  } finally {
    await db.delete();
  }
});
it("separates cash reversal from cancellation of the paid service", async () => {
  const db = new Library(crypto.randomUUID());
  try {
    await db.initialize();
    await db.charges.add({ ...rule, skip: [] });
    async function read() {
      const s = await readStartupSnapshot(db);
      return {
        fixed: startupSummary(
          { asOfDate: leap, ownerScope: "all", baseCurrency: "CNY" },
          s,
        ).buckets.fixed,
        cash: cashFlowSummary(s.items, s.flows, first, leap).livingCents,
      };
    }
    expect((await read()).fixed.gaps).toContainEqual({
      id: key,
      reason: "pending_charge",
    });
    await scanDue(db, leap, quote);
    expect(await read()).toMatchObject({
      cash: 30000,
      fixed: { rawMinor: 1000, state: "ready" },
    });
    await reverseCharge(db, key);
    expect(await read()).toMatchObject({
      cash: 0,
      fixed: { rawMinor: 1000, state: "ready", gaps: [] },
    });
    const receipt = await db.postings.get(key);
    if (receipt?.kind !== "charge") throw Error();
    await cancelChargeShare(db, receipt);
    expect(await read()).toMatchObject({
      cash: 0,
      fixed: { rawMinor: 0, state: "known_zero" },
    });
  } finally {
    await db.delete();
  }
});

it.each<[string, string, boolean]>([
  ["500 mL", "0.5 L", true],
  ["500 mL", "1 L", false],
  ["8 oz", "16 oz", false],
  ["甲牌 500 mL", "乙牌 500 mL", false],
  ["500 mL 原装", "500 mL 补充装", false],
  ["500 mL 浓度 5%", "500 mL 浓度 20%", false],
])(
  "rechecks an edited reorder after reopening: %s → %s",
  async (oldSpec, newSpec, compatible) => {
    const db = new Library(crypto.randomUUID());
    try {
      await db.initialize();
      const original = await db.saveItem({
        ...item,
        name: "青禾清洁液",
        itemKind: "consumable",
        skuSpec: oldSpec,
        purchaseDate: "2024-02-01",
        purchasePrice: 3000,
        status: "finished",
        finishedDate: "2024-02-10",
      });
      const [next, retry] = await Promise.all(
        [1, 2].map(() =>
          db.reorderConsumable(original.id, { purchasePrice: 6000 }),
        ),
      );
      expect(next.id).toBe(retry.id);
      await db.saveItem({ ...next, skuSpec: newSpec });
      db.close();
      await db.open();
      const snapshot = await readStartupSnapshot(db);
      expect(snapshot.items).toHaveLength(2);
      expect(snapshot.items.find((x) => x.id === next.id)).toMatchObject({
        skuSpec: newSpec,
        reorderedFrom: original.id,
      });
      const bucket = startupSummary(
        {
          asOfDate: next.purchaseDate,
          ownerScope: "all",
          baseCurrency: snapshot.baseCurrency,
        },
        snapshot,
      ).buckets.consumable;
      expect(bucket).toMatchObject(
        compatible
          ? {
              rawMinor: 300,
              sources: [
                { reason: "completed_cycles", sampleIds: [original.id] },
              ],
              gaps: [],
            }
          : {
              rawMinor: 200,
              sources: [{ reason: "estimated_30d", sampleIds: [] }],
              gaps: [{ id: next.id, reason: "no_cycle" }],
            },
      );
    } finally {
      await db.delete();
    }
  },
);

it.each<[string, string, boolean]>([
  ["500 mL", "新版 500 mL", true],
  ["500 mL", "0.5 L", true],
  ["500 mL", "1 L", false],
  ["8 oz", "16 oz", false],
  ["甲牌 500 mL", "乙牌 500 mL", false],
  ["500 mL 原装", "500 mL 补充装", false],
  ["500 mL", "500 mL 补充装", false],
  ["500 mL 浓度 5%", "500 mL 浓度 20%", false],
])(
  "rechecks an edited reorder title after reopening: %s → %s",
  async (oldSpec, newSpec, compatible) => {
    const db = new Library(crypto.randomUUID());
    try {
      await db.initialize();
      const original = await db.saveItem({
        ...item,
        name: "青禾清洁液 " + oldSpec,
        itemKind: "consumable",
        purchaseDate: "2024-02-01",
        purchasePrice: 3000,
        status: "finished",
        finishedDate: "2024-02-10",
      });
      const [next, retry] = await Promise.all(
        [1, 2].map(() =>
          db.reorderConsumable(original.id, { purchasePrice: 6000 }),
        ),
      );
      expect(next.id).toBe(retry.id);
      await db.saveItem({ ...next, name: "青禾清洁液 " + newSpec });
      db.close();
      await db.open();
      const snapshot = await readStartupSnapshot(db);
      expect(snapshot.items).toHaveLength(2);
      expect(snapshot.items.find((x) => x.id === next.id)).toMatchObject({
        name: "青禾清洁液 " + newSpec,
        reorderedFrom: original.id,
      });
      const bucket = startupSummary(
        {
          asOfDate: next.purchaseDate,
          ownerScope: "all",
          baseCurrency: snapshot.baseCurrency,
        },
        snapshot,
      ).buckets.consumable;
      expect(bucket).toMatchObject(
        compatible
          ? {
              rawMinor: 300,
              sources: [
                { reason: "completed_cycles", sampleIds: [original.id] },
              ],
              gaps: [],
            }
          : {
              rawMinor: 200,
              sources: [{ reason: "estimated_30d", sampleIds: [] }],
              gaps: [{ id: next.id, reason: "no_cycle" }],
            },
      );
    } finally {
      await db.delete();
    }
  },
);

const pendingPool = {
  id: "p",
  categoryId: "other",
  ownerId: "self",
  name: "合成储值",
  status: "active" as const,
  currency: "CNY" as const,
  baseCurrency: "CNY" as const,
  startDate: leap,
  topUps: [
    {
      id: "one",
      date: leap,
      sequence: 0,
      amount: 50000,
      currency: "CNY" as const,
      lockedRate: "1",
      primaryAmountCents: 50000,
    },
  ],
  checkpoints: [],
};

it("retains a finished item's zero across a pending pool, reopen, scope switch and removal", async () => {
  const db = new Library(crypto.randomUUID());
  async function compare(ownerScope: "all" | { ownerId: string }) {
    const s = await readStartupSnapshot(db);
    return startupComparison(
      { asOfDate: "2024-03-16", ownerScope, baseCurrency: "CNY" },
      s,
    );
  }
  try {
    await db.initialize();
    await db.savePool(pendingPool);
    expect((await compare("all")).state).toBe("unavailable");
    await db.removePool(pendingPool);
    await db.saveItem({
      ...item,
      categoryId: "other",
      name: "合成清洁液",
      itemKind: "consumable",
      purchaseDate: "2024-02-01",
      purchasePrice: 3000,
      status: "finished",
      finishedDate: "2024-02-10",
    });
    const initial = await compare("all");
    expect(initial).toMatchObject({
      state: "ready",
      scope: "full",
      displayMinor: 0,
    });
    await db.savePool(pendingPool);
    db.close();
    await db.open();
    for (const scope of ["all", { ownerId: "self" }] as const) {
      expect(await compare(scope)).toMatchObject({
        state: "ready",
        scope: "partial",
        comparable: { beforeMinor: 0, afterMinor: 0 },
        displayMinor: 0,
        increaseMinor: 0,
        decreaseMinor: 0,
        rows: [],
        gaps: [{ id: "p", reason: "pending_pool", date: "2024-03-16" }],
      });
    }
    expect((await compare({ ownerId: "other" })).state).toBe("unavailable");
    await db.removePool(pendingPool);
    expect(await compare("all")).toEqual(initial);
  } finally {
    await db.delete();
  }
});

it("replays raw pool checkpoints and a computer after reopen, correction and undo", async () => {
  const db = new Library(crypto.randomUUID());
  const query = {
    asOfDate: "2024-03-16",
    ownerScope: { ownerId: "self" },
    baseCurrency: "CNY",
  } as const;
  async function compare() {
    const s = await readStartupSnapshot(db);
    const today = startupSummary(query, s);
    const result = startupComparison(today, s);
    expect(result.after).toBe(today);
    if (result.state !== "ready") throw Error(JSON.stringify(result.gaps));
    expect(result.rows.reduce((sum, r) => sum + r.displayMinor, 0)).toBe(
      result.displayMinor,
    );
    return result;
  }
  try {
    await db.initialize();
    await db.saveItem({
      ...item,
      name: "合成电脑",
      purchaseDate: "2023-02-15",
      purchasePrice: 1000000,
    });
    const pc = await compare();
    const pool = pendingPool;
    await db.savePool(pool);
    db.close();
    await db.open();
    const partial = await compare();
    expect(partial).toMatchObject({
      scope: "partial",
      gaps: [{ id: "p", reason: "pending_pool" }],
      displayMinor: pc.displayMinor,
      rows: [{ before: { itemId: item.id }, reasons: ["decay"] }],
    });
    const checked = {
      ...pool,
      checkpoints: [
        {
          id: "check",
          date: "2024-03-10",
          sequence: 0,
          balance: 40000,
          primaryAmountCents: 40000,
        },
      ],
    };
    await db.savePool(checked, pool);
    const complete = await compare();
    expect(complete.scope).toBe("full");
    expect(complete.before.displayMinor).toBe(pc.before.displayMinor);
    expect(complete.displayMinor).toBeGreaterThan(partial.displayMinor);
    expect(complete.rows.find((r) => r.id === "pool:p")).toMatchObject({
      reasons: ["usage_start"],
      after: { basisMinor: 10000 },
    });
    await db.savePool(pool, checked);
    expect(await compare()).toEqual(partial);
  } finally {
    await db.delete();
  }
});
