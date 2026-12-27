import { localDay } from "../domain/cost";
import {
  categoryAffinitySchema,
  updateCategories,
  type CategoryTable,
} from "./categoryStats";
import Dexie, { type Table } from "dexie";
import { z } from "zod";
import {
  itemSchema,
  ownerSchema,
  type OwnerRecord,
  settingsSchema,
  categorySchema,
  type ItemRecord,
  type CategoryRecord,
} from "../domain/model";

import {
  affinitySchema,
  historyStats,
  updateAffinity,
  type AffinityTable,
} from "./tagStats";

const defaultOwners: OwnerRecord[] = [
  {
    id: "self",
    name: "我的",
    icon: "user",
    colorToken: "warm",
    isBuiltIn: true,
    order: 0,
  },
  {
    id: "partner",
    name: "送女朋友",
    icon: "gift",
    colorToken: "rose",
    isBuiltIn: false,
    isPreset: true,
    order: 1,
  },
];

const defaults: z.input<typeof settingsSchema> = {
  themeMode: "dark",
  currencySymbol: "¥",
  hapticsEnabled: true,
};
const builtins: CategoryRecord[] = [
  ["digital", "数码", "phone", "sky"],
  ["clothes", "服饰", "shirt", "violet"],
  ["home", "家居", "sofa", "amber"],
  ["peripheral", "外设", "keyboard", "indigo"],
  ["daily", "日用美妆", "sparkles", "rose"],
  ["hobby", "兴趣收藏", "heart", "green"],
  ["other", "其他", "box", "slate"],
].map(([id, name, icon, color], order) => ({
  id,
  name,
  icon,
  color,
  order,
  builtin: true,
}));

const legacyItem = itemSchema.refine(
  (row) => row.itemKind === "durable" && !row.isReceivedGift,
);
const snapshotFields = {
  items: z.array(
    z.preprocess(
      (value) => ({ ...(value as object), ownerId: "self", tags: [] }),
      legacyItem,
    ),
  ),
  categories: z.array(categorySchema),
  settings: settingsSchema,
};
const modernFields = {
  ...snapshotFields,
  exportedAt: z.iso.datetime(),
  owners: z.array(ownerSchema),
  categoryAffinity: z.array(categoryAffinitySchema).optional(),
  tagAffinity: z.array(affinitySchema).optional(),
};
const backup = z
  .discriminatedUnion("version", [
    z.strictObject({ version: z.literal(1), ...snapshotFields }),
    z.strictObject({
      version: z.literal(2),
      exportedAt: z.iso.datetime(),
      ...snapshotFields,
    }),
    z.strictObject({
      ...modernFields,
      version: z.literal(3),
      items: z.array(legacyItem),
    }),
    z.strictObject({
      ...modernFields,
      version: z.literal(4),
      items: z.array(itemSchema),
    }),
  ])
  .transform((snapshot) =>
    "owners" in snapshot ? snapshot : { ...snapshot, owners: defaultOwners },
  )
  .refine(({ items, categories, owners }) => {
    const ownerIds = new Set(owners.map((o) => o.id));
    const self = owners.find((o) => o.id === "self");
    if (
      !self ||
      JSON.stringify(self) !== JSON.stringify(defaultOwners[0]) ||
      ownerIds.size !== owners.length ||
      new Set(owners.map((o) => o.name)).size !== owners.length ||
      items.some((i) => !ownerIds.has(i.ownerId))
    )
      return false;
    const parents = items.flatMap((i) =>
      i.reorderedFrom ? [i.reorderedFrom] : [],
    );
    if (new Set(parents).size !== parents.length) return false;
    const ids = new Map(categories.map((c) => [c.id, c]));
    return (
      ids.size === categories.length &&
      new Set(categories.map((c) => c.name)).size === categories.length &&
      new Set(items.map((i) => i.id)).size === items.length &&
      items.every((i) => ids.has(i.categoryId)) &&
      categories.filter((c) => c.builtin).length === builtins.length &&
      builtins.every((c) => JSON.stringify(ids.get(c.id)) === JSON.stringify(c))
    );
  }, "重复记录、分类或归属引用无效或内置记录已改变");

function parseBackup(json: string) {
  return backup.parse(JSON.parse(json));
}

