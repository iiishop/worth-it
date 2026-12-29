import "fake-indexeddb/auto";
import { beforeEach, afterEach, expect, it } from "vitest";
import { Library } from "../src/data/library";
import { item } from "./item";
import { cashFlowSummary } from "../src/domain/cashflow";
import { spendingSummary, summary } from "../src/domain/cost";
import { readStartupSnapshot } from "../src/data/startupSnapshot";
import { itemRefunds } from "../src/domain/itemRefund";
import { startupSummary, itemContribution } from "../src/domain/startupSummary";

let db: Library;
const paid = { ...item, purchasePrice: 18000 };
const date = "2024-03-01";
const second = { id: "second", amountCents: 5000, date };
const first = {
  ...second,
  id: "first",
  amountCents: 3000,
  linkedItemId: item.id,
  ownerId: "self",
  currency: "CNY",
  baseCurrency: "CNY",
  fxRateToBase: "1",
  direction: "income",
  category: "refund",
  tags: [],
} as const;
beforeEach(async () => {
  db = new Library(crypto.randomUUID());
  await db.initialize();
  await db.saveItem(paid);
});
afterEach(async () => {
  await db.delete();
});
it("guards explicit refunds on generic ledger writes and later edits", async () => {
  await db.saveCashFlow({ ...first, tags: [] });
  for (const change of [
    { amountCents: 15001 },
    { date: "2024-02-27" },
    { ownerId: (await db.listOwners())[1].id },
    { amountCents: 0 },
    { currency: "USD" as const, fxRateToBase: "7.25" },
  ]) {
    await expect(
      db.saveCashFlow({ ...first, id: "other", tags: [], ...change }),
    ).rejects.toThrow();
  }
  await expect(db.saveItem({ ...paid, purchasePrice: 2999 })).rejects.toThrow();
  await expect(db.removeItem(item.id)).rejects.toThrow();
});
const card = {
  id: "card",
  name: "银行",
  type: "debit",
  last4: "0318",
  themeToken: "metal",
  isDefault: true,
  archived: false,
  order: 0,
} as const;
async function read() {
  const snapshot = await readStartupSnapshot(db);
  const result = startupSummary(
    { ownerScope: "all", asOfDate: date, baseCurrency: "CNY" },
    snapshot,
  );
  return itemContribution(result, paid);
}
it("reuses explicit rows, survives restore, credits once and undoes only the selected receipt", async () => {
  const slot = await db.createAccount(card, "CNY", 20000);
  const original = await db.saveItem({ ...paid, potBalanceId: slot.id });
  await db.saveItem({ ...paid, id: "same", purchasePrice: 5000 });
  const items = await db.items.toArray();
  await db.saveCashFlow({ ...first, potBalanceId: slot.id, tags: [] });
  await db.saveCashFlow({
    ...first,
    ...second,
    id: "cash",
    linkedItemId: undefined,
    tags: [],
  });
  await db.refundItem(original, first);
  await Promise.all([
    db.refundItem(original, second),
    db.refundItem(original, second),
  ]);
  await expect(
    db.refundItem(original, { ...second, amountCents: 4999 }),
  ).rejects.toThrow();
  await expect(db.undoItemRefund("same", second.id)).rejects.toThrow();
  const json = await db.exportBackup();
  expect(JSON.parse(json).version).toBe(9);
  await db.importBackup(json);
  db.close();
  await db.open();
  await db.refundItem(original, second);
  const flows = await db.cashFlows.toArray();
  expect(itemRefunds(original, flows)).toMatchObject({
    remainingCents: 10000,
    refunds: [{ id: "first" }, { id: "second" }],
  });
  expect(await read()).toMatchObject({ sources: [{ principalMinor: 10000 }] });
  expect(cashFlowSummary(items, flows, item.purchaseDate, date)).toMatchObject({
    livingCents: 23000,
    incomeCents: 13000,
  });
  expect(spendingSummary(await db.items.toArray(), date)).toEqual(
    spendingSummary(items, date),
  );
  expect(summary(await db.items.toArray(), date)).toEqual(summary(items, date));
  expect((await db.potBalances.get(slot.id))?.balanceCents).toBe(10000);
  await Promise.all([
    db.undoItemRefund(item.id, second.id),
    db.undoItemRefund(item.id, second.id),
  ]);
  db.close();
  await db.open();
  await expect(db.refundItem(original, second)).rejects.toThrow();
  expect((await db.potBalances.get(slot.id))?.balanceCents).toBe(5000);
  expect(await read()).toMatchObject({ sources: [{ principalMinor: 15000 }] });
});
it("serializes competing refunds and rolls back failed wallet reversals", async () => {
  const slot = await db.createAccount(card, "CNY", 18000);
  const original = await db.saveItem({ ...paid, potBalanceId: slot.id });
  const race = await Promise.allSettled(
    ["race1", "race2"].map((id) =>
      db.refundItem(original, { ...second, id, amountCents: 10000 }),
    ),
  );
  expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  await db.saveItem({ ...original, id: "spent", purchasePrice: 10000 });
  const [row] = await db.cashFlows.toArray();
  await expect(db.undoItemRefund(item.id, row.id)).rejects.toThrow();
  expect(await db.cashFlows.get(row.id)).toEqual(row);
  expect((await db.potBalances.get(slot.id))?.balanceCents).toBe(0);
});
it("locks original currency, separates resale and refuses stale and gifted purchases", async () => {
  const usd = await db.saveItem({
    ...paid,
    currency: "USD",
    fxRateToBase: "7.25",
    status: "sold",
    soldDate: date,
    resalePrice: 4000,
  });
  await expect(db.refundItem(paid, second)).rejects.toThrow();
  await db.refundItem(usd, { ...second, amountCents: 18000 });
  expect(await db.cashFlows.get(second.id)).toMatchObject({
    currency: "USD",
    fxRateToBase: "7.25",
  });
  expect(itemRefunds(usd, await db.cashFlows.toArray()).remainingCents).toBe(0);
  await expect(db.undoItemRefund(item.id, "resale:a")).rejects.toThrow();
  expect(await read()).toMatchObject({
    sources: [{ principalMinor: 0 }, { principalMinor: -29000 }],
  });
  await db.undoItemRefund(item.id, second.id);
  const gift = await db.saveItem({
    ...paid,
    isReceivedGift: true,
    purchasePrice: 0,
  });
  await expect(
    db.refundItem(gift, { ...second, id: "gift" }),
  ).rejects.toThrow();
});

