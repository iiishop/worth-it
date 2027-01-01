import "fake-indexeddb/auto";
import { startDraft, validate } from "../src/pages/workflow";
import { learnedCategory } from "../src/data/categoryStats";
import Dexie from "dexie";
import { it, expect, afterEach, beforeEach } from "vitest";
import { Library } from "../src/data/library";
import { cost, localDay, summary } from "../src/domain/cost";
import * as costs from "../src/domain/cost";
import {
  computePortfolioValuation,
  computeItemValuation,
} from "../src/domain/valuation";
import { item } from "./item";
let db: Library;
beforeEach(() => {
  db = new Library("consumption");
});
afterEach(async () => {
  await db.delete();
});
const pack = {
  ...item,
  itemKind: "consumable" as const,
  quantity: "3盒",
  tags: ["牛奶"],
  ownerId: "partner",
  imageDataUrl: "data:image/png;base64,YQ==",
  purchasePrice: 300,
};
const meal = {
  ...item,
  id: "meal",
  itemKind: "instant" as const,
  quickPreset: "lunch" as const,
  occurredTime: "12:30",
};
const today = "2024-03-01";
it("upgrades v2 records without changing owner and tags", async () => {
  const old = new Dexie(db.name);
  old.version(2).stores({
    items: "id,categoryId,purchaseDate,status,updatedAt,ownerId,*tags",
    categories: "id,&name,order",
    settings: "",
    owners: "id,&name,order",
    tagAffinity: "[key+tag],key",
  });
  const { itemKind, isReceivedGift, ...legacy } = pack;
  const { quantity, ...row } = legacy;
  await old.table("items").add(row);
  old.close();
  await db.open();
  expect(await db.items.get(item.id)).toEqual({
    ...row,
    itemKind: "durable",
    isReceivedGift: false,
  });
});
it("imports v3 and rejects corrupt v4 without changing stored rows", async () => {
  await db.initialize();
  const {
    accounts,
    pots,
    potBalances,
    transfers,
    adjustments,
    pools,
    engine,
    cashFlows,
    holdings,
    netWorthSnapshots,
    fxCache,
    ...snapshot
  } = JSON.parse(await db.exportBackup());
  snapshot.version = 4;
  const { itemKind, isReceivedGift, ...legacy } = item;
  await db.importBackup(
    JSON.stringify({ ...snapshot, version: 3, items: [legacy] }),
  );
  expect((await db.items.get(item.id))?.itemKind).toBe("durable");
  for (const bad of [
    { ...meal, occurredTime: "24:00" },
    { ...meal, quantity: "2杯" },
    { ...pack, status: "finished" },
    { ...pack, status: "sold", soldDate: today },
    { ...pack, finishedDate: today },
    { ...item, quickPreset: "other" },
  ]) {
    await expect(
      db.importBackup(JSON.stringify({ ...snapshot, items: [bad] })),
    ).rejects.toThrow();
    expect(await db.items.toArray()).toEqual([item]);
  }
});
it("freezes once and serializes competing reorders across connections", async () => {
  await db.initialize();
  await db.saveItem(pack);
  const other = new Library(db.name);
  await other.open();
  try {
    await expect(
      db.markConsumableFinished(pack.id, "2024-01-01"),
    ).rejects.toThrow();
    const done = await db.markConsumableFinished(pack.id, today);
    expect(cost(done, "2025-01-01")).toMatchObject({ days: 3, daily: 100 });
    await expect(
      other.markConsumableFinished(pack.id, "2024-03-02"),
    ).rejects.toThrow();
    const [a, b] = await Promise.all(
      [db, other].map((d) =>
        d.reorderConsumable(pack.id, { purchasePrice: 400 }),
      ),
    );
    expect(a).toEqual(b);
    expect(a).toMatchObject({
      ...pack,
      id: a.id,
      purchasePrice: 400,
      createdAt: a.createdAt,
      updatedAt: a.updatedAt,
      purchaseDate: localDay(new Date()),
    });
    expect(a.id).not.toBe(pack.id);
    expect(await db.items.count()).toBe(2);
    await db.saveItem(meal);
    const json = await db.exportBackup();
    expect(JSON.parse(json).version).toBe(9);
    await db.removeItem(meal.id);
    await db.importBackup(json);
    expect(await db.items.get(meal.id)).toEqual(meal);
    expect(await db.reorderConsumable(pack.id, { purchasePrice: 400 })).toEqual(
      a,
    );
  } finally {
    other.close();
  }
});
it("keeps valuation and good-item rankings durable only", () => {
  expect(cost(meal, today)).toEqual({ days: 0, daily: 0, net: 101 });
  expect(computeItemValuation({ ...meal, currentPrice: 10 }, today)).toBeNull();
  expect(
    computePortfolioValuation([pack, meal, item], today).totalActiveCount,
  ).toBe(1);
  expect(summary([pack, meal, item], today).expensive).toEqual([item.id]);
});
it("prorates only overlapping days and never counts a duplicate or sold item", () => {
  const done = { ...pack, status: "finished" as const, finishedDate: today };
  const sold = {
    ...item,
    id: "sold",
    status: "sold" as const,
    soldDate: today,
    resalePrice: 1000,
  };
  expect(
    costs.computeDailyLivingCost(
      [done, done, sold, { ...meal, purchaseDate: today }],
      2,
      today,
    ),
  ).toMatchObject({
    consumableDailyCents: 100,
    instantDailyCents: 51,
    durableDailyCents: 0,
    totalDailyLivingCents: 151,
  });
});
it("groups descending ledger entries and scopes spending to civil periods", () => {
  const rows = [
    meal,
    { ...meal, id: "late", purchaseDate: today, occurredTime: "19:00" },
    { ...meal, id: "early", purchaseDate: today, occurredTime: undefined },
    pack,
  ];
  const ledger = costs.instantLedger(rows);
  expect(
    ledger.map((day) => [
      day.date,
      day.subtotalCents,
      day.items.map((i) => i.id),
    ]),
  ).toEqual([
    [today, 202, ["late", "early"]],
    [item.purchaseDate, 101, ["meal"]],
  ]);
  expect(costs.spendingSummary(rows, today, { range: "month" })).toMatchObject({
    totalCents: 202,
    days: [{ date: today, amount: 202 }],
  });
  expect(
    costs.spendingSummary(rows, today, {
      range: "year",
      ownerId: "partner",
      tag: "牛奶",
    }),
  ).toMatchObject({
    totalCents: 300,
    months: [{ month: "2024-02", amount: 300 }],
  });
  expect(
    costs.spendingSummary(rows, today, {
      range: "30d",
      ownerId: "self",
      tag: "牛奶",
    }).totalCents,
  ).toBe(0);
  expect(costs.spendingSummary(rows, today).totalCents).toBe(603);
});
it("handles empty, single day, expired, active and partial windows", () => {
  const compute = costs.computeDailyLivingCost;
  expect(compute([], 30, today).totalDailyLivingCents).toBe(0);
  expect(() => compute([], 0, today)).toThrow();
  expect(
    compute([{ ...meal, purchaseDate: today }], 30, today).instantDailyCents,
  ).toBe(101);
  const expired = {
    ...pack,
    status: "finished" as const,
    finishedDate: "2024-02-29",
  };
  expect(compute([expired], 1, today).consumableDailyCents).toBe(0);
  expect(compute([expired], 2, today).consumableDailyCents).toBe(75);
  const result = compute(
    [
      item,
      { ...pack, id: "active" },
      meal,
      { ...meal, id: "future", purchaseDate: "2025-01-01" },
    ],
    30,
    today,
  );
  expect(result).toMatchObject({
    durableDailyCents: 51,
    consumableDailyCents: 100,
    instantDailyCents: 34,
  });
  expect(Object.values(result.basisPoints).reduce((n, v) => n + v, 0)).toBe(
    10000,
  );
  expect(
    compute([pack, meal], 30, today, { ownerId: "self" }).consumableDailyCents,
  ).toBe(0);
  expect(
    compute([pack, meal], 30, today, { tag: "牛奶" }).instantDailyCents,
  ).toBe(0);
});
it("derives finished cycles by name or first tag, counting each batch once", () => {
  const done = { ...pack, status: "finished" as const, finishedDate: today };
  const second = {
    ...done,
    id: "b",
    name: "其他",
    finishedDate: item.purchaseDate,
  };
  const third = { ...done, id: "c", tags: [] };
  expect(
    costs.averageConsumptionDays([done, done, second, third, meal, pack], pack),
  ).toBe(7 / 3);
  expect(costs.averageConsumptionDays([], pack)).toBeNull();
});
it("orders ties by creation and ignores earlier instant spending", () => {
  const rows = [
    { ...meal, occurredTime: undefined },
    { ...meal, id: "later", createdAt: 2, occurredTime: undefined },
    { ...meal, id: "third" },
  ];
  expect(costs.instantLedger(rows)[0].items.map((i) => i.id)).toEqual([
    "third",
    "later",
    "meal",
  ]);
  expect(costs.computeDailyLivingCost(rows, 1, today).instantDailyCents).toBe(
    0,
  );
});
it("rounds fractional batches only after combining the exact window shares", () => {
  const batch = { ...pack, purchasePrice: 11, purchaseDate: "2024-02-09" };
  expect(
    costs.computeDailyLivingCost([batch], 15, today).consumableDailyCents,
  ).toBe(1);
  const third = { ...pack, purchasePrice: 1 };
  const sixth = {
    ...pack,
    id: "second",
    purchasePrice: 1,
    purchaseDate: "2024-02-25",
  };
  expect(
    costs.computeDailyLivingCost([third, sixth], 1, today).consumableDailyCents,
  ).toBe(1);
});
it("rolls back failed reorders together with affinity and rejects conflicting retries", async () => {
  await db.initialize();
  await db.saveItem(pack);
  const before = await db.tagAffinity.toArray();
  const fail = () => {
    throw Error("write failed");
  };
  db.items.hook("creating", fail);
  try {
    await expect(db.reorderConsumable(pack.id)).rejects.toThrow("write failed");
  } finally {
    db.items.hook("creating").unsubscribe(fail);
  }
  expect(await db.tagAffinity.toArray()).toEqual(before);
  expect(await db.items.count()).toBe(1);
  const next = await db.reorderConsumable(pack.id);
  await expect(
    db.reorderConsumable(pack.id, { quantity: "9盒" }),
  ).rejects.toThrow("已复购");
  expect((await db.items.get(next.id))?.quantity).toBe(pack.quantity);
  const snapshot = JSON.parse(await db.exportBackup());
  snapshot.items.push({ ...next, id: "duplicate" });
  expect(() => db.previewBackup(JSON.stringify(snapshot))).toThrow();
});