export class Library extends Dexie {
  declare owners: Table<OwnerRecord, string>;
  declare categoryAffinity: CategoryTable;
  declare tagAffinity: AffinityTable;
  get itemWriteTables() {
    return [
      this.items,
      this.owners,
      this.categories,
      this.tagAffinity,
      this.categoryAffinity,
    ];
  }
  declare items: Table<ItemRecord, string>;
  declare categories: Table<CategoryRecord, string>;
  declare settings: Table<z.input<typeof settingsSchema>, string>;
  constructor(name = "WorthIt") {
    // Wait for durable commits before acknowledging writes in Android WebView.
    super(name, { chromeTransactionDurability: "strict" });
    this.version(1).stores({
      items: "id,categoryId,purchaseDate,status,updatedAt",
      categories: "id,&name,order",
      settings: "",
    });
    this.version(2)
      .stores({
        items: "id,categoryId,purchaseDate,status,updatedAt,ownerId,*tags",
        owners: "id,&name,order",
        tagAffinity: "[key+tag],key",
      })
      .upgrade(async (tx) => {
        await tx.table("owners").bulkAdd(defaultOwners);
        await tx
          .table("items")
          .toCollection()
          .modify({ ownerId: "self", tags: [] });
      });
    this.version(3)
      .stores({ categoryAffinity: "[key+categoryId],key" })
      .upgrade(async (tx) => {
        await updateCategories(
          tx.table("categoryAffinity"),
          [],
          await tx.table("items").toArray(),
        );
      });
    this.version(4)
      .stores({
        items:
          "id,categoryId,purchaseDate,status,updatedAt,ownerId,*tags,itemKind,&reorderedFrom",
      })
      .upgrade(async (tx) => {
        await tx
          .table("items")
          .toCollection()
          .modify({ itemKind: "durable", isReceivedGift: false });
      });
    this.on("populate", (tx) => tx.table("owners").bulkAdd(defaultOwners));
  }
  listOwners() {
    return this.owners.orderBy("order").toArray();
  }
  async upsertOwner(value: OwnerRecord) {
    const owner = ownerSchema.parse(value);
    if (owner.isBuiltIn) throw Error("不可覆盖默认归属");
    await this.owners.put(owner);
  }
  async reorderOwners(ids: readonly string[]) {
    await this.transaction("rw", this.owners, async () => {
      const rows = await this.listOwners();
      const order = new Map(ids.map((id, index) => [id, index]));
      if (
        ids[0] !== "self" ||
        order.size !== ids.length ||
        rows.length !== ids.length ||
        rows.some((o) => !order.has(o.id))
      )
        throw Error("归属列表无效或已改变");
      await this.owners.bulkPut(
        rows.map((o) => ({ ...o, order: order.get(o.id)! })),
      );
    });
  }
  async moveToSelfAndRemoveOwner(id: string) {
    await this.transaction("rw", this.owners, this.items, async () => {
      if (id === "self" || !(await this.owners.get("self")))
        throw Error("不可删除默认归属");
      await this.items.where("ownerId").equals(id).modify({ ownerId: "self" });
      await this.owners.delete(id);
    });
  }
  historyStats(input: Parameters<typeof historyStats>[1]) {
    return historyStats(this.tagAffinity, input);
  }
  async initialize() {
    await this.transaction("rw", this.categories, this.settings, async () => {
      for (const category of builtins) {
        if (!(await this.categories.get(category.id)))
          await this.categories.add(category);
      }
      if (!(await this.settings.get("app")))
        await this.settings.add(defaults, "app");
    });
  }
  async preferences() {
    return settingsSchema.parse(await this.settings.get("app"));
  }
  async saveSettings(value: z.input<typeof settingsSchema>) {
    await this.settings.put(settingsSchema.parse(value), "app");
  }
  async saveCategory(value: CategoryRecord) {
    const row = categorySchema.parse(value);
    if (row.builtin || builtins.some((c) => c.id === row.id))
      throw new Error("不可覆盖内置分类");
    await this.categories.put(row);
  }
  removeCategory(id: string) {
    return this.deleteCategory(id, false);
  }
  moveToOtherAndRemove(id: string) {
    return this.deleteCategory(id, true);
  }
  private async deleteCategory(id: string, moveItems: boolean) {
    await this.transaction("rw", this.itemWriteTables, async () => {
      if ((await this.categories.get(id))?.builtin)
        throw new Error("不可删除内置分类");
      const items = this.items.where("categoryId").equals(id);
      if (moveItems) {
        if (!(await this.categories.get("other"))?.builtin)
          throw new Error("缺少其他分类");
        const before = await items.toArray();
        await updateAffinity(
          this.tagAffinity,
          before,
          before.map((i) => ({ ...i, categoryId: "other" })),
        );
        await updateCategories(this.categoryAffinity, before, []);
        await items.modify({ categoryId: "other" });
      } else if (await items.first()) {
        throw new Error("分类仍有物品");
      }
      await this.categories.delete(id);
    });
  }
  async reorderCategories(ids: readonly string[]) {
    const order = new Map(
      ids.map((id, index) => [id, builtins.length + index]),
    );
    await this.transaction("rw", this.categories, async () => {
      const custom = await this.categories.filter((c) => !c.builtin).toArray();
      if (order.size !== ids.length || custom.length !== ids.length)
        throw new Error("分类列表无效或已改变");
      const rows = custom.map((category) => {
        const position = order.get(category.id);
        if (position === undefined) throw new Error("分类列表无效或已改变");
        return { ...category, order: position };
      });
      await this.categories.bulkPut(rows);
    });
  }
  async saveItem(value: ItemRecord) {
    const row = itemSchema.parse(value);
    await this.transaction("rw", this.itemWriteTables, async () => {
      if (!(await this.categories.get(row.categoryId)))
        throw new Error("分类不存在");
      if (!(await this.owners.get(row.ownerId))) throw Error("归属不存在");
      const old = await this.items.get(row.id);
      await updateCategories(this.categoryAffinity, old ? [old] : [], [row]);
      await updateAffinity(this.tagAffinity, old ? [old] : [], [row]);
      await this.items.put(row);
    });
  }
  markConsumableFinished(id: string, date: string) {
    return this.transaction("rw", this.itemWriteTables, async () => {
      const row = await this.items.get(id);
      if (row?.itemKind !== "consumable" || date > localDay(new Date()))
        throw Error("消耗品或用完日期无效");
      if (row.status === "finished" && row.finishedDate === date) return row;
      if (row.status !== "active") throw Error("消耗品已用完");
      const done = itemSchema.parse({
        ...row,
        status: "finished",
        finishedDate: date,
        updatedAt: Math.max(Date.now(), row.updatedAt + 1),
      });
      await this.saveItem(done);
      return done;
    });
  }
  // One successor per batch. A retry after a lost receipt finds the same row.
  reorderConsumable(
    id: string,
    overrides: Partial<
      Pick<ItemRecord, "purchasePrice" | "quantity" | "channel" | "note">
    > = {},
  ) {
    return this.transaction("rw", this.itemWriteTables, async () => {
      const source = await this.items.get(id);
      if (source?.itemKind !== "consumable") throw Error("找不到消耗品");
      const existing = await this.items
        .where("reorderedFrom")
        .equals(id)
        .first();
      if (existing) {
        if (
          Object.entries(overrides).some(
            ([key, value]) => Reflect.get(existing, key) !== value,
          )
        )
          throw Error("已复购，请刷新后核对");
        return existing;
      }
      const {
        name,
        categoryId,
        ownerId,
        tags,
        channel,
        imageDataUrl,
        objectClass,
        storeName,
        skuSpec,
        purchasePrice,
        quantity,
        sourceUrl,
      } = source;
      const now = Date.now();
      const next = itemSchema.parse({
        name,
        categoryId,
        ownerId,
        tags,
        channel,
        imageDataUrl,
        objectClass,
        storeName,
        skuSpec,
        purchasePrice,
        quantity,
        sourceUrl,
        ...overrides,
        id: crypto.randomUUID(),
        itemKind: "consumable",
        status: "active",
        reorderedFrom: id,
        purchaseDate: localDay(new Date(now)),
        createdAt: now,
        updatedAt: now,
      });
      await this.saveItem(next);
      return next;
    });
  }
  removeItem(id: string) {
    return this.transaction(
      "rw",
      this.items,
      this.tagAffinity,
      this.categoryAffinity,
      async () => {
        const old = await this.items.get(id);
        if (!old) return;
        await updateCategories(this.categoryAffinity, [old], []);
        await updateAffinity(this.tagAffinity, [old], []);
        await this.items.delete(id);
      },
    );
  }
  exportBackup() {
    return this.transaction("r", this.tables, async () =>
      JSON.stringify(
        backup.parse({
          version: 4,
          owners: await this.listOwners(),
          categoryAffinity: await this.categoryAffinity.toArray(),
          tagAffinity: await this.tagAffinity.toArray(),
          exportedAt: new Date().toISOString(),
          items: await this.items.toArray(),
          categories: await this.categories.toArray(),
          settings: await this.preferences(),
        }),
      ),
    );
  }
  previewBackup(json: string) {
    const snapshot = parseBackup(json);
    return {
      exportedAt: snapshot.version === 1 ? null : snapshot.exportedAt,
      itemCount: snapshot.items.length,
      ownerCount: snapshot.owners.length,
      tagCount: new Set(snapshot.items.flatMap((i) => i.tags)).size,
      categoryCount: snapshot.categories.length,
    };
  }
  async importBackup(json: string) {
    const snapshot = parseBackup(json);
    // Let any write error escape the transaction so IndexedDB aborts all clears.
    await this.transaction("rw", this.tables, async () => {
      await this.categoryAffinity.clear();
      await this.tagAffinity.clear();
      await this.owners.clear();
      await this.owners.bulkAdd(snapshot.owners);
      await this.items.clear();
      await this.categories.clear();
      await this.settings.clear();
      await this.categories.bulkAdd(snapshot.categories);
      await this.items.bulkAdd(snapshot.items);
      await this.settings.add(snapshot.settings, "app");
      // Recompute derived counts even if the optional exported cache is stale.
      await updateCategories(this.categoryAffinity, [], snapshot.items);
      await updateAffinity(this.tagAffinity, [], snapshot.items);
    });
  }
}
export const library = new Library();
