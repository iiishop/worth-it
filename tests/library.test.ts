import "fake-indexeddb/auto";
import { vi, it, expect, beforeEach, afterEach } from "vitest";
import { Library } from "../src/data/library";
import { item } from "./item";
let db: Library;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-26T20:00:00.000Z"));
  db = new Library("test");
});
afterEach(async () => {
  vi.useRealTimers();
  await db.delete();
});
const custom = {
  id: "x",
  name: "自定义",
  icon: "star",
  color: "blue",
  order: 7,
  builtin: false,
};
it("seeds once, persists edits and protects category references across connections", async () => {
  await Promise.all([db.initialize(), db.initialize()]);
  expect(await db.categories.count()).toBe(7);
  expect(await db.preferences()).toEqual({
    baseCurrency: "CNY",
    investmentsEnabled: true,
    cardMaterialEnabled: true,
    currencySymbol: "¥",
    hapticsEnabled: true,
    downloadLanes: 16,
    themeMode: "dark",
  });
  await db.saveCategory(custom);
  await db.saveCategory({ ...custom, name: "旅途" });
  await db.saveItem({ ...item, categoryId: "x" });
  await db.saveSettings({ currencySymbol: "¥", hapticsEnabled: false });
  db.close();
  await db.open();
  await db.initialize();
  expect((await db.preferences()).hapticsEnabled).toBe(false);
  expect((await db.categories.get("x"))?.name).toBe("旅途");
  await expect(db.removeCategory("x")).rejects.toThrow();
  await expect(db.removeCategory("digital")).rejects.toThrow();
  await expect(db.saveCategory({ ...custom, id: "digital" })).rejects.toThrow();
  await db.removeItem(item.id);
  await db.removeCategory("x");
  await expect(db.saveItem({ ...item, categoryId: "x" })).rejects.toThrow();
});
it("restores a complete snapshot and rejects damaged or inconsistent input", async () => {
  await db.initialize();
  await db.saveItem(item);
  const json = await db.exportBackup();
  await db.removeItem(item.id);
  await db.saveCategory(custom);
  await db.importBackup(json);
  expect(await db.exportBackup()).toEqual(json);
  const b = JSON.parse(json);
  for (const bad of [
    "{",
    null,
    { version: 10 },
    { pools: undefined },
    { engine: undefined },
    { version: 1 },
    { exportedAt: undefined },
    { exportedAt: "2026-02-30T00:00:00Z" },
    { unexpected: true },
    { settings: {} },
    { categories: [] },
    { items: [item, item] },
    ...[
      { purchaseDate: "2023-02-29" },
      { status: "sold" },
      { status: "retired", retiredDate: "2021-01-01" },
      { resalePrice: 1 },
      { purchasePrice: 0.01 },
      { categoryId: "missing" },
      { imageDataUrl: "data:image/png;base64,a===" },
      { sourceUrl: "javascript:alert(1)" },
      { currentPrice: -1 },
    ].map((change) => ({ items: [{ ...item, ...change }] })),
  ]) {
    const input =
      typeof bad === "string"
        ? bad
        : bad === null
          ? "null"
          : JSON.stringify({ ...b, ...bad });
    expect(() => db.previewBackup(input)).toThrow();
    await expect(db.importBackup(input)).rejects.toThrow();
    expect(await db.exportBackup()).toEqual(json);
  }
});
it("rolls back clears when an insert fails mid-transaction", async () => {
  await db.initialize();
  await db.saveItem(item);
  const before = await db.exportBackup();
  const fail = () => {
    throw new Error("write failed");
  };
  db.items.hook("creating", fail);
  try {
    await expect(
      db.importBackup(
        JSON.stringify({
          ...JSON.parse(before),
          items: [{ ...item, id: "b" }],
        }),
      ),
    ).rejects.toThrow("write failed");
  } finally {
    db.items.hook("creating").unsubscribe(fail);
  }
  expect(await db.exportBackup()).toBe(before);
});

