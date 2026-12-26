import "fake-indexeddb/auto";
import { commit, startDraft, validate } from "../src/pages/workflow";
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
    return this.transaction("rw", this.itemWriteTables, async () =>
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

const sold = {
  ...item,
  status: "sold",
  soldDate: "2024-03-01",
  currency: "GBP",
  resalePrice: 80,
} as const;

it("posts resale only to the selected pot, switches currency and reverses exactly once", async () => {
  const payer = await db.createAccount(card, "GBP", 500);
  const wrong = await db.addCurrency(payer.potId, "USD", 40);
  const receiver = await db.createAccount(
    { ...card, id: "receiver", isDefault: false },
    "USD",
    10,
  );
  const gbp = await db.addCurrency(receiver.potId, "GBP", 20);
  const row = {
    ...sold,
    potBalanceId: payer.id,
    resaleCurrency: "USD",
    resalePotId: receiver.potId,
  } as const;
  const balances = async () =>
    (
      await db.potBalances.bulkGet([payer.id, wrong.id, receiver.id, gbp.id])
    ).map((b) => b?.balanceCents);
  await Promise.all([db.saveItem(row), db.saveItem(row)]);
  expect(await balances()).toEqual([399, 40, 90, 20]);
  const changed = { ...row, resaleCurrency: undefined, resalePrice: 65 };
  await db.saveItem(changed);
  await db.saveItem(changed);
  expect(await balances()).toEqual([399, 40, 10, 85]);
  await db.importBackup(await db.exportBackup());
  expect(await balances()).toEqual([399, 40, 10, 85]);
  await Promise.all([db.removeItem(row.id), db.removeItem(row.id)]);
  expect(await balances()).toEqual([500, 40, 10, 20]);
  await Promise.all([db.saveItem(changed), db.saveItem(changed)]);
  expect(await balances()).toEqual([399, 40, 10, 85]);
});

it("rejects a missing receiving currency and rolls back both legs on failed credit", async () => {
  const payer = await db.createAccount(card, "GBP", 500);
  const other = await db.addCurrency(payer.potId, "USD", 0);
  const receiver = await db.createAccount(
    { ...card, id: "r", isDefault: false },
    "GBP",
    10,
  );
  const row = { ...sold, potBalanceId: payer.id, resalePotId: receiver.potId };
  await db.saveItem(row);
  const change = { ...row, purchasePrice: 125, resaleCurrency: "USD" } as const;
  await expect(db.saveItem(change)).rejects.toThrow("收款");
  expect(await db.potBalances.get(other.id)).toEqual(other);
  const full = await db.addCurrency(
    receiver.potId,
    "USD",
    Number.MAX_SAFE_INTEGER,
  );
  await expect(db.saveItem(change)).rejects.toThrow("超出范围");
  expect(await db.potBalances.get(full.id)).toEqual(full);
  expect((await db.potBalances.get(receiver.id))?.balanceCents).toBe(90);
  expect((await db.potBalances.get(payer.id))?.balanceCents).toBe(399);
  expect(await db.items.get(row.id)).toEqual(row);
  const backup = JSON.parse(await db.exportBackup());
  backup.items[0].resaleCurrency = "JPY";
  await expect(db.importBackup(JSON.stringify(backup))).rejects.toThrow();
});

it("keeps unlinked sales off the wallet and nets a shared slot on undo", async () => {
  const slot = await db.createAccount(card, "CNY", 120);
  const row = {
    ...item,
    status: "sold",
    soldDate: sold.soldDate,
    potBalanceId: slot.id,
    resalePrice: 150,
  } as const;
  await db.saveItem(row);
  expect((await db.potBalances.get(slot.id))?.balanceCents).toBe(19);
  const linked = { ...row, resalePotId: slot.potId };
  await db.saveItem(linked);
  expect((await db.potBalances.get(slot.id))?.balanceCents).toBe(169);
  await db.saveItem({ ...linked, resalePrice: undefined });
  expect((await db.potBalances.get(slot.id))?.balanceCents).toBe(19);
  await db.saveItem(linked);
  await db.removeItem(row.id);
  expect((await db.potBalances.get(slot.id))?.balanceCents).toBe(120);
});

it("preserves resale binding through a note edit and workflow delete/undo", async () => {
  const receiver = await db.createAccount(card, "USD", 0);
  const row = {
    ...sold,
    resaleCurrency: "USD",
    resalePotId: receiver.potId,
  } as const;
  await commit(db, undefined, row);
  const today = "2024-03-02";
  const edited = validate({ ...startDraft(today, row), note: "备注" }, today);
  expect(edited.errors).toEqual({});
  expect(edited.item.updatedAt).toBeGreaterThan(row.updatedAt);
  expect(edited.item).toMatchObject({
    ...row,
    note: "备注",
    updatedAt: edited.item.updatedAt,
  });
  const before = await db.potBalances.get(receiver.id);
  await commit(db, row, edited.item);
  expect(await db.potBalances.get(receiver.id)).toEqual(before);
  await commit(db, edited.item, undefined);
  expect((await db.potBalances.get(receiver.id))?.balanceCents).toBe(0);
  await commit(db, undefined, edited.item);
  expect((await db.potBalances.get(receiver.id))?.balanceCents).toBe(80);
});
