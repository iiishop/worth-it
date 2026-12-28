import { cashFlowSchema, type CashFlowRecord } from "../domain/cashflow";
import type { Locked } from "../domain/currency";

type Income = Extract<CashFlowRecord, { direction: "income" }>["category"];
type Expense = Extract<
  CashFlowRecord,
  { direction: "non_living_outflow" }
>["category"];
export const incomeTypes: Record<Income, string> = {
  salary: "工资",
  bonus: "奖金",
  freelance: "副业",
  gift_in: "红包",
  refund: "退款",
  resale: "闲置回血",
  investment_gain: "投资收益",
  other_in: "其他入账",
};
export const expenses: Record<Expense, string> = {
  investment_loss: "投资亏损",
  transfer_out: "借出/转账",
  loss_damage: "丢失损耗",
  other_out: "其他出账",
};
export const flowNames = { ...incomeTypes, ...expenses, recurring: "周期扣费" };
export type Selection = {
  direction: "living" | CashFlowRecord["direction"];
  income: Income;
  non_living_outflow: Expense;
};
export const defaultSelection: Selection = {
  direction: "living",
  income: "salary",
  non_living_outflow: "investment_loss",
};
export function actionLabel(s: Selection) {
  return s.direction === "living"
    ? "记一笔"
    : s.direction === "income"
      ? "记入账"
      : "记非消费出账";
}
export function makeFlow(
  d: {
    id: string;
    potBalanceId?: string;
    selection: Selection;
    date: string;
    ownerId: string;
    tags?: string[];
    note: string;
  },
  amountCents: number,
  lock: Required<Locked>,
) {
  const { selection, id, date, ownerId, tags = [], note } = d;
  const { direction } = selection;
  if (direction === "living" || amountCents <= 0)
    throw RangeError("请填写正金额");
  return cashFlowSchema.parse({
    potBalanceId: d.potBalanceId,
    currency: lock.currency,
    baseCurrency: lock.baseCurrency,
    fxRateToBase: lock.fxRateToBase,
    id,
    date,
    ownerId,
    tags,
    note: note.trim() || undefined,
    direction,
    category: selection[direction],
    amountCents,
  });
}
