import "fake-indexeddb/auto";
import { recommendTags } from "../src/services/tagRecommender";
import Dexie from "dexie";
import { it, expect, afterEach, beforeEach } from "vitest";
import { Library } from "../src/data/library";
import { commit, startDraft, validate, Conflict } from "../src/pages/workflow";
import { item } from "./item";

let db: Library;
beforeEach(() => {
  db = new Library("ownership");
});
afterEach(async () => {
  await db.delete();
});
const tagged = {
  ...item,
  ownerId: "partner",
  tags: ["常买"],
  storeName: "样品店",
  skuSpec: "120W",
};
it("upgrades the actual v1 stores and keeps deleted presets deleted after reopening", async () => {
  const old = new Dexie(db.name);
  old.version(1).stores({
    items: "id,categoryId,purchaseDate,status,updatedAt",
    categories: "id,&name,order",
    settings: "",
  });
  const { isReceivedGift, itemKind, tags, ownerId, ...legacy } = item;
  await old.table("items").add(legacy);
  old.close();
  await db.open();
  expect(await db.items.get(item.id)).toEqual({
    ...item,
    ownerId: "self",
    tags: [],
  });
  expect((await db.listOwners()).map((o) => o.id)).toEqual(["self", "partner"]);
  await db.moveToSelfAndRemoveOwner("partner");
  db.close();
  await db.open();
  await db.initialize();
  expect((await db.listOwners()).map((o) => o.id)).toEqual(["self"]);
});
it("renames, validates, reorders and atomically reassigns owners", async () => {
  await db.initialize();
  const [self, partner] = await db.listOwners();
  const custom = {
    ...partner,
    id: "friend",
    name: "朋友",
    isPreset: false,
    order: 2,
  };
  await db.upsertOwner(custom);
  await db.upsertOwner({ ...partner, name: "礼物" });
  await db.reorderOwners(["self", "friend", "partner"]);
  expect((await db.listOwners()).map((o) => o.name)).toEqual([
    "我的",
    "朋友",
    "礼物",
  ]);
  await expect(
    db.reorderOwners(["self", "friend", "friend"]),
  ).rejects.toThrow();
  await expect(db.upsertOwner({ ...self, name: "替换" })).rejects.toThrow();
  await expect(db.moveToSelfAndRemoveOwner("self")).rejects.toThrow();
  await db.saveItem(tagged);
  const fail = () => {
    throw Error("failure");
  };
  db.owners.hook("deleting", fail);
  try {
    await expect(db.moveToSelfAndRemoveOwner("partner")).rejects.toThrow(
      "failure",
    );
  } finally {
    db.owners.hook("deleting").unsubscribe(fail);
  }
  expect(await db.items.get(item.id)).toEqual(tagged);
  await db.moveToSelfAndRemoveOwner("partner");
  expect(await db.items.get(item.id)).toEqual({ ...tagged, ownerId: "self" });
  await expect(db.saveItem(tagged)).rejects.toThrow();
});
it("preserves tags through the editor and counts only current contributions across edit/delete/undo", async () => {
  await db.initialize();
  await db.saveItem({ ...tagged, tags: [" #常买 ", "# #常买", " ", "##"] });
  const stored = (await db.items.get(item.id))!;
  expect(stored).toEqual(tagged);
  const edited = validate(
    startDraft(item.purchaseDate, stored),
    item.purchaseDate,
  ).item;
  expect(edited).toMatchObject({
    tags: tagged.tags,
    ownerId: "partner",
    skuSpec: "120W",
    storeName: "样品店",
  });
  const first = await db.historyStats(tagged);
  expect(first.get("常买")).toBeGreaterThan(0);
  await db.saveItem({ ...tagged, id: "b" });
  expect((await db.historyStats(tagged)).get("常买")).toBe(
    first.get("常买")! * 2,
  );
  const next = { ...edited, tags: ["新"] };
  await commit(db, stored, next);
  await expect(commit(db, edited, undefined)).rejects.toBeInstanceOf(Conflict);
  expect((await db.historyStats(tagged)).get("常买")).toBe(first.get("常买"));
  await commit(db, next, undefined);
  expect(await db.historyStats(tagged)).toEqual(first);
  await commit(db, undefined, next);
  expect((await db.historyStats(tagged)).get("新")).toBe(first.get("常买"));
  await db.removeItem("b");
  await db.removeItem(item.id);
  expect(await db.tagAffinity.count()).toBe(0);
});
it("rebuilds history on restore and rolls back all stores on late failure", async () => {
  await db.initialize();
  await db.saveItem(tagged);
  const json = await db.exportBackup();
  const first = await db.historyStats(tagged);
  await db.removeItem(item.id);
  await db.moveToSelfAndRemoveOwner("partner");
  const fail = () => {
    throw Error("late");
  };
  db.tagAffinity.hook("creating", fail);
  try {
    await expect(db.importBackup(json)).rejects.toThrow("late");
  } finally {
    db.tagAffinity.hook("creating").unsubscribe(fail);
  }
  expect(await db.items.count()).toBe(0);
  expect(await db.owners.count()).toBe(1);
  const snapshot = JSON.parse(json);
  expect(() =>
    db.previewBackup(
      JSON.stringify({
        ...snapshot,
        owners: snapshot.owners.filter(
          (o: { id: string }) => o.id !== "partner",
        ),
      }),
    ),
  ).toThrow();
  delete snapshot.categoryAffinity;
  delete snapshot.tagAffinity;
  await db.importBackup(JSON.stringify(snapshot));
  expect(await db.historyStats(tagged)).toEqual(first);
});
it("bounds normalized contributions, moves categories and drops stale keys", async () => {
  await db.initialize();
  await db.saveCategory({
    id: "custom",
    name: "旅行",
    order: 7,
    color: "red",
    icon: "train",
    builtin: false,
  });
  const row = {
    ...tagged,
    categoryId: "custom",
    tags: [
      " #个人 ",
      "＃个人",
      ...Array.from({ length: 12 }, (_, i) => String(i)),
    ],
  };
  await db.saveItem(row);
  const stored = (await db.items.get(item.id))!;
  expect(stored.tags).toEqual([
    "个人",
    "0",
    "1",
    "2",
    "3",
    "4",
    "5",
    "6",
    "7",
    "8",
  ]);
  const original = await db.tagAffinity.toArray();
  await db.saveItem(row);
  expect(await db.tagAffinity.toArray()).toEqual(original);
  await db.moveToOtherAndRemove("custom");
  expect(await db.tagAffinity.toArray()).not.toEqual(original);
  await db.removeItem(item.id);
  expect(await db.tagAffinity.count()).toBe(0);
});
it("serializes owner removal against a concurrent save and never leaves dangling tags", async () => {
  await db.initialize();
  const other = new Library(db.name);
  try {
    await other.open();
    const [move, save] = await Promise.allSettled([
      db.moveToSelfAndRemoveOwner("partner"),
      other.saveItem(tagged),
    ]);
    expect(move.status).toBe("fulfilled");
    expect(await db.items.get(item.id)).toEqual(
      save.status === "fulfilled" ? { ...tagged, ownerId: "self" } : undefined,
    );
    expect((await db.historyStats(tagged)).has("常买")).toBe(
      save.status === "fulfilled",
    );
  } finally {
    other.close();
  }
});
it("preserves v3 custom owners and replaces stale cache entries with actual counts", async () => {
  await db.initialize();
  await db.upsertOwner({
    id: "club",
    name: "社团",
    order: 2,
    isBuiltIn: false,
    icon: "star",
    colorToken: "blue",
  });
  await db.saveItem({ ...tagged, ownerId: "club" });
  const snapshot = JSON.parse(await db.exportBackup());
  const original = await db.tagAffinity.toArray();
  snapshot.tagAffinity[0].count = 999;
  const json = JSON.stringify(snapshot);
  expect(db.previewBackup(json)).toMatchObject({
    ownerCount: 3,
    tagCount: 1,
    itemCount: 1,
  });
  await db.moveToSelfAndRemoveOwner("club");
  await db.importBackup(json);
  expect(await db.items.get(item.id)).toEqual({ ...tagged, ownerId: "club" });
  expect(await db.tagAffinity.toArray()).toEqual(original);
});
it("rejects forged owner flags, duplicate owners and reserved order before replacement", async () => {
  await db.initialize();
  await db.saveItem(tagged);
  const b = JSON.parse(await db.exportBackup());
  const [self, partner] = b.owners;
  for (const owners of [
    [self, partner, partner],
    [{ ...self, name: "被修改" }, partner],
    [self, { ...partner, order: 0 }],
    [self, { ...partner, isBuiltIn: true }],
    [self, { ...partner, name: self.name }],
  ]) {
    const json = JSON.stringify({ ...b, owners });
    expect(() => db.previewBackup(json)).toThrow();
    await expect(db.importBackup(json)).rejects.toThrow();
    expect(await db.items.get(item.id)).toEqual(tagged);
  }
});
it("rolls back affinity when the actual item write fails", async () => {
  await db.initialize();
  await db.saveItem(tagged);
  const before = await db.tagAffinity.toArray();
  const fail = () => {
    throw Error("item failed");
  };
  db.items.hook("updating", fail);
  try {
    await expect(db.saveItem({ ...tagged, tags: ["替换"] })).rejects.toThrow(
      "item failed",
    );
  } finally {
    db.items.hook("updating").unsubscribe(fail);
  }
  expect(await db.tagAffinity.toArray()).toEqual(before);
  expect(await db.items.get(item.id)).toEqual(tagged);
});

