import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  removeCategoryWithGuard,
  StaleCategoryError,
  summarizeCategoryRemoval,
} from "../src/data/categoryRemoval";
import { Library } from "../src/data/library";
import type { BurnPool } from "../src/domain/burnPool";
import type { CategoryRecord } from "../src/domain/model";
import type { RecurringChargeRecord } from "../src/domain/recurring";
import { item } from "./item";

const traffic: CategoryRecord = {
  id: "cat-traffic",
  name: "合成交通",
  icon: "hobby",
  color: "hobby",
  order: 7,
  builtin: false,
};

const travel: CategoryRecord = {
  id: "cat-travel",
  name: "合成出行",
  icon: "peripheral",
  color: "digital",
  order: 8,
  builtin: false,
};

const sampleCharge: RecurringChargeRecord = {
  id: "charge-pass",
  name: "合成月票",
  ownerId: "self",
  categoryId: traffic.id,
  tags: ["通勤"],
  amountMinor: 4800,
  currency: "CNY",
  shareBps: 10000,
  firstDue: "2027-01-08",
  unit: "month",
  autoPost: false,
  active: true,
  skip: [],
  remindDays: 2,
};

const samplePool: BurnPool = {
  id: "pool-bus",
  name: "合成公交",
  categoryId: traffic.id,
  ownerId: "self",
  status: "active",
  currency: "CNY",
  baseCurrency: "CNY",
  startDate: "2026-12-29",
  opening: { balance: 5000, primaryAmountCents: 5000 },
  topUps: [
    {
      id: "top-1",
      date: "2026-12-29",
      sequence: 0,
      amount: 10000,
      currency: "CNY",
      lockedRate: "1",
      primaryAmountCents: 10000,
    },
  ],
  checkpoints: [
    {
      id: "chk-1",
      date: "2026-12-29",
      sequence: 1,
      balance: 12000,
      primaryAmountCents: 12000,
    },
  ],
};

describe("summarizeCategoryRemoval", () => {
  it("counts empty, plan-only, pool-only, and combined linked records while isolating other categories", () => {
    expect(
      summarizeCategoryRemoval(traffic, { items: [], charges: [], pools: [] }),
    ).toEqual({
      category: traffic,
      itemIds: [],
      chargeIds: [],
      poolIds: [],
      itemNames: [],
      chargeNames: [],
      poolNames: [],
      itemCount: 0,
      chargeCount: 0,
      poolCount: 0,
      totalCount: 0,
    });

    const planOnly = summarizeCategoryRemoval(traffic, {
      items: [{ id: "i-other", categoryId: travel.id, name: "无关物品" }],
      charges: [
        sampleCharge,
        { ...sampleCharge, id: "charge-none", categoryId: undefined },
        { ...sampleCharge, id: "charge-other", categoryId: travel.id },
      ],
      pools: [{ ...samplePool, id: "pool-other", categoryId: travel.id }],
    });
    expect(planOnly).toMatchObject({
      itemIds: [],
      chargeIds: ["charge-pass"],
      poolIds: [],
      chargeNames: ["合成月票"],
      itemCount: 0,
      chargeCount: 1,
      poolCount: 0,
      totalCount: 1,
    });

    const archivedPool: BurnPool = {
      ...samplePool,
      id: "pool-archived",
      name: "旧公交卡",
      status: "archived",
    };
    const poolOnly = summarizeCategoryRemoval(traffic, {
      items: [],
      charges: [],
      pools: [samplePool, archivedPool],
    });
    expect(poolOnly).toMatchObject({
      itemIds: [],
      chargeIds: [],
      poolIds: ["pool-archived", "pool-bus"],
      poolNames: ["合成公交", "旧公交卡"],
      itemCount: 0,
      chargeCount: 0,
      poolCount: 2,
      totalCount: 2,
    });

    const combined = summarizeCategoryRemoval(traffic, {
      items: [
        { ...item, id: "item-b", name: "合成耳机", categoryId: traffic.id },
        { ...item, id: "item-a", name: "合成纸巾", categoryId: traffic.id },
      ],
      charges: [sampleCharge],
      pools: [samplePool],
    });
    expect(combined).toMatchObject({
      itemIds: ["item-a", "item-b"],
      chargeIds: ["charge-pass"],
      poolIds: ["pool-bus"],
      itemNames: ["合成耳机", "合成纸巾"],
      chargeNames: ["合成月票"],
      poolNames: ["合成公交"],
      itemCount: 2,
      chargeCount: 1,
      poolCount: 1,
      totalCount: 4,
    });
  });
});

