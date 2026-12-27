import type { Table } from "dexie";
import { z } from "zod";
import { imageTags } from "../domain/tagTaxonomy";
import type { ItemRecord } from "../domain/model";
import { affinityKeys, type TagInput } from "../services/tagRecommender";

export const categoryAffinitySchema = z.strictObject({
  key: z.string().min(1),
  categoryId: z.string().min(1),
  count: z.int().positive(),
});
type Row = z.infer<typeof categoryAffinitySchema>;
export type CategoryTable = Table<Row, [string, string]>;

// Persist only a known object class, never arbitrary model output.
export function objectClass(input: TagInput) {
  const best = input.imageLabels?.find((l) => l.confidence >= 0.8);
  return (
    best &&
    imageTags.find(([pattern]) => pattern.test(best.label.toLowerCase()))?.[1]
  );
}
function keys(input: TagInput, visual?: string) {
  const roots = affinityKeys(input).filter(
    (k) => !k.startsWith("category:") && k !== "channel:其他",
  );
  if (visual) roots.push("object:" + visual);
  return roots;
}

export async function updateCategories(
  table: CategoryTable,
  removed: ItemRecord[],
  added: ItemRecord[],
) {
  const deltas = new Map<string, Row>();
  function collect(item: ItemRecord, delta: number) {
    if (item.categoryId === "other") return;
    for (const key of keys(item, item.objectClass)) {
      const id = JSON.stringify([key, item.categoryId]);
      deltas.set(id, {
        key,
        categoryId: item.categoryId,
        count: (deltas.get(id)?.count ?? 0) + delta,
      });
    }
  }
  removed.forEach((row) => collect(row, -1));
  added.forEach((row) => collect(row, 1));
  const rows = [...deltas.values()].filter((r) => r.count);
  if (!rows.length) return;
  const ids = rows.map(({ key, categoryId }): [string, string] => [
    key,
    categoryId,
  ]);
  const prior = await table.bulkGet(ids);
  const drop: [string, string][] = [],
    put: Row[] = [];
  rows.forEach((row, i) => {
    row.count += prior[i]?.count ?? 0;
    if (row.count < 0 && !prior[i]) return; // Legacy unindexed items have no contribution to remove.
    if (row.count < 0) throw Error("分类统计不一致");
    if (row.count) put.push(row);
    else drop.push(ids[i]);
  });
  if (drop.length) await table.bulkDelete(drop);
  if (put.length) await table.bulkPut(put);
}

export async function learnedCategory(table: CategoryTable, input: TagInput) {
  const scores = new Map<string, number>();
  const evidence = new Set<string>();
  await table
    .where("key")
    .anyOf(keys(input, objectClass(input)))
    .each(({ key, categoryId, count }) => {
      const channel = key.startsWith("channel:");
      if (!channel) evidence.add(categoryId);
      scores.set(
        categoryId,
        (scores.get(categoryId) ?? 0) +
          (channel ? 0.25 : key.startsWith("store:") ? 2 : 4) *
            Math.log2(count + 1),
      );
    });
  const [first, second] = [...scores]
    .filter(([id]) => evidence.has(id))
    .sort((a, b) => b[1] - a[1]);
  return first && first[1] >= (second?.[1] ?? 0) + 1 ? first[0] : undefined;
}