const gift = {
  ...item,
  id: "gift",
  purchasePrice: 0,
  currentPrice: 189900,
  isReceivedGift: true,
  giftFrom: "家人",
};
it("keeps received gifts distinct from legacy free purchases across edits and backups", async () => {
  await db.initialize();
  await db.saveItem(gift);
  const edited = validate(
    { ...startDraft(today, gift), name: "礼物" },
    today,
  ).item;
  expect(edited).toMatchObject({
    ...gift,
    name: "礼物",
    updatedAt: edited.updatedAt,
  });
  await db.saveItem(edited);
  const json = await db.exportBackup();
  await db.removeItem(gift.id);
  await db.importBackup(json);
  expect(await db.items.get(gift.id)).toEqual(edited);
  await expect(db.saveItem({ ...gift, purchasePrice: 1 })).rejects.toThrow();
  const {
    accounts,
    pots,
    potBalances,
    transfers,
    adjustments,
    pools,
    engine,
    cashFlows,
    holdings,
    netWorthSnapshots,
    fxCache,
    ...snapshot
  } = JSON.parse(json);
  const { itemKind, isReceivedGift, giftFrom, ...legacy } = gift;
  await db.importBackup(
    JSON.stringify({ ...snapshot, version: 3, items: [legacy] }),
  );
  const free = await db.items.get(gift.id);
  expect(free?.isReceivedGift).toBe(false);
  expect(
    computePortfolioValuation([free!], today, "premium").mostValueRetainingTop,
  ).toHaveLength(1);
});
it("includes gift market value without fabricating a premium or changing the spending window", () => {
  const paid = { ...item, purchasePrice: 10000, currentPrice: 8000 };
  expect(cost(gift, today)).toEqual({ days: 2, daily: 0, net: 0 });
  expect(computeItemValuation(gift, today)).toBeNull();
  for (const sort of ["premium", "retention"] as const) {
    const portfolio = computePortfolioValuation([paid, gift], today, sort);
    expect(portfolio).toMatchObject({
      totalCurrentMarketCents: 197900,
      overallRetentionRate: 80,
      totalDeltaCents: -2000,
      pricedActiveCount: 2,
    });
    expect(portfolio.mostValueRetainingTop.map((r) => r.id)).toEqual([paid.id]);
    expect(computePortfolioValuation([gift], today, sort)).toMatchObject({
      totalCurrentMarketCents: 189900,
      overallRetentionRate: null,
      totalDeltaCents: 0,
      mostValueRetainingTop: [],
    });
  }
  const lunch = { ...meal, purchaseDate: today };
  expect(costs.computeDailyLivingCost([gift, lunch], 30, today)).toEqual(
    costs.computeDailyLivingCost([lunch], 30, today),
  );
  expect(costs.spendingSummary([gift, lunch], today)).toEqual(
    costs.spendingSummary([lunch], today),
  );
});
it("includes only active daily costs but all historical cash amounts", () => {
  const sold = {
    ...item,
    id: "s",
    status: "sold" as const,
    soldDate: today,
    resalePrice: 51,
    tags: ["历史"],
  };
  const retired = {
    ...item,
    id: "r",
    status: "retired" as const,
    retiredDate: today,
    tags: ["历史"],
  };
  const rows = [item, sold, retired];
  expect(summary(rows, today)).toMatchObject({
    investment: 303,
    resale: 51,
    net: 252,
    daily: 51,
  });
  expect(summary(rows, today, { tag: "历史" })).toMatchObject({
    investment: 202,
    resale: 51,
    net: 151,
    daily: 0,
  });
  expect(cost(sold, "2025-01-01").daily).toBe(25);
  expect(cost(retired, "2025-01-01").daily).toBe(51);
});
it("migrates a populated v3 custom category and rebuilds both caches on repeated imports", async () => {
  const old = new Dexie(db.name);
  old.version(3).stores({
    items: "id,categoryId,purchaseDate,status,updatedAt,ownerId,*tags",
    categories: "id,&name,order",
    settings: "",
    owners: "id,&name,order",
    tagAffinity: "[key+tag],key",
    categoryAffinity: "[key+categoryId],key",
  });
  const { itemKind, isReceivedGift, ...legacy } = item;
  const row = {
    ...legacy,
    categoryId: "custom",
    name: "合成相机",
    objectClass: "相机",
    tags: ["摄影"],
  };
  const category = {
    id: "custom",
    name: "旅行",
    order: 7,
    icon: "star",
    color: "red",
    builtin: false,
  };
  await old.table("owners").add({
    id: "self",
    name: "我的",
    icon: "user",
    colorToken: "warm",
    isBuiltIn: true,
    order: 0,
  });
  await old.table("categories").add(category);
  await old.table("items").add(row);
  const aff = { key: "object:相机", categoryId: "custom", count: 1 };
  await old.table("categoryAffinity").add(aff);
  await old
    .table("tagAffinity")
    .add({ key: "category:custom", tag: "摄影", count: 1 });
  old.close();
  await db.initialize();
  expect(db.verno).toBe(9);
  expect(await db.items.get(item.id)).toMatchObject({
    ...row,
    itemKind: "durable",
  });
  expect(await db.categoryAffinity.toArray()).toEqual([aff]);
  expect(await db.tagAffinity.count()).toBe(1);
  const {
    accounts,
    pots,
    potBalances,
    transfers,
    adjustments,
    pools,
    engine,
    cashFlows,
    holdings,
    netWorthSnapshots,
    fxCache,
    ...snapshot
  } = JSON.parse(await db.exportBackup());
  for (const categoryAffinity of [[aff], undefined]) {
    const json = JSON.stringify({
      ...snapshot,
      version: 3,
      items: [row],
      categoryAffinity,
    });
    await db.importBackup(json);
    await db.importBackup(json);
    expect(await learnedCategory(db.categoryAffinity, { name: row.name })).toBe(
      "custom",
    );
    expect(
      (await db.categoryAffinity.toArray()).every((r) => r.count === 1),
    ).toBe(true);
    expect((await db.tagAffinity.toArray()).every((r) => r.count === 1)).toBe(
      true,
    );
  }
  const source = { ...row, itemKind: "consumable" as const };
  await db.saveItem(source);
  await db.reorderConsumable(row.id);
  await db.reorderConsumable(row.id);
  const counts = await db.categoryAffinity.toArray();
  expect(counts.every((r) => r.count === 2)).toBe(true);
  const backup = await db.exportBackup();
  const fail = () => {
    throw Error("late failure");
  };
  db.tagAffinity.hook("creating", fail);
  try {
    await expect(db.importBackup(backup)).rejects.toThrow("late failure");
  } finally {
    db.tagAffinity.hook("creating").unsubscribe(fail);
  }
  expect(await db.categoryAffinity.toArray()).toEqual(counts);
  expect(await db.items.count()).toBe(2);
});

