import { cashFlowSummary, type CashFlowRecord } from "../domain/cashflow";
import { purchase, convert } from "../domain/currency";
import type { ItemRecord } from "../domain/model";
import { flowNames } from "./flowDraft";

export const itemTypes = {
  durable: "耐用品",
  consumable: "消耗品",
  instant: "即时消费",
};
type Entry = ItemRecord | CashFlowRecord;
export function entryInfo(row: Entry) {
  if ("direction" in row)
    return {
      date: row.date,
      title: flowNames[row.category],
      type: row.category,
      direction: row.direction,
      base: convert(row.amountCents, row),
      original: row.amountCents,
    };
  return {
    date: row.purchaseDate,
    title: row.name,
    type: row.itemKind,
    direction: "living",
    base: purchase(row),
    original: row.purchasePrice,
  };
}
export function ledgerMonth(
  items: ItemRecord[],
  flows: CashFlowRecord[],
  month: string,
  today: string,
  filter: { owner: string; tag: string },
) {
  const within = (row: Entry, date: string) =>
    date.startsWith(month + "-") &&
    date <= today &&
    (!filter.owner || row.ownerId === filter.owner) &&
    (!filter.tag || row.tags.includes(filter.tag));
  const purchases = items
    .filter((i) => within(i, i.purchaseDate))
    .sort(
      (a, b) =>
        (b.occurredTime ?? "").localeCompare(a.occurredTime ?? "") ||
        b.createdAt - a.createdAt,
    );
  const postings = flows.filter((f) => within(f, f.date));
  const groups = new Map<
    string,
    { items: ItemRecord[]; flows: CashFlowRecord[] }
  >();
  function group(date: string) {
    let g = groups.get(date);
    if (!g) {
      g = { items: [], flows: [] };
      groups.set(date, g);
    }
    return g;
  }
  for (const i of purchases) group(i.purchaseDate).items.push(i);
  for (const f of postings) group(f.date).flows.push(f);
  const dates = [...groups.keys()].sort().reverse();
  return {
    total: cashFlowSummary(purchases, postings, month + "-01", today),
    days: dates.map((date) => {
      const { items, flows } = groups.get(date)!;
      return {
        date,
        total: cashFlowSummary(items, flows, date, date),
        rows: [...flows, ...items],
      };
    }),
  };
}
