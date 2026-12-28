import "fake-indexeddb/auto";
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
