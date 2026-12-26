import "fake-indexeddb/auto";
import { beforeEach, afterEach, it, expect } from "vitest";
import { Library } from "../src/data/library";
import { item } from "./item";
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
beforeEach(async () => {
  db = new Library("wallet");
  await db.initialize();
});
afterEach(async () => {
  await db.delete();
});
it("exports v7 and restores old snapshots without replay", async () => {
  const raw = JSON.parse(await db.exportBackup());
  expect(raw.version).toBe(7);
  const { items, categories, settings, owners, exportedAt } = raw;
  for (const version of [1, 2, 3]) {
    await db.createAccount(card, "CNY", 200);
    await db.importBackup(
      JSON.stringify({
        version,
        items: [item],
        categories,
        settings,
        ...(version >= 2 && { exportedAt }),
        ...(version === 3 && { owners }),
      }),
    );
    expect(await db.accounts.count()).toBe(0);
    expect(await db.items.get(item.id)).toEqual(item);
  }
});
it("moves charges, rolls back failed rebind and reverses delete exactly once", async () => {
  expect(db.createAccount).toBeTypeOf("function");
  const a = await db.createAccount(card, "CNY", 200);
  const b = await db.createAccount(
    { ...card, id: "other", isDefault: false },
    "CNY",
    300,
  );
  const row = { ...item, potBalanceId: a.id };
  await db.saveItem(row);
  await db.saveItem(row);
  expect((await db.potBalances.get(a.id))?.balanceCents).toBe(99);
  await expect(
    db.saveItem({ ...row, potBalanceId: b.id, purchasePrice: 301 }),
  ).rejects.toThrow();
  expect((await db.potBalances.get(a.id))?.balanceCents).toBe(99);
  expect(await db.items.get(item.id)).toEqual(row);
  const changed = { ...row, potBalanceId: b.id, purchasePrice: 123 };
  await db.saveItem(changed);
  expect((await db.potBalances.get(a.id))?.balanceCents).toBe(200);
  await Promise.all([db.removeItem(item.id), db.removeItem(item.id)]);
  expect((await db.potBalances.get(b.id))?.balanceCents).toBe(300);
  await db.saveItem(changed);
  const json = await db.exportBackup();
  await db.importBackup(json);
  expect((await db.potBalances.get(b.id))?.balanceCents).toBe(177);
  await expect(
    db.importBackup(JSON.stringify({ ...JSON.parse(json), potBalances: [] })),
  ).rejects.toThrow();
  expect((await db.potBalances.get(b.id))?.balanceCents).toBe(177);
});
it("posts both sides and fees once, reconciles against expected balance and undoes deltas", async () => {
  const a = await db.createAccount(card, "GBP", 200000);
  const b = await db.createAccount(
    { ...card, id: "other", isDefault: false },
    "CNY",
    0,
  );
  const input = {
    id: "t",
    fromId: a.id,
    toId: b.id,
    amount: 100000,
    received: 911250,
    fee: 200,
    mode: "outside",
    rate: "9.18",
  } as const;
  await Promise.all([db.transfer(input), db.transfer(input)]);
  expect((await db.potBalances.get(a.id))?.balanceCents).toBe(99800);
  expect((await db.potBalances.get(b.id))?.balanceCents).toBe(911250);
  expect(await db.items.count()).toBe(0);
  await expect(db.reconcileBalance(b.id, 920000, "", 0)).rejects.toThrow();
  expect(await db.reconcileBalance(b.id, 911250, "")).toBeNull();
  const change = await db.reconcileBalance(b.id, 920000, "调整");
  await db.importBackup(await db.exportBackup());
  await db.reverseMovement("t");
  await db.reverseMovement("t");
  expect((await db.potBalances.get(b.id))?.balanceCents).toBe(8750);
  await db.reverseMovement(change!.id);
  expect((await db.potBalances.get(b.id))?.balanceCents).toBe(0);
  expect((await db.potBalances.get(a.id))?.balanceCents).toBe(200000);
});
it("accepts numeric UUID segments but rejects sensitive literals and duplicate currencies", async () => {
  const id = "12345678-1234-4123-8123-123456789012";
  const primary = await db.createAccount({ ...card, id }, "CNY", 25);
  await expect(
    db.createAccount({ ...card, id: "bad", last4: "123456" }, "CNY", 0),
  ).rejects.toThrow();
  await expect(
    db.createAccount(
      { ...card, id: "bad", name: "1234 5678 9012 3456" },
      "CNY",
      0,
    ),
  ).rejects.toThrow();
  await expect(db.addCurrency(primary.potId, "CNY", 1)).rejects.toThrow();
  const pot = {
    id: "p",
    accountId: id,
    name: "旅行",
    defaultApyBps: 425,
    interestMode: "daily_compound",
    isPrimary: false,
    order: 1,
  } as const;
  await db.createPot(pot, "GBP", 120000);
  const usd = await db.addCurrency("p", "USD", 50000, 300);
  await db.importBackup(await db.exportBackup());
  expect(await db.potBalances.get(usd.id)).toEqual(usd);
  expect(await db.pots.get("p")).toEqual(pot);
});
it("aborts a debit if the destination overflows or the ledger write fails", async () => {
  const a = await db.createAccount(card, "CNY", 200);
  const b = await db.createAccount(
    { ...card, id: "big", isDefault: false },
    "CNY",
    Number.MAX_SAFE_INTEGER,
  );
  await expect(
    db.transfer({
      id: "t",
      fromId: a.id,
      toId: b.id,
      amount: 100,
      received: 100,
    }),
  ).rejects.toThrow();
  expect(await db.transfers.count()).toBe(0);
  const fail = () => {
    throw Error("write failed");
  };
  db.items.hook("creating", fail);
  try {
    await expect(db.saveItem({ ...item, potBalanceId: a.id })).rejects.toThrow(
      "write failed",
    );
  } finally {
    db.items.hook("creating").unsubscribe(fail);
  }
  expect((await db.potBalances.get(a.id))?.balanceCents).toBe(200);
});