it("promotes only current selections through real history, undo and cold restore", async () => {
  await db.initialize();
  const input = {
    ...tagged,
    name: "120W 充电器",
    channel: "京东",
    ownerId: "self",
    tags: ["常用装备"],
  };
  const rank = async () => recommendTags(input, await db.historyStats(input));
  const cold = await rank();
  expect(cold.map((r) => r.tag)).not.toContain("常用装备");
  await commit(db, undefined, input);
  const learned = await rank();
  expect(learned[0]).toMatchObject({
    tag: "常用装备",
    reasons: ["history"],
    autoSelectRecommended: true,
  });
  const changed = { ...input, tags: ["出行装备"] };
  await commit(db, input, changed);
  expect((await rank())[0].tag).toBe("出行装备");
  const backup = await db.exportBackup();
  await commit(db, changed, undefined);
  expect(await rank()).toEqual(cold);
  await commit(db, undefined, changed);
  const restored = await rank();
  expect(restored.map((r) => r.tag)).not.toContain("常用装备");
  await db.removeItem(input.id);
  await db.importBackup(backup);
  db.close();
  await db.open();
  expect(await rank()).toEqual(restored);
  expect(restored[0].tag).toBe("出行装备");
});

it("does not learn charger associations from lamp wattage or excluded accessories", async () => {
  await db.initialize();
  await db.saveItem({ ...item, name: "60W 台灯 不含充电器", tags: ["床头"] });
  expect(await db.historyStats({ name: "60W 充电器" })).toEqual(new Map());
  expect((await db.historyStats({ name: "台灯" })).get("床头")).toBeGreaterThan(
    0,
  );
  await db.removeItem(item.id);
  expect(await db.tagAffinity.count()).toBe(0);
});