describe("removeCategoryWithGuard", () => {
  let db: Library;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-29T10:00:00.000Z"));
    db = new Library("category-removal-test");
    await db.initialize();
    await db.saveCategory(traffic);
    await db.saveCategory(travel);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await db.delete();
  });

  async function currentImpact(cat = traffic) {
    return summarizeCategoryRemoval(cat, {
      items: await db.items.toArray(),
      charges: await db.charges.toArray(),
      pools: await db.pools.toArray(),
    });
  }

  it("directly deletes an empty custom category without touching other categories", async () => {
    const impact = await currentImpact();
    expect(impact.totalCount).toBe(0);
    await removeCategoryWithGuard(impact, db);
    expect(await db.categories.get(traffic.id)).toBeUndefined();
    expect(await db.categories.get(travel.id)).toEqual(travel);
    expect(await db.cashFlows.count()).toBe(0);
    expect(await db.postings.count()).toBe(0);
  });

  it("migrates a plan-only category to other without creating postings or cashFlows", async () => {
    const otherCharge = {
      ...sampleCharge,
      id: "charge-travel",
      name: "出行会员",
      categoryId: travel.id,
    };
    await db.charges.bulkAdd([sampleCharge, otherCharge]);

    const impact = await currentImpact();
    expect(impact.itemCount).toBe(0);
    expect(impact.chargeCount).toBe(1);
    expect(impact.poolCount).toBe(0);

    await removeCategoryWithGuard(impact, db);

    expect(await db.categories.get(traffic.id)).toBeUndefined();
    expect(await db.categories.get(travel.id)).toEqual(travel);
    expect(await db.charges.get(sampleCharge.id)).toEqual({
      ...sampleCharge,
      categoryId: "other",
    });
    expect(await db.charges.get(otherCharge.id)).toEqual(otherCharge);
    expect(await db.cashFlows.count()).toBe(0);
    expect(await db.postings.count()).toBe(0);
  });

  it("migrates a pool-only category to other while preserving balances, history, and other pools", async () => {
    const otherPool = {
      ...samplePool,
      id: "pool-travel",
      name: "出行卡",
      categoryId: travel.id,
      topUps: [],
      checkpoints: [],
    };
    await db.savePool(samplePool);
    await db.savePool(otherPool);
    const flowsBefore = await db.cashFlows.toArray();

    const impact = await currentImpact();
    expect(impact.itemCount).toBe(0);
    expect(impact.chargeCount).toBe(0);
    expect(impact.poolCount).toBe(1);

    await removeCategoryWithGuard(impact, db);

    expect(await db.categories.get(traffic.id)).toBeUndefined();
    expect(await db.pools.get(samplePool.id)).toEqual({
      ...samplePool,
      categoryId: "other",
    });
    expect(await db.pools.get(otherPool.id)).toEqual(otherPool);
    expect(await db.cashFlows.toArray()).toEqual(flowsBefore);
    expect(await db.postings.count()).toBe(0);
  });

  it("migrates items (with photo), plans, and pools together and preserves backup roundtrip", async () => {
    const linkedItem = {
      ...item,
      id: "item-headphone",
      name: "合成耳机",
      categoryId: traffic.id,
      purchasePrice: 12800,
      imageDataUrl: "data:image/png;base64,YQ==",
      tags: ["耳机"],
      note: "保留备注",
    };
    const untouchedItem = {
      ...item,
      id: "item-travel",
      name: "旅行箱",
      categoryId: travel.id,
    };
    await db.saveItem(linkedItem);
    await db.saveItem(untouchedItem);
    await db.charges.add(sampleCharge);
    await db.savePool(samplePool);
    const flowsBefore = await db.cashFlows.toArray();

    const impact = await currentImpact();
    expect(impact.totalCount).toBe(3);

    await removeCategoryWithGuard(impact, db);

    expect(await db.categories.get(traffic.id)).toBeUndefined();
    expect(await db.items.get(linkedItem.id)).toEqual({
      ...linkedItem,
      categoryId: "other",
    });
    expect(await db.items.get(untouchedItem.id)).toEqual(untouchedItem);
    expect(await db.charges.get(sampleCharge.id)).toEqual({
      ...sampleCharge,
      categoryId: "other",
    });
    expect(await db.pools.get(samplePool.id)).toEqual({
      ...samplePool,
      categoryId: "other",
    });
    expect(await db.cashFlows.toArray()).toEqual(flowsBefore);
    expect(await db.postings.count()).toBe(0);

    const exported = await db.exportBackup();
    expect(db.previewBackup(exported)).toMatchObject({
      itemCount: 2,
      chargeCount: 1,
      poolCount: 1,
      categoryCount: 8,
    });
    await db.importBackup(exported);
    expect(await db.exportBackup()).toBe(exported);
  });

  it("protects builtin categories from deletion", async () => {
    const builtin = (await db.categories.get("digital"))!;
    const before = await db.exportBackup();
    await expect(
      removeCategoryWithGuard(await currentImpact(builtin), db),
    ).rejects.toThrow("不可删除内置分类");
    expect(await db.exportBackup()).toBe(before);
  });

  it("rejects stale snapshots when category, items, charges, or pools change concurrently", async () => {
    const emptyImpact = await currentImpact();
    await db.charges.add(sampleCharge);
    await expect(removeCategoryWithGuard(emptyImpact, db)).rejects.toThrow(
      StaleCategoryError,
    );
    expect(await db.categories.get(traffic.id)).toEqual(traffic);
    expect((await db.charges.get(sampleCharge.id))?.categoryId).toBe(
      traffic.id,
    );

    const withCharge = await currentImpact();
    await db.pools.add(samplePool);
    await expect(removeCategoryWithGuard(withCharge, db)).rejects.toThrow(
      StaleCategoryError,
    );
    expect(await db.categories.get(traffic.id)).toEqual(traffic);
    expect((await db.pools.get(samplePool.id))?.categoryId).toBe(traffic.id);

    const withBoth = await currentImpact();
    await db.saveCategory({ ...traffic, name: "已改名交通" });
    await expect(removeCategoryWithGuard(withBoth, db)).rejects.toThrow(
      StaleCategoryError,
    );
    expect((await db.categories.get(traffic.id))?.name).toBe("已改名交通");
  });

  it("rolls back all migrations atomically if deleting the category fails", async () => {
    await db.saveItem({ ...item, id: "item-1", categoryId: traffic.id });
    await db.charges.add(sampleCharge);
    await db.savePool(samplePool);
    const impact = await currentImpact();
    const before = await db.exportBackup();

    const fail = () => {
      throw new Error("delete aborted");
    };
    db.categories.hook("deleting", fail);
    try {
      await expect(removeCategoryWithGuard(impact, db)).rejects.toThrow(
        "delete aborted",
      );
    } finally {
      db.categories.hook("deleting").unsubscribe(fail);
    }

    expect(await db.exportBackup()).toBe(before);
  });
});
