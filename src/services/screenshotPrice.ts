import type { priceParts } from "./priceLayout";
import { currencies, fromHundredths, type Currency } from "../domain/currency";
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
const units = new Map<string, Currency>([
  ["人民币", "CNY"],
  ["元", "CNY"],
  ["RMB", "CNY"],
  ["CNY", "CNY"],
  ["CN¥", "CNY"],
  ["JP¥", "JPY"],
  ["JPY", "JPY"],
  ["日元", "JPY"],
  ["日圆", "JPY"],
  ["日币", "JPY"],
  ["円", "JPY"],
  ["USD", "USD"],
  ["美元", "USD"],
  ["美金", "USD"],
  ["US$", "USD"],
  ["HKD", "HKD"],
  ["港币", "HKD"],
  ["港元", "HKD"],
  ["HK$", "HKD"],
  ["GBP", "GBP"],
  ["英镑", "GBP"],
  ["£", "GBP"],
  ["EUR", "EUR"],
  ["欧元", "EUR"],
  ["€", "EUR"],
]);
export function isCurrencyMarker(text: string) {
  return units.has(text.toUpperCase()) || /^\p{Sc}$/u.test(text);
}
export function orderCurrency({
  digits,
  markers,
}: ReturnType<typeof priceParts>): Currency | undefined {
  if (!digits) return;
  return explicitUnit(markers);
}
export function explicitUnit(markers: string[]): Currency | undefined {
  let unit: Currency | undefined;
  for (const m of markers) {
    if (m === "¥" || m === "$") continue;
    const next = units.get(m);
    if (!next || (unit && unit !== next)) return;
    unit = next;
  }
  if (markers.includes("¥") && unit !== "JPY" && unit !== "CNY") return;
  if (markers.includes("$") && unit !== "USD" && unit !== "HKD") return;
  return unit;
}

// Arithmetic is valid only if the intersection of permitted units is
// nonempty. This never supplies a guessed currency to the draft.
export function comparableAmounts(
  ...values: ({ markers: string[] } | undefined)[]
) {
  const markers = values.flatMap((value) => value?.markers ?? []);
  return currencies.some(
    (unit) =>
      orderCurrency({
        markers: [...markers, unit],
        digits: "1",
        markerOnly: false,
      }) === unit,
  );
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
