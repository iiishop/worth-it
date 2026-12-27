import type { priceParts } from "./priceLayout";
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
  { digits, markers }: ReturnType<typeof priceParts>,
  channel: string | null,
  payment = false,
): Price["priceCurrency"] {
  if (!digits) return;
  let currency: Price["priceCurrency"];
  const sign = markers.includes("¥");
  for (const marker of markers) {
    if (marker === "¥") continue;
    const unit = /^(JPY|日元|日圆|日币|円)$/.test(marker)
      ? "JPY"
      : /^(CNY|RMB|人民币|元)$/.test(marker)
        ? "CNY"
        : undefined;
    if (!unit || (currency && currency !== unit)) return;
    currency = unit;
  }
  if (currency) return currency;
  if (payment && (sign || channel === "微信支付" || channel === "支付宝"))
    return "CNY";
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
