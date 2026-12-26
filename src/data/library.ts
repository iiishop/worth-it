import Dexie, { type Table } from "dexie";
import { z } from "zod";
import {
  itemSchema,
  settingsSchema,
  categorySchema,
  type ItemRecord,
  type CategoryRecord,
  type AppSettings,
} from "../domain/model";

const defaults: AppSettings = {
  currencySymbol: "¥",
  hapticsEnabled: true,
  visionEnabled: false,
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

const snapshotFields = {
  items: z.array(itemSchema),
  categories: z.array(categorySchema),
  settings: settingsSchema.transform(
    ({ visionApiKey: _key, ...portable }) => portable,
  ),
};
const backup = z
  .discriminatedUnion("version", [
    z.strictObject({ version: z.literal(1), ...snapshotFields }),
    z.strictObject({
      version: z.literal(2),
      exportedAt: z.iso.datetime(),
      ...snapshotFields,
    }),
  ])
  .refine(({ items, categories }) => {
    const ids = new Map(categories.map((c) => [c.id, c]));
    return (
      ids.size === categories.length &&
      new Set(categories.map((c) => c.name)).size === categories.length &&
      new Set(items.map((i) => i.id)).size === items.length &&
      items.every((i) => ids.has(i.categoryId)) &&
      categories.filter((c) => c.builtin).length === builtins.length &&
      builtins.every((c) => JSON.stringify(ids.get(c.id)) === JSON.stringify(c))
    );
  }, "重复记录、分类引用无效或内置分类已改变");

function parseBackup(json: string) {
  return backup.parse(JSON.parse(json));
}

export class Library extends Dexie {
  declare items: Table<ItemRecord, string>;
  declare categories: Table<CategoryRecord, string>;
  declare settings: Table<AppSettings, string>;
  constructor(name = "WorthIt") {
    // Wait for durable commits before acknowledging writes in Android WebView.
    super(name, { chromeTransactionDurability: "strict" });
    this.version(1).stores({
      items: "id,categoryId,purchaseDate,status,updatedAt",
      categories: "id,&name,order",
      settings: "",
    });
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
    return {
      visionEnabled: false,
      ...settingsSchema.parse(await this.settings.get("app")),
    };
  }
  async saveSettings(value: AppSettings) {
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
    await this.transaction("rw", this.categories, this.items, async () => {
      if ((await this.categories.get(id))?.builtin)
        throw new Error("不可删除内置分类");
      const items = this.items.where("categoryId").equals(id);
      if (moveItems) {
        if (!(await this.categories.get("other"))?.builtin)
          throw new Error("缺少其他分类");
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
    await this.transaction("rw", this.categories, this.items, async () => {
      if (!(await this.categories.get(row.categoryId)))
        throw new Error("分类不存在");
      await this.items.put(row);
    });
  }
  removeItem(id: string) {
    return this.items.delete(id);
  }
  exportBackup() {
    return this.transaction("r", this.tables, async () =>
      JSON.stringify(
        backup.parse({
          version: 2,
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
      exportedAt: snapshot.version === 2 ? snapshot.exportedAt : null,
      itemCount: snapshot.items.length,
      categoryCount: snapshot.categories.length,
    };
  }
  async importBackup(json: string) {
    const snapshot = parseBackup(json);
    // Let any write error escape the transaction so IndexedDB aborts all clears.
    await this.transaction("rw", this.tables, async () => {
      // Credentials and consent belong to the original endpoint. Read them
      // inside this transaction so a concurrent settings change cannot race.
      const local = await this.settings.get("app");
      const settings = { ...snapshot.settings, visionEnabled: false };
      const restored = local?.visionApiKey
        ? {
            ...local,
            hapticsEnabled: settings.hapticsEnabled,
            currencySymbol: settings.currencySymbol,
          }
        : settings;
      await this.items.clear();
      await this.categories.clear();
      await this.settings.clear();
      await this.categories.bulkAdd(snapshot.categories);
      await this.items.bulkAdd(snapshot.items);
      await this.settings.add(restored, "app");
    });
  }
}
export const library = new Library();