it("keeps equal independent receipts and reads allocated amounts directly for each item kind", async () => {
  for (const itemKind of ["instant", "consumable", "durable"] as const) {
    const row = await db.saveItem({ ...paid, id: itemKind, itemKind });
    for (const n of [1, 2])
      await db.refundItem(row, { ...second, id: itemKind + n });
    const snapshot = await readStartupSnapshot(db);
    expect(itemRefunds(row, snapshot.flows).remainingCents).toBe(8000);
    const result = startupSummary(
      { ownerScope: "all", asOfDate: date, baseCurrency: "CNY" },
      snapshot,
    );
    const selected = itemContribution(result, row)!;
    const source = result.buckets[itemKind].sources.find((s) =>
      "itemId" in s ? s.itemId === row.id : s.id === row.id,
    )!;
    expect(selected.sources[0]).toBe(source);
    expect(selected.displayMinor).toBe(source.displayMinor);
    expect(selected.rawMinor).toBe(source.rawMinor);
    expect(
      itemContribution(
        startupSummary(
          { ...result.query, ownerScope: { ownerId: "partner" } },
          snapshot,
        ),
        row,
      ),
    ).toBeUndefined();
  }
});
it("reports out-of-range purchase locks without throwing in detail", () => {
  const large = {
    ...paid,
    currency: "USD" as const,
    fxRateToBase: "9999999999999999",
  };
  expect(itemRefunds(large, []).error).toBeTruthy();
});

for (const itemKind of ["durable", "consumable", "instant"] as const) {
  it.each([
    [18000, 3002, 108736],
    [18002, 3001, 108757],
    [18000, 3000, 108750],
  ])(
    `settles split USD refunds on ${itemKind} (paid %i, first %i) in original units`,
    async (purchasePrice, part, expected) => {
      const slot = await db.createAccount(card, "USD", purchasePrice);
      const row = await db.saveItem({
        ...paid,
        itemKind,
        currency: "USD",
        fxRateToBase: "7.25",
        purchasePrice,
        potBalanceId: slot.id,
      });
      const a = { id: "r1", date: row.purchaseDate, amountCents: part };
      const b = { id: "r2", date, amountCents: purchasePrice - part };
      async function basis(asOfDate = date) {
        const snapshot = await readStartupSnapshot(db);
        const result = startupSummary(
          { ownerScope: "all", asOfDate, baseCurrency: "CNY" },
          snapshot,
        );
        const source = itemContribution(result, row)!.sources[0];
        return "principalMinor" in source
          ? source.principalMinor
          : "basisMinor" in source
            ? source.basisMinor
            : source.amountMinor;
      }
      await db.refundItem(row, a);
      await Promise.all([db.refundItem(row, b), db.refundItem(row, b)]);
      expect(await basis()).toBe(0);
      expect(await basis(a.date)).toBe(expected);
      await expect(
        db.refundItem(row, { id: "extra", date, amountCents: 1 }),
      ).rejects.toThrow();
      await db.importBackup(await db.exportBackup());
      await db.refundItem(row, b);
      expect(await basis()).toBe(0);
      expect(await db.cashFlows.toArray()).toMatchObject(
        [a, b].map((r) => ({
          ...r,
          potBalanceId: slot.id,
          currency: "USD",
          fxRateToBase: "7.25",
        })),
      );
      expect((await db.potBalances.get(slot.id))?.balanceCents).toBe(
        purchasePrice,
      );
      await db.undoItemRefund(row.id, b.id);
      expect(await basis()).toBe(expected);
      expect((await db.potBalances.get(slot.id))?.balanceCents).toBe(part);
    },
  );
}
