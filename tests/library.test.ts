import "fake-indexeddb/auto";
import { it, expect, beforeEach, afterEach } from "vitest";
import { Library } from "../src/data/library";
import { item } from "./item";
let db: Library;
beforeEach(() => {
  db = new Library("test");
});
afterEach(async () => {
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
    currencySymbol: "¥",
    hapticsEnabled: true,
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
    { version: 2 },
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
      { sourceUrl: "javascript:alert(1)" },
      { currentPrice: -1 },
    ].map((change) => ({ items: [{ ...item, ...change }] })),
  ]) {
    await expect(
      db.importBackup(
        typeof bad === "string"
          ? bad
          : bad === null
            ? "null"
            : JSON.stringify({ ...b, ...bad }),
      ),
    ).rejects.toThrow();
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
