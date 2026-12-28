import type { OcrLine } from "../orderScreenshotTypes";
export function detectChannel(rows: OcrLine[], hint: string | null) {
  const has = (re: RegExp) =>
    rows.some((r) => re.test(r.text.replace(/\s/g, "")));
  if (has(/^(卖家昵称|成交价)/)) return "闲鱼";
  if (has(/^(拼单时间|拼多多$)/)) return "拼多多";
  if (has(/^(京东秒送$|京豆$)/)) return "京东";
  if (hint && hint !== "拼多多") return hint;
  if (has(/^支付宝交易号/) && has(/^(创建时间|商品总价|实付款)/)) return "淘宝";
  if (has(/^创建时间/) && has(/^支付优惠/) && has(/^实付款/)) return "淘宝";
  return hint;
}
const platformLabel = /^(闲鱼|京东|淘宝|天猫|拼多多)$/;
// These markers may supply a fact but cannot authorize adjacent text.
const markers: [string, RegExp][] = [
  [
    "拼多多",
    /^(?:多多支付|\p{L}+拼单|来拼小圈|拼单时间(?:[:\s\d./年月日-]*))$/u,
  ],
  ["闲鱼", /^(?:感谢使用闲鱼|卖家昵称|成交价)/],
  ["京东", /^(?:秒送|JD)$/i],
];
export function platformFact(text: string) {
  if (platformLabel.test(text)) return text;
  return markers.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}
export const channels: [string, RegExp][] = [
  ["闲鱼", /闲鱼|卖家昵称|成交价/],
  ["拼多多", /拼多多|多多支付|拼单时间|来拼小圈/],
  ["京东", /京东|秒送|\bJD\b/i],
  ["天猫", /天猫/],
  ["淘宝", /淘宝/],
];
