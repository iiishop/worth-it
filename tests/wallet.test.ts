import { scanDue, reverseCharge } from "../src/data/posting";
import { initialPlan, savePlan } from "../src/pages/pay/plan";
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
it("exports v9 and restores old snapshots without replay", async () => {
  const raw = JSON.parse(await db.exportBackup());
  expect(raw.version).toBe(9);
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

it("ignores unbound, dangling and priced gifts on create, delete and undo", async () => {
  const gift = {
    ...item,
    isReceivedGift: true,
    purchasePrice: 0,
    currentPrice: 999,
  };
  await db.saveItem(gift);
  expect(await db.accounts.count()).toBe(0);
  const slot = await db.createAccount(card, "CNY", 300);
  for (const potBalanceId of [slot.id, "missing"]) {
    const row = { ...gift, potBalanceId };
    await db.saveItem(row);
    expect(await db.potBalances.get(slot.id)).toEqual(slot);
    await db.importBackup(await db.exportBackup());
    await db.removeItem(row.id);
    expect(await db.potBalances.get(slot.id)).toEqual(slot);
    await db.saveItem(row);
    expect(await db.potBalances.get(slot.id)).toEqual(slot);
  }
});

it("refunds only a prior purchase and charges the new binding once after a gift", async () => {
  const a = await db.createAccount(card, "CNY", 300);
  const b = await db.createAccount(
    { ...card, id: "other", isDefault: false },
    "CNY",
    500,
  );
  const paid = { ...item, potBalanceId: a.id };
  const gift = {
    ...paid,
    isReceivedGift: true,
    purchasePrice: 0,
    currentPrice: 222,
  };
  await db.saveItem(paid);
  expect((await db.potBalances.get(a.id))?.balanceCents).toBe(199);
  await commit(db, paid, gift);
  await db.saveItem(gift);
  expect((await db.potBalances.get(a.id))?.balanceCents).toBe(300);
  await db.importBackup(await db.exportBackup());
  const next = { ...item, purchasePrice: 75, potBalanceId: b.id };
  await Promise.all([db.saveItem(next), db.saveItem(next)]);
  expect((await db.potBalances.get(a.id))?.balanceCents).toBe(300);
  expect((await db.potBalances.get(b.id))?.balanceCents).toBe(425);
});

const sold = {
  ...item,
  status: "sold",
  soldDate: "2024-03-01",
  currency: "GBP",
  fxRateToBase: "9",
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
    resaleFxRateToBase: 7,
    resalePotId: receiver.potId,
  } as const;
  const balances = async () =>
    (
      await db.potBalances.bulkGet([payer.id, wrong.id, receiver.id, gbp.id])
    ).map((b) => b?.balanceCents);
  await Promise.all([db.saveItem(row), db.saveItem(row)]);
  expect(await balances()).toEqual([399, 40, 90, 20]);
  const changed = {
    ...row,
    resaleCurrency: undefined,
    resaleFxRateToBase: undefined,
    resalePrice: 65,
  };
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
  const change = {
    ...row,
    purchasePrice: 125,
    resaleCurrency: "USD",
    resaleFxRateToBase: 7,
  } as const;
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
    resaleFxRateToBase: 7,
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

const date = "2025-01-01";
it("settles only my share and confirmed salary, reverses once and restores without replay", async () => {
  const a = await db.createAccount(card, "CNY", 1000);
  await savePlan(db, undefined, {
    ...initialPlan(),
    autoPost: true,
    potBalanceId: a.id,
  });
  await db.payRuns.add({ id: "p", date, net: 2100, fund: 50, confirmed: true });
  await db.charges.add({
    id: "c",
    ownerId: "self",
    name: "订阅",
    amountMinor: 201,
    currency: "CNY",
    shareBps: 5000,
    firstDue: date,
    endInclusive: date,
    unit: "month",
    active: true,
    autoPost: true,
    skip: [],
    potBalanceId: a.id,
  });
  const scans = await Promise.all([scanDue(db, date), scanDue(db, date)]);
  const [key] = scans.flatMap((s) => s.chargeKeys);
  expect((await db.potBalances.get(a.id))?.balanceCents).toBe(2999);
  const masked = JSON.parse(await db.exportBackup());
  expect(masked.potBalances).toEqual([]);
  expect(JSON.stringify(masked)).not.toContain(a.id);
  const full = await db.exportBackup(true);
  await db.importBackup(full);
  expect((await scanDue(db, date)).added).toBe(0);
  await Promise.all([reverseCharge(db, key), reverseCharge(db, key)]);
  expect((await db.potBalances.get(a.id))?.balanceCents).toBe(3100);
  await db.importBackup(await db.exportBackup(true));
  expect((await db.captureNetWorth(date)).cashFlowNetCents).toBe(3100);
  await db.importBackup(JSON.stringify(masked));
  expect(await db.accounts.count()).toBe(0);
});
it("moves manual flow between slots, rolls back insufficient edits and undoes once", async () => {
  const a = await db.createAccount(card, "CNY", 200);
  const b = await db.createAccount(
    { ...card, id: "b", isDefault: false },
    "CNY",
    0,
  );
  const f = {
    id: "f",
    ownerId: "self",
    tags: [],
    direction: "income",
    category: "other_in",
    amountCents: 150,
    date,
    potBalanceId: a.id,
  } as const;
  const row = { ...f, tags: [] };
  await db.saveCashFlow(row);
  await db.saveCashFlow({ ...row, potBalanceId: b.id });
  expect((await db.potBalances.get(a.id))?.balanceCents).toBe(200);
  expect((await db.potBalances.get(b.id))?.balanceCents).toBe(150);
  await expect(
    db.saveCashFlow({
      ...row,
      direction: "non_living_outflow",
      category: "loss_damage",
      amountCents: 300,
    }),
  ).rejects.toThrow();
  expect((await db.potBalances.get(b.id))?.balanceCents).toBe(150);
  await db.removeCashFlow(row.id);
  await db.removeCashFlow(row.id);
  expect((await db.potBalances.get(b.id))?.balanceCents).toBe(0);
});
it("sells a received gift in whole yen without a second credit from the linked flow", async () => {
  const a = await db.createAccount(card, "JPY", 0);
  const gift = {
    ...sold,
    isReceivedGift: true,
    purchasePrice: 0,
    potBalanceId: "gone",
    resaleCurrency: "JPY",
    resaleFxRateToBase: 0.05,
    resalePotId: a.potId,
    resalePrice: 125,
  } as const;
  await db.saveItem(gift);
  expect((await db.cashFlows.toArray())[0].amountCents).toBe(125);
  await db.importBackup(await db.exportBackup());
  expect((await db.potBalances.get(a.id))?.balanceCents).toBe(125);
  await db.saveItem({ ...gift, resalePotId: undefined });
  expect((await db.potBalances.get(a.id))?.balanceCents).toBe(0);
});
it("retries unpaid periods without blocking startup or fabricating a receipt", async () => {
  const a = await db.createAccount(card, "CNY", 0);
  await db.charges.add({
    id: "rent",
    name: "租金",
    ownerId: "self",
    unit: "month",
    currency: "CNY",
    firstDue: date,
    endInclusive: date,
    skip: [],
    shareBps: 10000,
    amountMinor: 90,
    autoPost: true,
    active: true,
    potBalanceId: a.id,
  });
  expect((await db.initializeWithReport()).pending).toHaveLength(1);
  expect(await db.postings.count()).toBe(0);
  expect(await db.cashFlows.count()).toBe(0);
  await db.reconcileBalance(a.id, 100);
  expect((await db.initializeWithReport()).added).toBe(1);
  expect((await db.potBalances.get(a.id))?.balanceCents).toBe(10);
});
it("books the implicit fee only once, keeps principal and adjustments out of the ledger", async () => {
  const a = await db.createAccount(card, "CNY", 500000);
  const b = await db.createAccount(
    { ...card, id: "b", isDefault: false },
    "CNY",
    0,
  );
  const t = {
    id: "fee",
    fromId: a.id,
    toId: b.id,
    amount: 500000,
    received: 499500,
  };
  await expect(
    db.transfer({ ...t, feeCurrency: "USD" } as typeof t),
  ).rejects.toThrow();
  await Promise.all([db.transfer(t), db.transfer(t)]);
  const flows = await db.cashFlows.toArray();
  expect(flows).toMatchObject([
    { direction: "non_living_outflow", amountCents: 500 },
  ]);
  expect((await db.captureNetWorth(date)).cashFlowNetCents).toBe(499500);
  await db.importBackup(await db.exportBackup());
  await db.reverseMovement(t.id);
  expect(await db.cashFlows.count()).toBe(0);
  expect((await db.potBalances.get(a.id))?.balanceCents).toBe(500000);
});
it("upgrades a v6 engine and restores its linked ledger without replay", async () => {
  const { accounts, pots, potBalances, transfers, adjustments, pools, ...v6 } =
    JSON.parse(await db.exportBackup());
  v6.version = 6;
  v6.engine.containsSalary = true;
  v6.engine.payRuns.push({ id: "pay", net: 123, date, confirmed: true });
  await db.importBackup(JSON.stringify(v6));
  await scanDue(db, date);
  const full = await db.exportBackup(true);
  await db.importBackup(full);
  expect((await scanDue(db, date)).added).toBe(0);
  expect(await db.cashFlows.count()).toBe(1);
});
it("supports a same-slot gift transition, rollback and real workflow undo", async () => {
  const a = await db.createAccount(card, "GBP", 200);
  const paid = {
    ...item,
    currency: "GBP",
    fxRateToBase: "9",
    potBalanceId: a.id,
  } as const;
  const gift = {
    ...paid,
    purchasePrice: 0,
    isReceivedGift: true,
    currentPrice: 12345,
  };
  await commit(db, undefined, paid);
  await commit(db, paid, gift);
  await expect(
    commit(db, gift, { ...paid, purchasePrice: 201 }),
  ).rejects.toThrow();
  expect(await db.items.get(gift.id)).toEqual(gift);
  await commit(db, gift, undefined);
  await commit(db, undefined, gift);
  expect((await db.potBalances.get(a.id))?.balanceCents).toBe(200);
  await commit(db, gift, paid);
  expect((await db.potBalances.get(a.id))?.balanceCents).toBe(99);
});
it("keeps an active charge pending until a valid balance is available", async () => {
  const a = await db.createAccount(card, "CNY", 0);
  await db.charges.add({
    id: "c",
    name: "测试",
    ownerId: "self",
    currency: "CNY",
    firstDue: date,
    unit: "month",
    amountMinor: 10,
    shareBps: 10000,
    active: true,
    autoPost: true,
    skip: [],
    potBalanceId: a.id,
  });
  expect((await scanDue(db, date)).missingToday).toBe(true);
  expect(await db.postings.count()).toBe(0);
});
it("uses wallet FX only once and preserves booked amounts through base changes", async () => {
  const { planBase } = await import("../src/services/exchange");
  const a = await db.createAccount(card, "GBP", 501);
  await db.fxCache.add({
    currency: "GBP",
    baseCurrency: "CNY",
    rateToBase: "9",
    date,
    checkedOn: date,
  });
  await db.saveItem({
    ...item,
    potBalanceId: a.id,
    currency: "GBP",
    fxRateToBase: "8",
  });
  expect((await db.captureNetWorth(date)).cashFlowNetCents).toBe(3600);
  await (await planBase(db, "GBP")).apply();
  expect((await db.captureNetWorth("2025-01-02")).cashFlowNetCents).toBe(400);
  expect((await db.netWorthSnapshots.get(date))?.cashFlowNetCents).toBe(3600);
});
it("retains the original charge binding after a plan change and across a no-note restore", async () => {
  const slot = await db.createAccount(card, "CNY", 300);
  const other = await db.createAccount(
    { ...card, id: "other", isDefault: false },
    "CNY",
    400,
  );
  await db.charges.add({
    id: "renew",
    name: "测试",
    ownerId: "self",
    currency: "CNY",
    firstDue: date,
    unit: "month",
    amountMinor: 100,
    shareBps: 10000,
    active: true,
    autoPost: true,
    skip: [],
    potBalanceId: slot.id,
  });
  const {
    chargeKeys: [key],
  } = await scanDue(db, date);
  const data = JSON.parse(await db.exportBackup());
  delete data.cashFlows[0].note;
  data.engine.charges[0].potBalanceId = other.id;
  await db.importBackup(JSON.stringify(data));
  await reverseCharge(db, key);
  expect((await db.potBalances.get(slot.id))?.balanceCents).toBe(300);
  expect((await db.potBalances.get(other.id))?.balanceCents).toBe(400);
});

it.each([
  [1, 1],
  [2, 1],
  [1, 2],
  [0, 2],
])(
  "reconciles %i manual credits against %i pay runs without guessing",
  async (manual, runs) => {
    const { id: potBalanceId } = await db.createAccount(card, "CNY", 1000);
    const off = await savePlan(db, undefined, {
      ...initialPlan(),
      autoPost: false,
      potBalanceId,
    });
    for (let i = 0; i < manual; i++)
      await db.saveCashFlow({
        id: "manual" + i,
        ownerId: "self",
        direction: "income",
        category: "salary",
        date,
        amountCents: 2100,
        potBalanceId,
        tags: [],
        note: "已收",
      });
    for (let i = 0; i < runs; i++)
      await db.payRuns.add({ id: "pay" + i, date, net: 2100, confirmed: true });
    await scanDue(db, date);
    await db.importBackup(await db.exportBackup(true));
    await savePlan(db, off, { ...off, autoPost: true });
    await db.initialize();
    const ambiguous = manual > 0 && (manual > 1 || runs > 1);
    const count = manual || runs;
    for (const report of await Promise.all([
      scanDue(db, date),
      scanDue(db, date),
    ])) {
      expect(report.pending).toHaveLength(ambiguous ? runs : 0);
      expect(report.added).toBe(0);
    }
    expect(await db.postings.count()).toBe(ambiguous ? 0 : runs);
    expect(await db.cashFlows.count()).toBe(count);
    if (manual === 1 && runs === 1) {
      const backup = JSON.parse(await db.exportBackup(true));
      expect(backup.engine.postings[0].manualFlowId).toBe("manual0");
      backup.engine.postings[0].manualFlowId = "wrong";
      await expect(db.importBackup(JSON.stringify(backup))).rejects.toThrow();
      await expect(db.removeCashFlow("manual0")).rejects.toThrow();
    }
    if (manual)
      expect(await db.cashFlows.get("manual0")).toMatchObject({ note: "已收" });
    await db.importBackup(await db.exportBackup(true));
    expect((await scanDue(db, date)).added).toBe(0);
    expect((await db.potBalances.get(potBalanceId))?.balanceCents).toBe(
      1000 + count * 2100,
    );
  },
);

it("keeps a v6 manual ID editable even when the matching transfer exists", async () => {
  const { accounts, pots, potBalances, transfers, adjustments, pools, ...v6 } =
    JSON.parse(await db.exportBackup());
  const id = "wallet-fee:legacy";
  v6.version = 6;
  v6.cashFlows = [
    {
      id,
      ownerId: "self",
      tags: [],
      direction: "income",
      category: "other_in",
      date,
      amountCents: 123,
      currency: "CNY",
      baseCurrency: "CNY",
      fxRateToBase: "1",
    },
  ];
  await db.importBackup(JSON.stringify(v6));
  await db.importBackup(await db.exportBackup(true));
  const flow = (await db.cashFlows.get(id))!;
  expect(flow.amountCents).toBe(123);
  const a = await db.createAccount(card, "CNY", 500);
  const b = await db.createAccount(
    { ...card, id: "b", isDefault: false },
    "CNY",
    0,
  );
  await db.transfer({
    id: "legacy",
    fromId: a.id,
    toId: b.id,
    amount: 300,
    received: 295,
  });
  const fee = (await db.cashFlows.toArray()).find((f) => f.id !== id)!;
  await expect(db.removeCashFlow(fee.id)).rejects.toThrow();
  await expect(db.saveCashFlow({ ...flow, id: fee.id })).rejects.toThrow();
  const bad = JSON.parse(await db.exportBackup(true));
  bad.cashFlows.find((f: { id: string }) => f.id === fee.id).amountCents++;
  await expect(db.importBackup(JSON.stringify(bad))).rejects.toThrow();
  bad.cashFlows = [flow];
  await expect(db.importBackup(JSON.stringify(bad))).rejects.toThrow();
  await db.saveCashFlow({ ...flow, amountCents: 124 });
  await db.reverseMovement("legacy");
  expect(await db.cashFlows.toArray()).toEqual([{ ...flow, amountCents: 124 }]);
  await db.removeCashFlow(id);
  expect(await db.cashFlows.count()).toBe(0);
});

it("keeps equal salaries in different slots independent and redacts only actual fees", async () => {
  const a = await db.createAccount(card, "CNY", 1000);
  const b = await db.createAccount(
    { ...card, id: "b", isDefault: false },
    "CNY",
    0,
  );
  await db.saveCashFlow({
    id: "manual",
    ownerId: "self",
    direction: "income",
    category: "salary",
    date,
    amountCents: 2100,
    potBalanceId: a.id,
    tags: [],
  });
  await db.payRuns.add({
    id: "pay",
    date,
    net: 2100,
    confirmed: true,
    potBalanceId: b.id,
  });
  await scanDue(db, date);
  expect((await db.potBalances.get(a.id))?.balanceCents).toBe(3100);
  expect((await db.potBalances.get(b.id))?.balanceCents).toBe(2100);
  await db.saveCashFlow({
    id: "wallet-fee:legacy",
    ownerId: "self",
    direction: "income",
    category: "other_in",
    date,
    amountCents: 123,
    tags: [],
  });
  await db.transfer({
    id: "legacy",
    fromId: a.id,
    toId: b.id,
    amount: 300,
    received: 295,
  });
  expect(JSON.parse(await db.exportBackup()).cashFlows).toMatchObject([
    { id: "wallet-fee:legacy", amountCents: 123 },
  ]);
});

it("confirms one paycheck across concurrent taps, preserving the selected CNY slot after restore", async () => {
  const { recordSalary } = await import("../src/pages/pay/plan");
  const { build, fields } = await import("../src/pages/pay/fields");
  const a = await db.createAccount(card, "CNY", 1200);
  const b = await db.createAccount(
    { ...card, id: "b", isDefault: false },
    "CNY",
    0,
  );
  const profile = await savePlan(
    db,
    undefined,
    build({ ...fields(), potBalanceId: a.id, net: "26" }),
  );
  expect(fields(profile).potBalanceId).toBe(a.id);
  const record = () =>
    recordSalary(
      db,
      profile,
      "2026-02",
      "2026-02-10",
      "2026-02-10",
      2600,
      b.id,
    );
  const outcomes = await Promise.allSettled([record(), record()]);
  expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(1);
  expect(JSON.parse(await db.exportBackup()).potBalances).toEqual([]);
  await db.importBackup(await db.exportBackup(true));
  expect((await db.potBalances.get(b.id))?.balanceCents).toBe(2600);
  expect((await db.potBalances.get(a.id))?.balanceCents).toBe(1200);
  expect(await db.cashFlows.toArray()).toMatchObject([
    { potBalanceId: b.id, amountCents: 2600 },
  ]);
  expect(await db.payRuns.count()).toBe(1);
  expect(await db.postings.count()).toBe(1);
});
it("treats ID, not time or amount, as transfer identity", async () => {
  const a = await db.createAccount(card, "CNY", 10000);
  const b = await db.createAccount(
    { ...card, id: "b", isDefault: false },
    "CNY",
    0,
  );
  const request = {
    id: "first",
    amount: 2600,
    received: 2600,
    fromId: a.id,
    toId: b.id,
  };
  await Promise.all([db.transfer(request), db.transfer(request)]);
  expect((await db.potBalances.get(a.id))?.balanceCents).toBe(7400);
  await db.transfer({ ...request, id: "second" });
  db.close();
  await db.open();
  expect(await db.transfers.count()).toBe(2);
  expect((await db.potBalances.get(b.id))?.balanceCents).toBe(5200);
  expect(await db.cashFlows.count()).toBe(0);
});

it("reopens after interrupted schema reads without replaying wallet debits", async () => {
  const slot = await db.createAccount(card, "CNY", 10000);
  const row = { ...item, purchasePrice: 1800, potBalanceId: slot.id };
  await db.saveItem(row);
  await db.charges.add({
    id: "rent",
    ownerId: "self",
    name: "租金",
    firstDue: "2024-03-01",
    endInclusive: "2024-03-01",
    unit: "month",
    active: true,
    autoPost: true,
    skip: [],
    currency: "CNY",
    amountMinor: 300,
    shareBps: 10000,
    potBalanceId: slot.id,
  });
  const cold = new Library(db.name);
  const original = IDBDatabase.prototype.transaction;
  let interruptions = 0;
  try {
    IDBDatabase.prototype.transaction = function (...args) {
      const tx = original.apply(this, args);
      if (
        this.name === db.name &&
        tx.mode === "readonly" &&
        tx.objectStoreNames.length === this.objectStoreNames.length
      ) {
        interruptions++;
        tx.abort();
      }
      return tx;
    };
    try {
      await expect(cold.initialize()).rejects.toThrow();
      await expect(cold.initialize()).rejects.toThrow();
    } finally {
      IDBDatabase.prototype.transaction = original;
    }
    expect(interruptions).toBe(2);
    expect((await db.potBalances.get(slot.id))?.balanceCents).toBe(8200);
    expect(await db.postings.count()).toBe(0);
    expect((await cold.initializeWithReport()).added).toBe(1);
    expect((await cold.initializeWithReport()).added).toBe(0);
    expect(await cold.items.toArray()).toEqual([row]);
    expect(await cold.cashFlows.count()).toBe(1);
    expect(await cold.postings.count()).toBe(1);
    expect((await cold.potBalances.get(slot.id))?.balanceCents).toBe(7900);
  } finally {
    cold.close();
  }
});
