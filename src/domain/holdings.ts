import { z } from "zod";
import {
  currency,
  decimal,
  marketAmount,
  type Currency,
  type Rates,
} from "./currency";
import { day, type ItemRecord } from "./model";
import { add } from "./cost";
import { computePortfolioValuation } from "./valuation";
const text = z.string().trim().min(1);
const cents = z.int().nonnegative();
export const holdingSchema = z
  .strictObject({
    id: text,
    market: z.enum(["CN_A", "HK", "US", "CN_FUND"]),
    symbol: text,
    name: text,
    shares: decimal,
    avgCostCents: cents,
    currency,
    latestClose: decimal.optional(),
    latestCloseCents: cents.optional(),
    latestCloseDate: day.optional(),
    previousClose: decimal.optional(),
    previousCloseCents: cents.optional(),
    checkedThrough: day.optional(),
    updatedAt: cents,
    note: z.string().optional(),
  })
  .refine(
    (h) =>
      (h.latestClose === undefined) === (h.latestCloseDate === undefined) &&
      (h.latestClose !== undefined || h.previousClose === undefined) &&
      h.latestCloseCents ===
        (h.latestClose === undefined
          ? undefined
          : marketAmount(h.latestClose, "1", "1", h.currency)) &&
      h.previousCloseCents ===
        (h.previousClose === undefined
          ? undefined
          : marketAmount(h.previousClose, "1", "1", h.currency)),
  );
export type HoldingRecord = z.infer<typeof holdingSchema>;
export function quoteKey(id: string) {
  return "eod:" + id;
}
export function sameInstrument(a: HoldingRecord, b: HoldingRecord) {
  return (
    a.market === b.market && a.symbol === b.symbol && a.currency === b.currency
  );
}
export function withoutQuote({
  latestClose,
  latestCloseDate,
  latestCloseCents,
  previousClose,
  previousCloseCents,
  checkedThrough,
  ...position
}: HoldingRecord) {
  return position;
}
export const snapshotSchema = z
  .strictObject({
    date: day,
    baseCurrency: currency.optional(),
    cashFlowNetCents: z.int(),
    durableMarketCents: cents,
    holdingsMarketCents: cents,
    totalNetWorthCents: z.int(),
  })
  .refine(
    (s) =>
      s.totalNetWorthCents ===
      add(add(s.cashFlowNetCents, s.durableMarketCents), s.holdingsMarketCents),
  );
export type NetWorthSnapshotRecord = z.infer<typeof snapshotSchema>;
export function holdingValue(
  h: HoldingRecord,
  rate = "1",
  base: Currency = h.currency,
) {
  if (!h.latestClose) return null;
  const value = (price: string) => marketAmount(price, h.shares, rate, base);
  const marketCents = value(h.latestClose);
  return {
    marketCents,
    changeCents: h.previousClose ? marketCents - value(h.previousClose) : null,
  };
}
export function snapshot(
  date: string,
  cashFlowNetCents: number,
  items: readonly ItemRecord[],
  holdings: readonly HoldingRecord[],
  rates: Rates,
  base: Currency = "CNY",
) {
  const durableMarketCents = computePortfolioValuation(
    items,
    date,
    "retention",
    rates,
  ).totalCurrentMarketCents;
  let holdingsMarketCents = 0;
  for (const h of holdings) {
    if (!h.latestCloseDate || h.latestCloseDate > date) continue;
    const rate = h.currency === base ? "1" : rates[h.currency];
    if (!rate) throw Error("缺少持仓汇率");
    holdingsMarketCents = add(
      holdingsMarketCents,
      holdingValue(h, rate, base)!.marketCents,
    );
  }
  return snapshotSchema.parse({
    date,
    cashFlowNetCents,
    durableMarketCents,
    holdingsMarketCents,
    totalNetWorthCents: add(
      add(cashFlowNetCents, durableMarketCents),
      holdingsMarketCents,
    ),
  });
}
