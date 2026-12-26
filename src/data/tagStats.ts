import type { Table } from "dexie";
import { z } from "zod";
import type { ItemRecord } from "../domain/model";
import { affinityKeys } from "../services/tagRecommender";

export const affinitySchema = z.strictObject({
  key: z.string().min(1),
  tag: z.string().min(1),
  count: z.int().positive(),
});
export type Affinity = z.infer<typeof affinitySchema>;
export type AffinityTable = Table<Affinity, [string, string]>;
type Input = Parameters<typeof affinityKeys>[0];

// Bound fan-out per item, not global rows. Evicting a shared key would make
// later edits subtract contributions that were already evicted.
function keys(input: Input) {
  return [...new Set(affinityKeys(input))].slice(0, 24);
}

export async function historyStats(table: AffinityTable, input: Input) {
  const stats = new Map<string, number>();
  await table
    .where("key")
    .anyOf(keys(input))
    .each(({ tag, count }) => {
      stats.set(tag, (stats.get(tag) ?? 0) + count);
    });
  return stats;
}

export async function updateAffinity(
  table: AffinityTable,
  removed: readonly ItemRecord[],
  added: readonly ItemRecord[],
) {
  const changes = new Map<string, Affinity>();
  function collect(item: ItemRecord, delta: number) {
    if (!item.tags.length) return;
    for (const key of keys(item)) {
      for (const tag of item.tags) {
        const id = JSON.stringify([key, tag]);
        changes.set(id, {
          key,
          tag,
          count: (changes.get(id)?.count ?? 0) + delta,
        });
      }
    }
  }
  for (const item of removed) collect(item, -1);
  for (const item of added) collect(item, 1);
  const rows = [...changes.values()].filter((r) => r.count !== 0);
  if (!rows.length) return;
  const ids = rows.map(({ key, tag }): [string, string] => [key, tag]);
  const previous = await table.bulkGet(ids);
  const deletes: [string, string][] = [],
    writes: Affinity[] = [];
  rows.forEach((row, i) => {
    row.count += previous[i]?.count ?? 0;
    if (row.count < 0) throw Error("标签统计不一致，请从备份恢复");
    if (!row.count) deletes.push(ids[i]);
    else writes.push(row);
  });
  if (deletes.length) await table.bulkDelete(deletes);
  if (writes.length) await table.bulkPut(writes);
}
