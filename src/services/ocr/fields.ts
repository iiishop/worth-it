import type { OcrLine } from "../orderScreenshotTypes";
import { linked } from "../receiptLayout";
import { orderCurrency } from "../screenshotPrice";
import { priceParts, assemblePrices, type PriceCell } from "../priceLayout";

// Financial roles are independent of document type. Match whole role stems
// before short ones to keep an amount's qualifiers in its own cell.
export const actual =
  /(?:订单|原)?(?:(?:实际(?:支付|付款|扣款)|实付|已付|已支付)(?:款|金额)?|(?:支付|付款|消费|扣款|交易)金额|成交价)/;
export const due = /(?:应付|待付|需付)(?:款|金额)?/;
export const current =
  /(?:当前|即时|现在|现售)(?:售价|价格?|卖价)|现价|(?<![原促])售价/;
export const offer = /(?:活动|促销|折后|券后|优惠|特惠)价|到手价?/;
export const original =
  /(?:商品|订单|餐品)(?:总价|总额|金[额額]|小计)|原价|划线价|小计/;
export const benefit =
  /(?:支付|商家|平台)?优惠(?!价)(?:金额|合计)?|共减|已减|(?:\p{Script=Han}+)?抵扣|折扣|立减|减免/u;
export const shipping = /(?:配送|运输|运|快递|邮)费/;
export const net = /退款后(?:实付|支付|金额)|净(?:支出|额)/;
export const refund =
  /(?:部分|全额|实际|累计|已)?退款(?:金额|额)?|已退(?:还|回)?/;
export const total = /(?:订单)?(?:合计|总计)/;
export const completed =
  /^(?:(?:交易|支付|付款|订单|扣款)(?:状态|结果)?[:\s]*)?(?:(?:交易|支付|付款|扣款)?(?:成功|完成)|已(?:支付|付款|扣款))$/;
export const obligation =
  /^(?:(?:交易|支付|付款|订单|扣款)?(?:状态|结果)[:\s]*)?(?:(?:等待|待|还需|尚未|未|请|去).*(?:付款|支付|结算|扣款)|(?:扣款|扣费|支付|付款|交易)(?:已)?(?:失败|未成功|倒计时|剩余|超时|截止)|剩余.*(?:支付|付款).*时间)/;
export const merchantLabel =
  /^(?:店铺|商家|商户|卖家|卖方|销售方|收款方|收款商户)(?:全称|名称)?(?:[:\s]+|$)/;
export const productLabel = /^(?:商品|物品|产品)(?:名称|名|标题)?(?:[:\s]+|$)/;
export const declaration =
  /^(?:(?:订单|结算|交易|支付|付款|金额|价格|标价|计价|货币|报价|显示))?(?:币种|单位|货币|币别)[:\s]*/;
const nonPurchase =
  /^(?:(?:常见|常用)问题|(?:帮助|客服)(?:中心|文档)|(?:支付|付款|费用|价格|交易|订单|计费)(?:计算)?(?:说明|示例|指南|教程|帮助)|示例[:\s]|(?:案例|示范|演示)(?:[:\s]|$))/;
export function nonTransaction(rows: OcrLine[]) {
  for (const row of rows) {
    if (nonPurchase.test(row.text)) return true;
    if (actual.test(row.text) || completed.test(row.text)) break;
  }
  return false;
}
export function bareDeclaration(text: string) {
  return declaration.test(text) && !text.replace(declaration, "");
}
export function documentUnit(rows: OcrLine[], blocked: ReadonlySet<OcrLine>) {
  const units = new Set(
    rows.flatMap((r, i) => {
      if (blocked.has(r) || !declaration.test(r.text)) return [];
      const value = r.text.replace(declaration, "");
      const next = rows[i + 1];
      const raw =
        value ||
        (next && !blocked.has(next) && linked(r, next) ? next.text : "");
      const parts = priceParts(raw);
      return parts.markerOnly ? [orderCurrency({ ...parts, digits: "1" })] : [];
    }),
  );
  return units.size === 1 ? [...units][0] : undefined;
}
export function perUnit(text: string) {
  return /(?:每|按|\/)\s*(?:月|期|天|日|年|周|小时)|(?:月|期|年)付|分期(?:价|金额)|\d[\d,.]*\s*(?:\p{Sc}|[A-Z]{3}|元|円)?\s*起(?:售|步|$)/iu.test(
    text,
  );
}

// A single field stream for order ranking, review evidence and receipt
// amounts. Barriers are represented by empty cells, never filtered out.
const roles = [
  original,
  benefit,
  shipping,
  net,
  refund,
  actual,
  due,
  current,
  offer,
  total,
];
const keys = roles.map((r) => r.source).join("|");
export const keyPattern = new RegExp("^(?:" + keys + ")", "u");
const boundary = new RegExp(
  "(?:(?<![\\p{L}])|(?<=\\d\\p{L}))(?=" + keys + ")",
  "u",
);
export function monetaryRows(
  rows: OcrLine[],
  allowed: (r: OcrLine) => boolean,
) {
  return assemblePrices(
    rows.flatMap((r) =>
      (allowed(r) ? r.text.replace(/免运费/g, "").split(boundary) : [""]).map(
        (text) => ({ text: text.trim(), sources: [r] }),
      ),
    ),
    keyPattern,
  );
}

// Compare observed typography only within a single product detail panel.
// With tied prominence, counters or an order header there is no winner.
export function prominentQuote(rows: OcrLine[], cells: PriceCell[]) {
  if (
    !rows.some((r) => /^商品详情/.test(r.text)) ||
    rows.some((r) => /^(?:订单|数量|[×*xX]\s*\d)/.test(r.text))
  )
    return;
  const quotes = cells.filter((cell) => {
    const parts = priceParts(cell.text);
    return parts.digits && parts.markers.length && !/^[-−]/.test(cell.text);
  });
  if (quotes.length < 2) return;
  const sizes = quotes.map((cell) =>
    Math.max(...cell.sources.map((s) => s.box.height)),
  );
  const largest = Math.max(...sizes);
  const usual = rows.map((r) => r.box.height).sort((a, b) => a - b)[
    Math.floor(rows.length / 2)
  ];
  const primary = quotes.filter((_, i) => sizes[i] === largest);
  if (primary.length === 1 && largest > usual) return primary[0];
}