it("keeps manual selections intact but prevents historical presale and excluded charger roots leaking between products", async () => {
  await db.initialize();
  const query = {
    name: "现货非预售",
    storeName: "样品店",
    categoryId: "digital",
    channel: "京东",
  };
  for (const id of ["a", "b"])
    await db.saveItem({
      ...item,
      ...query,
      id,
      name: "预售手机",
      tags: ["预售", "常用"],
    });
  const history = await db.historyStats(query);
  expect(history.get("预售")).toBe(6);
  expect(recommendTags(query, history).map((r) => r.tag)).toEqual(["常用"]);
  for (const id of ["a", "b"]) await db.removeItem(id);
  expect(await db.historyStats(query)).toEqual(new Map());
  for (const name of [
    "台灯 不含120W快充充电器",
    "台灯 不含 120W 快充 充电器",
  ]) {
    const row = { ...item, name, tags: ["床头", "充电器"] };
    await db.saveItem(row);
    expect((await db.items.get(item.id))?.tags).toEqual(row.tags);
    expect(await db.historyStats({ name: "充电器" })).toEqual(new Map());
    expect(await db.historyStats({ name: "120W 快充" })).toEqual(new Map());
    expect((await db.historyStats({ name: "台灯" })).has("床头")).toBe(true);
    await db.removeItem(item.id);
    expect(await db.tagAffinity.count()).toBe(0);
  }
});

it.each([
  "手机支架",
  "手机 支架",
  "笔记本支架",
  "相机镜头",
  "手机充电器",
  "蓝牙耳机",
  "蓝牙 耳机",
  "降噪耳机",
  "转接头",
  "无线充电器",
  "无线 充电器",
  "120W 快充充电器",
])("never learns excluded accessory %s from a lamp", async (phrase) => {
  await db.initialize();
  await db.saveItem({ ...item, name: "台灯 不含" + phrase, tags: ["床头"] });
  expect(await db.historyStats({ name: phrase })).toEqual(new Map());
  expect((await db.historyStats({ name: "台灯" })).get("床头")).toBeGreaterThan(
    0,
  );
  await db.removeItem(item.id);
  expect(await db.tagAffinity.count()).toBe(0);
});

import { learnedCategory } from "../src/data/categoryStats";
it("relearns custom categories, derives backup counts and forgets removed evidence", async () => {
  await db.initialize();
  await db.categories.add({
    id: "film",
    name: "胶片",
    color: "sky",
    icon: "digital",
    order: 9,
    builtin: false,
  });
  const row = {
    ...tagged,
    name: "合成相机",
    categoryId: "film",
    objectClass: "相机",
  };
  const match = (name: string) =>
    learnedCategory(db.categoryAffinity, { name, channel: row.channel });
  await db.saveItem(row);
  await db.saveItem(row);
  expect(await match("另一台相机")).toBe("film");
  expect(await match("雨伞")).toBeUndefined();
  expect(
    await learnedCategory(db.categoryAffinity, { storeName: row.storeName }),
  ).toBe("film");
  expect(
    await learnedCategory(db.categoryAffinity, {
      imageLabels: [{ label: "Camera", confidence: 0.91 }],
    }),
  ).toBe("film");
  const snap = JSON.parse(await db.exportBackup());
  expect(
    snap.categoryAffinity.every((r: { count: number }) => r.count === 1),
  ).toBe(true);
  await db.saveItem({ ...row, categoryId: "digital" });
  expect(await match(row.name)).toBe("digital");
  snap.categoryAffinity[0].count = 100;
  await db.importBackup(JSON.stringify(snap));
  expect(await match(row.name)).toBe("film");
  await db.removeItem(row.id);
  expect(await db.categoryAffinity.count()).toBe(0);
  await db.saveItem(row);
  await db.moveToOtherAndRemove("film");
  expect(await match(row.name)).toBeUndefined();
});
