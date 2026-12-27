import { fromHundredths, type Currency } from "../domain/currency";
import type {
  OcrResult,
  OrderScreenshotParseResult,
} from "./orderScreenshotTypes";

type Price = Pick<
  OrderScreenshotParseResult,
  "purchasePriceCents" | "priceCurrency"
>;

// Inspect only the value of the winning field. An unknown annotation, a
// second amount or two different units cannot supply reliable evidence.
export function orderCurrency(
  value: string,
  channel: string | null,
): Price["priceCurrency"] {
  const match = value.trim().match(
    /^[:\s]*(CNY|RMB|人民币|JPY|日元|日圆|日币|円)?\s*(¥)?\s*\d[\d,.]*\s*(CNY|RMB|人民币|元|JPY|日元|日圆|日币|円)?$/i,
  );
  if (!match) return;
  const [, prefix, sign, suffix] = match;
  const unit = (marker: string) =>
    /^(JPY|日元|日圆|日币|円)$/i.test(marker) ? "JPY" : "CNY";
  if (prefix && suffix && unit(prefix) !== unit(suffix)) return;
  if (prefix || suffix) return unit(prefix || suffix);
  if (sign && channel && /^(京东|淘宝|天猫|拼多多|闲鱼)$/.test(channel))
    return "CNY";
}

export function screenshotPrice(order: Price, target: Currency): number | null;
// Older clients pass an OCR image argument. Its contents never participate
// in conversion. All currency evidence comes from the parser.
export function screenshotPrice(
  raw: OcrResult,
  order: Price,
  target: Currency,
): number | null;
export function screenshotPrice(
  ...args: [Price, Currency] | [OcrResult, Price, Currency]
) {
  const [order, target] =
    args.length === 2 ? args : ([args[1], args[2]] as const);
  if (order.purchasePriceCents === null || order.priceCurrency !== target)
    return null;
  return fromHundredths(order.purchasePriceCents, target) ?? null;
}
