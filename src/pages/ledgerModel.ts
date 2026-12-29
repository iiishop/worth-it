import type {
  AccountRecord,
  PotRecord,
  PotBalanceRecord,
} from "../domain/accountModel";
import {
  flowAmount,
  cashFlowSummary,
  type CashFlowRecord,
} from "../domain/cashflow";
import { purchase } from "../domain/currency";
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
      base: flowAmount(row),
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
function inScope(row: Entry, filter: { owner: string; tag: string }) {
  return (
    (!filter.owner || row.ownerId === filter.owner) &&
    (!filter.tag || row.tags.includes(filter.tag))
  );
}
export function ledgerMonth(
  items: ItemRecord[],
  flows: CashFlowRecord[],
  month: string,
  today: string,
  filter: { owner: string; tag: string },
) {
  const within = (row: Entry, date: string) =>
    date.startsWith(month + "-") && date <= today && inScope(row, filter);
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

export function todaySpending(
  items: ItemRecord[],
  flows: CashFlowRecord[],
  today: string,
  filter: { owner: string; tag: string },
) {
  const purchases = items.filter(
    (i) =>
      i.purchaseDate === today && i.purchasePrice > 0 && inScope(i, filter),
  );
  const charges = flows.filter(
    (f) => f.date === today && f.direction === "living" && inScope(f, filter),
  );
  return {
    rows: [...charges, ...purchases],
    amount: cashFlowSummary(purchases, charges, today, today).livingCents,
  };
}

// A card can leave the payment picker without losing its historical postings.
export function ledgerAccounts(
  accounts: Pick<AccountRecord, "id" | "name" | "last4">[],
  pots: Pick<PotRecord, "id" | "name" | "accountId">[],
  balances: Pick<PotBalanceRecord, "id" | "potId" | "currency">[],
) {
  const cards = new Map(accounts.map((card) => [card.id, card]));
  const pockets = new Map(pots.map((pot) => [pot.id, pot]));
  const labels = new Map<
    string,
    { currency: PotBalanceRecord["currency"]; path: string }
  >();
  for (const balance of balances) {
    const pot = pockets.get(balance.potId);
    const card = pot && cards.get(pot.accountId);
    if (!pot || !card) continue;
    const suffix = card.last4 ? " ••" + card.last4 : "";
    labels.set(balance.id, {
      currency: balance.currency,
      path: card.name + suffix + " · " + pot.name + " · " + balance.currency,
    });
  }
  return labels;
}

export function accountLabel(
  row: Pick<Entry, "potBalanceId" | "currency">,
  accounts: ReturnType<typeof ledgerAccounts> | null | undefined,
) {
  if (!row.potBalanceId) return "只记账 · 未关联账户";
  if (accounts === undefined) return "正在读取账户";
  if (accounts === null) return "账户读取失败";
  const slot = accounts.get(row.potBalanceId);
  return slot && slot.currency === (row.currency ?? "CNY")
    ? slot.path
    : "关联账户不可用";
}