// This prebuild predates the gift schema. Exercise the payment transaction
// directly until gift creation can go through Library.saveItem after rebase.
class PaymentFixture extends Library {
  post(old?: typeof item, next?: typeof item) {
    return this.transaction("rw", this.itemWriteTables, () =>
      this.applyPayment(old, next),
    );
  }
}

it("ignores unbound, dangling and priced gifts on create, delete and undo", async () => {
  const tx = new PaymentFixture(db.name);
  try {
    const gift = { ...item, isReceivedGift: true, currentPrice: 999 };
    await tx.post(undefined, gift);
    expect(await db.accounts.count()).toBe(0);
    const slot = await db.createAccount(card, "CNY", 300);
    for (const potBalanceId of [slot.id, "missing"]) {
      const row = { ...gift, potBalanceId };
      await tx.post(undefined, row);
      expect(await db.potBalances.get(slot.id)).toEqual(slot);
      await db.items.put(row);
      await db.removeItem(row.id);
      expect(await db.potBalances.get(slot.id)).toEqual(slot);
      await tx.post(undefined, row);
      expect(await db.potBalances.get(slot.id)).toEqual(slot);
    }
  } finally {
    tx.close();
  }
});

it("refunds only a prior purchase and charges the new binding once after a gift", async () => {
  const tx = new PaymentFixture(db.name);
  try {
    const a = await db.createAccount(card, "CNY", 300);
    const b = await db.createAccount(
      { ...card, id: "other", isDefault: false },
      "CNY",
      500,
    );
    const paid = { ...item, potBalanceId: a.id };
    const gift = { ...paid, isReceivedGift: true, purchasePrice: 222 };
    await db.saveItem(paid);
    expect((await db.potBalances.get(a.id))?.balanceCents).toBe(199);
    await tx.post(paid, gift);
    await tx.post(gift, gift);
    expect((await db.potBalances.get(a.id))?.balanceCents).toBe(300);
    await db.items.put(gift);
    const next = { ...item, purchasePrice: 75, potBalanceId: b.id };
    await Promise.all([db.saveItem(next), db.saveItem(next)]);
    expect((await db.potBalances.get(a.id))?.balanceCents).toBe(300);
    expect((await db.potBalances.get(b.id))?.balanceCents).toBe(425);
  } finally {
    tx.close();
  }
});
