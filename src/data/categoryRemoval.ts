import type { BurnPool } from "../domain/burnPool";
import type { CategoryRecord, ItemRecord } from "../domain/model";
import type { RecurringChargeRecord } from "../domain/recurring";
import { library, type Library } from "./library";

export class StaleCategoryError extends Error {
  constructor() {
    super("分类或关联记录已变化");
    this.name = "StaleCategoryError";
  }
}

export type CategoryImpactSource = {
  items: readonly Pick<ItemRecord, "id" | "categoryId" | "name">[];
  charges?: readonly Pick<
    RecurringChargeRecord,
    "id" | "categoryId" | "name"
  >[];
  pools?: readonly Pick<BurnPool, "id" | "categoryId" | "name">[];
};

export type CategoryRemovalImpact = {
  category: CategoryRecord;
  itemIds: string[];
  chargeIds: string[];
  poolIds: string[];
  itemNames: string[];
  chargeNames: string[];
  poolNames: string[];
  itemCount: number;
  chargeCount: number;
  poolCount: number;
  totalCount: number;
};

function sameIds(actual: readonly string[], expected: readonly string[]) {
  if (actual.length !== expected.length) return false;
  const sorted = [...actual].sort();
  return sorted.every((id, index) => id === expected[index]);
}

function namesOf(rows: readonly { name: string }[]) {
  return rows.map((row) => row.name.trim()).filter(Boolean);
}

export function summarizeCategoryRemoval(
  category: CategoryRecord,
  source: CategoryImpactSource,
): CategoryRemovalImpact {
  const items = source.items.filter((row) => row.categoryId === category.id);
  const charges = (source.charges ?? []).filter(
    (row) => row.categoryId === category.id,
  );
  const pools = (source.pools ?? []).filter(
    (row) => row.categoryId === category.id,
  );
  const itemIds = items.map((row) => row.id).sort();
  const chargeIds = charges.map((row) => row.id).sort();
  const poolIds = pools.map((row) => row.id).sort();
  return {
    category,
    itemIds,
    chargeIds,
    poolIds,
    itemNames: namesOf(items),
    chargeNames: namesOf(charges),
    poolNames: namesOf(pools),
    itemCount: itemIds.length,
    chargeCount: chargeIds.length,
    poolCount: poolIds.length,
    totalCount: itemIds.length + chargeIds.length + poolIds.length,
  };
}

export async function removeCategoryWithGuard(
  impact: CategoryRemovalImpact,
  db: Library = library,
) {
  const { category, itemIds, chargeIds, poolIds } = impact;
  if (category.builtin) throw new Error("不可删除内置分类");
  const hasReferences =
    itemIds.length > 0 || chargeIds.length > 0 || poolIds.length > 0;
  await db.transaction("rw", db.itemWriteTables, async () => {
    const [current, items, charges, pools] = await Promise.all([
      db.categories.get(category.id),
      db.items.where("categoryId").equals(category.id).primaryKeys(),
      db.charges.where("categoryId").equals(category.id).primaryKeys(),
      db.pools.where("categoryId").equals(category.id).primaryKeys(),
    ]);
    if (
      JSON.stringify(current) !== JSON.stringify(category) ||
      !sameIds(items, itemIds) ||
      !sameIds(charges, chargeIds) ||
      !sameIds(pools, poolIds)
    ) {
      throw new StaleCategoryError();
    }
    if (hasReferences) await db.moveToOtherAndRemove(category.id);
    else await db.removeCategory(category.id);
  });
}
