import { library as db } from "../data/library";
import {
  formatCurrency,
  marketAmount,
  decimal,
  type Currency,
} from "../domain/currency";
import {
  type HoldingRecord,
  withoutQuote,
  sameInstrument,
  quoteKey,
} from "../domain/holdings";
import { manualClose, lastClose } from "../services/eodQuotes";
import type { HoldingCandidate } from "../services/holdingScreenshotParser";
import { day } from "../domain/model";

export const markets = {
  CN_A: "A 股",
  HK: "港股",
  US: "美股",
  CN_FUND: "基金",
};
type Market = HoldingRecord["market"];
export const unit = (m: Market): Currency =>
  m === "US" ? "USD" : m === "HK" ? "HKD" : "CNY";
export function draft(h?: HoldingRecord, c?: HoldingCandidate) {
  const market = h?.market ?? c?.market ?? "CN_A";
  return {
    id: h?.id ?? crypto.randomUUID(),
    market,
    symbol: h?.symbol ?? c?.symbol ?? "",
    name: h?.name ?? c?.name ?? "",
    currency: h?.currency ?? c?.currency ?? unit(market),
    shares: h?.shares ?? c?.shares ?? "",
    avgCost:
      h && h.avgCostCents !== undefined
        ? formatCurrency(h.avgCostCents, h.currency)
        : (c?.avgCost ?? ""),
    note: h?.note ?? "",
    price: "",
    date: "",
    selected: !c,
  };
}
export type Draft = ReturnType<typeof draft>;
export function endDate(m: Market) {
  return lastClose(m, new Date());
}
function validDate(m: Market, date: string) {
  return (
    day.safeParse(date).success &&
    date <= endDate(m) &&
    lastClose(m, new Date(date + (m === "US" ? "T22:00Z" : "T10:00Z"))) === date
  );
}
export function preview(price: string, d: Draft) {
  try {
    return marketAmount(price, d.shares, "1", d.currency);
  } catch {
    return undefined;
  }
}
export class PositionError extends Error {
  constructor(
    readonly field: "symbol" | "shares" | "avgCost" | "price" | "date",
    message: string,
  ) {
    super(message);
  }
}

function position(d: Draft, old?: HoldingRecord): HoldingRecord {
  const { market, currency, id, shares, price, date, avgCost } = d;
  const symbol = d.symbol.trim().toUpperCase();
  const pattern = {
    US: /^[A-Z]{1,6}(?:\.[A-Z])?$/,
    HK: /^\d{5}$/,
    CN_A: /^(?:[03468]\d{5}|92\d{4})$/,
    CN_FUND: /^\d{6}$/,
  };
  if (!pattern[market].test(symbol))
    throw new PositionError("symbol", "请核对市场和代码");
  if (!decimal.safeParse(shares).success)
    throw new PositionError("shares", "请输入大于零的份额");
  if (
    avgCost &&
    !(currency === "JPY" ? /^\d+$/ : /^\d+(?:\.\d{1,2})?$/).test(avgCost)
  )
    throw new PositionError(
      "avgCost",
      currency === "JPY"
        ? "日元成本请填整数"
        : "成本单价最多两位小数，请手动核对",
    );
  const avgCostCents = !avgCost
    ? undefined
    : Number(avgCost) === 0
      ? 0
      : marketAmount(avgCost, "1", "1", currency);
  if (avgCostCents && preview(avgCost, d) === undefined)
    throw new PositionError("avgCost", "请核对成本与份额");
  if (price || date) {
    const validPrice =
      decimal.safeParse(price).success && preview(price, d) !== undefined;
    if (!validDate(market, date) || !validPrice)
      throw new PositionError(
        validPrice ? "date" : "price",
        "请填写有效收盘价和已结束的交易日",
      );
  }
  const row = {
    id,
    market,
    currency,
    symbol,
    name: d.name.trim() || symbol,
    shares,
    avgCostCents,
    note: d.note.trim() || undefined,
    updatedAt: Math.max(Date.now(), (old?.updatedAt ?? 0) + 1),
  };
  const next = { ...old, ...row };
  if (old && !sameInstrument(old, next)) return withoutQuote(next);
  if (next.latestClose && preview(next.latestClose, d) === undefined)
    throw new PositionError("shares", "请核对市值");
  return next;
}

// Revalidate an attempted row without running a transaction.
export function inputError(d: Draft, old?: HoldingRecord) {
  try {
    position(d, old);
  } catch (error) {
    if (error instanceof PositionError) return error;
  }
}

export async function savePosition(
  d: Draft,
  old?: HoldingRecord,
  remove = false,
) {
  const row = remove ? old! : position(d, old);
  await db.transaction(
    "rw",
    [db.settings, db.marketChecks, db.holdings],
    async () => {
      if (!(await db.preferences()).investmentsEnabled)
        throw Error("持仓视图已关闭");
      const current = await db.holdings.get(row.id);
      if (
        current?.updatedAt !== old?.updatedAt ||
        JSON.stringify(current) !== JSON.stringify(old)
      )
        throw Error("持仓已变化，请重新打开核对");
      if (remove) {
        await db.marketChecks.delete(quoteKey(row.id));
        return db.holdings.delete(row.id);
      }
      const other = (await db.holdings.toArray()).find(
        (h) =>
          h.id !== row.id &&
          h.market === row.market &&
          h.symbol.toUpperCase() === row.symbol,
      );
      if (other)
        throw Error("已有相同代码 · " + other.shares + " 份，请返回编辑原持仓");
      await db.saveHolding(row);
      if (d.price) await manualClose(db, row.id, d.date, d.price);
    },
  );
}