it("round-trips a received gift without creating purchase cost or income", async () => {
  await db.initialize();
  const received = "2023-11-22";
  const draft = {
    ...startDraft(today),
    name: "城市头戴耳机",
    date: received,
    paid: "369",
    gift: true,
    from: " 小橙 ",
    occasion: " 生日 ",
    current: "2000",
  };
  const result = validate(draft, today);
  expect(result.errors).toEqual({});
  await db.saveItem(result.item);
  const json = await db.exportBackup();
  await db.removeItem(result.item.id);
  await db.importBackup(json);
  const stored = (await db.items.get(result.item.id))!;
  expect(stored).toMatchObject({
    purchasePrice: 0,
    currentPrice: 200000,
    giftFrom: "小橙",
    giftOccasion: "生日",
    isReceivedGift: true,
  });
  expect(cost(stored, today)).toEqual({ days: 100, daily: 0, net: 0 });
  expect(costs.spendingSummary([stored], today)).toEqual(
    costs.spendingSummary([], today),
  );
  expect(await db.cashFlows.count()).toBe(0);
  expect(startDraft(today, stored)).toMatchObject({
    from: "小橙",
    occasion: "生日",
    current: "2000.00",
  });
  const purchased = validate(
    { ...draft, gift: false, ownerId: "partner" },
    today,
  ).item;
  expect(purchased.purchasePrice).toBe(36900);
  expect(purchased.ownerId).toBe("partner");
  expect(purchased.giftOccasion).toBeUndefined();
  expect(purchased.giftFrom).toBeUndefined();
  const empty = validate(
    { ...draft, from: "", occasion: "", current: "" },
    today,
  );
  expect(empty.errors).toEqual({});
  expect(empty.item.currentPrice).toBeUndefined();
  expect(empty.item.giftOccasion).toBeUndefined();
  expect(empty.item.giftFrom).toBeUndefined();
});
