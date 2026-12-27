import { fromHundredths, type Currency } from "../domain/currency";
import type {
  OcrResult,
  OrderScreenshotParseResult,
} from "./orderScreenshotTypes";
import { toFen } from "./shareText";

// The order parser ranks amounts in hundredths, without a currency. Bind
// the selected amount to the same printed currency before it can be used.
export function screenshotPrice(
  raw: OcrResult,
  {
    purchasePriceCents: cents,
    channel,
    itemKind,
  }: Pick<
    OrderScreenshotParseResult,
    "purchasePriceCents" | "itemKind" | "channel"
  >,
  target: Currency,
) {
  if (cents === null) return null;
  const rows = raw.lines.map((l) => l.text.normalize("NFKC"));
  const text = rows.join("\n");
  if (/[$€£]|美元|港元|港币|欧元|英镑|USD|HKD|EUR|GBP/i.test(text)) return null;
  const yen = /JPY|日元|円/i.test(text);
  const yuan = /CNY|RMB|人民币|(?<!日)元/i.test(text);
  if (yen && yuan) return null;
  // A bare yen/yuan sign does not distinguish currencies outside the
  // domestic order/payment context.
  if (
    !yen &&
    !yuan &&
    itemKind !== "instant" &&
    !/^(京东|淘宝|天猫|拼多多|闲鱼)$/.test(channel ?? "")
  )
    return null;
  if (target !== (yen ? "JPY" : "CNY")) return null;
  const wallet =
    itemKind === "instant" && (channel === "微信支付" || channel === "支付宝");
  const matched = rows.some((row) => {
    if (yen && !/JPY|日元|円/i.test(row)) return false;
    if (!yen && !wallet && !/CNY|RMB|人民币|元|¥/i.test(row)) return false;
    const tokens = row.match(/\d[\d,.]*/g) ?? [];
    if (yen && tokens.length !== 1) return false;
    return tokens.some((token) => toFen(token) === cents);
  });
  return matched ? (fromHundredths(cents, target) ?? null) : null;
}