it("serializes a concurrent category removal and item assignment", async () => {
  const other = new Library("test");
  try {
    await Promise.all([db.initialize(), other.initialize()]);
    await db.saveCategory(custom);
    const results = await Promise.allSettled([
      db.saveItem({ ...item, categoryId: "x" }),
      other.removeCategory("x"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(Boolean(await db.items.get(item.id))).toBe(
      Boolean(await other.categories.get("x")),
    );
  } finally {
    other.close();
  }
});
it("rejects malformed image payloads and duplicate category names", async () => {
  await db.initialize();
  await db.saveCategory(custom);
  await expect(db.saveCategory({ ...custom, id: "another" })).rejects.toThrow();
  await expect(
    db.saveItem({ ...item, imageDataUrl: "data:image/png;base64,a===" }),
  ).rejects.toThrow();
});
it("previews v6, v3 and legacy v1/v2 without writing, then restores each", async () => {
  await db.initialize();
  await db.saveCategory(custom);
  await db.saveItem({ ...item, categoryId: custom.id });
  const current = await db.exportBackup();
  const {
    exportedAt,
    owners,
    tagAffinity,
    categoryAffinity,
    cashFlows,
    holdings,
    netWorthSnapshots,
    fxCache,
    accounts,
    pots,
    potBalances,
    transfers,
    adjustments,
    pools,
    engine,
    ...snapshot
  } = JSON.parse(current);
  expect(snapshot.version).toBe(9);
  const v3 = JSON.stringify({
    ...snapshot,
    owners,
    tagAffinity,
    exportedAt,
    version: 3,
  });
  expect(exportedAt).toBe("2026-12-26T20:00:00.000Z");
  const { isReceivedGift, itemKind, tags, ownerId, ...oldItem } =
    snapshot.items[0];
  snapshot.items = [oldItem];
  const v2 = JSON.stringify({ ...snapshot, version: 2, exportedAt });
  const legacy = JSON.stringify({ ...snapshot, version: 1 });
  for (const json of [current, legacy, v2, v3]) {
    await db.removeItem(item.id);
    await db.removeCategory(custom.id);
    const before = await db.exportBackup();
    expect(db.previewBackup(json)).toEqual({
      exportedAt: json === legacy ? null : exportedAt,
      containsSalary: false,
      redacted: false,
      itemCount: 1,
      cashFlowCount: 0,
      chargeCount: 0,
      poolCount: 0,
      holdingCount: 0,
      categoryCount: 8,
      ownerCount: 2,
      tagCount: 0,
    });
    expect(await db.exportBackup()).toBe(before);
    await db.importBackup(json);
    expect(await db.exportBackup()).toBe(current);
  }
});

it("moves only matching items intact and protects builtins", async () => {
  await db.initialize();
  await db.saveCategory(custom);
  await db.saveItem(item);
  const photo = {
    ...item,
    id: "b",
    categoryId: "x",
    imageDataUrl: "data:image/png;base64,YQ==",
    note: "保留",
  };
  await db.saveItem(photo);
  await db.saveItem({ ...photo, id: "c" });
  await expect(db.moveToOtherAndRemove("digital")).rejects.toThrow();
  await db.moveToOtherAndRemove("x");
  expect(await db.categories.get("x")).toBeUndefined();
  expect(await db.items.toArray()).toEqual([
    item,
    { ...photo, categoryId: "other" },
    { ...photo, id: "c", categoryId: "other" },
  ]);
});

it("rolls back reassignment if deleting the source fails", async () => {
  await db.initialize();
  await db.saveCategory(custom);
  await db.saveItem({ ...item, categoryId: "x" });
  const before = await db.exportBackup();
  db.categories.hook("deleting", () => {
    throw new Error("delete failed");
  });
  await expect(db.moveToOtherAndRemove("x")).rejects.toThrow("delete failed");
  expect(await db.exportBackup()).toBe(before);
});

it("serializes migration with an assignment from another connection", async () => {
  await db.initialize();
  await db.saveCategory(custom);
  const other = new Library("test");
  try {
    await other.open();
    const [save, move] = await Promise.allSettled([
      other.saveItem({ ...item, categoryId: "x" }),
      db.moveToOtherAndRemove("x"),
    ]);
    expect(move.status).toBe("fulfilled");
    expect(await db.categories.get("x")).toBeUndefined();
    if (save.status === "rejected")
      expect(save.reason.message).toBe("分类不存在");
    expect(await db.items.get(item.id)).toEqual(
      save.status === "fulfilled"
        ? { ...item, categoryId: "other" }
        : undefined,
    );
  } finally {
    other.close();
  }
});

it("requires a full permutation of current custom ids and persists order", async () => {
  await db.initialize();
  const builtins = await db.categories.orderBy("order").toArray();
  const second = { ...custom, id: "y", name: "旅途", order: 9 };
  await db.saveCategory(custom);
  await db.saveCategory(second);
  const before = await db.exportBackup();
  for (const ids of [
    ["y"],
    ["y", "y"],
    ["y", "other"],
    ["x", "gone"],
    ["x", "y", "z"],
  ]) {
    await expect(db.reorderCategories(ids)).rejects.toThrow();
    expect(await db.exportBackup()).toBe(before);
  }
  await db.reorderCategories(["y", "x"]);
  db.close();
  await db.open();
  expect(await db.categories.orderBy("order").toArray()).toEqual([
    ...builtins,
    { ...second, order: 7 },
    { ...custom, order: 8 },
  ]);
});

it("upgrades legacy preferences and all three backup formats without losing updater choices", async () => {
  await db.initialize();
  const legacy = { currencySymbol: "$", hapticsEnabled: false };
  await db.settings.put(legacy, "app");
  expect(await db.preferences()).toEqual({
    ...legacy,
    baseCurrency: "CNY" as const,
    investmentsEnabled: true,
    cardMaterialEnabled: true,
    downloadLanes: 16,
    themeMode: "dark",
  });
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
  snapshot.settings = legacy;
  for (const version of [3, 2, 1]) {
    if (version === 2) {
      delete snapshot.owners;
      delete snapshot.categoryAffinity;
      delete snapshot.tagAffinity;
    }
    if (version === 1) delete snapshot.exportedAt;
    await db.importBackup(JSON.stringify({ ...snapshot, version }));
    expect((await db.preferences()).downloadLanes).toBe(16);
  }
  const updated = {
    ...legacy,
    baseCurrency: "CNY" as const,
    investmentsEnabled: true,
    cardMaterialEnabled: true,
    downloadLanes: 4 as const,
    themeMode: "system" as const,
    ignoredUpdateVersion: "1.2.0",
    lastUpdateCheckAt: 123,
  };
  await db.saveSettings(updated);
  const saved = await db.exportBackup();
  await db.saveSettings(legacy);
  await db.importBackup(saved);
  expect(await db.preferences()).toEqual(updated);
  for (const invalid of [
    { downloadLanes: 3 },
    { lastUpdateCheckAt: -1 },
    { ignoredUpdateVersion: "foo" },
  ]) {
    await expect(
      db.importBackup(
        JSON.stringify({
          ...snapshot,
          version: 1,
          settings: { ...legacy, ...invalid },
        }),
      ),
    ).rejects.toThrow();
    expect(await db.preferences()).toEqual(updated);
  }
});

it("retries a denied open on first use but respects explicit close", async () => {
  const open = vi.spyOn(indexedDB, "open").mockImplementationOnce(() => {
    throw new DOMException("storage unavailable", "SecurityError");
  });
  try {
    await expect(db.initialize()).rejects.toThrow();
    expect(open).toHaveBeenCalledTimes(1);
  } finally {
    open.mockRestore();
  }
  await db.initialize();
  expect(await db.categories.count()).toBe(7);
  expect(await db.items.count()).toBe(0);
  db.close();
  await expect(db.initialize()).rejects.toThrow();
  expect(db.isOpen()).toBe(false);
});
