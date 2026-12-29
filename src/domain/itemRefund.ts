import type { CashFlowRecord } from "./cashflow";
import { convert, tryConvert, validLock } from "./currency";
import { day, type ItemRecord } from "./model";

export type RefundInput = Pick<CashFlowRecord, "id" | "date" | "amountCents">;

export function sameLock(
  item: ItemRecord | CashFlowRecord,
  row: ItemRecord | CashFlowRecord,
) {
  return (
    row.currency === item.currency &&
    row.baseCurrency === item.baseCurrency &&
    row.fxRateToBase === item.fxRateToBase
  );
}

// Cash receipts keep their individual values. For the purchase basis, convert
// the remaining original units once, independent of how the refund was split.
// Historical credits with their own lock still reduce the base balance directly.
export function applyRefundToBasis(
  balance: { item: ItemRecord; remainingCents: number; minor: number },
  flow: CashFlowRecord,
  cashMinor: number,
) {
  const { item, remainingCents, minor } = balance;
  if (!sameLock(item, flow)) {
    if (cashMinor > minor) return false;
    balance.minor -= cashMinor;
    return true;
  }
  const next = remainingCents - flow.amountCents;
  if (next < 0) return false;
  const credit = convert(remainingCents, item) - convert(next, item);
  if (credit > minor) return false;
  balance.remainingCents = next;
  balance.minor -= credit;
  return true;
}

// Retain questionable historical rows for inspection and undo. Never guess
// original units from another currency or silently grant extra headroom.
export function itemRefunds(
  item: ItemRecord,
  flows: readonly CashFlowRecord[],
) {
  const refunds = flows
    .filter((f) => f.category === "refund" && f.linkedItemId === item.id)
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const blocked = (error: string) => ({ refunds, remainingCents: 0, error });
  if (item.isReceivedGift) return blocked("获赠物品没有购入实付");
  if (!validLock(item)) return blocked("请核对原单汇率");
  let remainingCents = item.purchasePrice;
  if (tryConvert(item.purchasePrice, item) === undefined)
    return blocked("请核对原单金额与锁定汇率");
  for (const f of refunds) {
    if (f.ownerId !== item.ownerId) return blocked("退款归属与原单不一致");
    if (!day.safeParse(f.date).success || f.date < item.purchaseDate)
      return blocked("退款到账日不能早于购入日");
    if (!sameLock(item, f)) return blocked("请核对退款币种与原单锁定汇率");
    if (f.amountCents <= 0) return blocked("退款金额须大于零");
    remainingCents -= f.amountCents;
    if (remainingCents < 0) return blocked("退款超过原单可退金额");
  }
  return { refunds, remainingCents, error: undefined };
}
