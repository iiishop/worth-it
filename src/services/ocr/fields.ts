import { completion, principalClause, unsuccessful } from "./settlement";
import { bindPrices } from "./spatial";
import type { OcrLine } from "../orderScreenshotTypes";
import { linked, sameBaseline } from "../receiptLayout";
import { orderCurrency, isCurrencyMarker } from "../screenshotPrice";
import { priceParts, withoutNotes, type PriceCell } from "../priceLayout";

// Financial roles are independent of document type. Match whole role stems
// before short ones to keep an amount's qualifiers in its own cell.
export const actual =
  /\b(?:(?:amount|total)\s+)?paid\b(?!\s+date)|(?:订单)?原付(?:款|金额)?|(?:订单|原|单品|商品|合计|总计)?(?:(?:实收|实扣|实际(?:支付|付款|扣款)|实付|已付|已支付)(?:款|金额)?|(?:支付|付款|消费|扣款|交易)金额|原(?:支付|付款|扣款)(?:金额)?|消费总额|成交价)/iu;
export const due =
  /\b(?:amount|balance)\s+due\b|(?:应付|待付|需付)(?:款|金额)?/iu;
export const current =
  /\b(?:current\s+price|price|now)\b|(?:当前|即时|现在|现售)(?:售价|价格?|卖价)|现价|(?<![原促])售价/iu;
export const offer = /(?:活动|促销|折后|券后|优惠|特惠)价|到手价?/;
export const original =
  /\b(?:subtotal|items|original\s+price)\b|(?:商品|货品|订单|餐品|菜品|明细|消费)(?:原价|总价|总额|合计|金[额額]|小计)|折前(?:总价|金额|价)?|原价|划线价|原?标价|挂牌价|吊牌价|门市价|零售价|市场价|定价|标示价格?|小计/iu;
export const benefit =
  /\b(?:discount|coupon|promo|savings)\b|(?:支付|商家|店铺|平台|会员)?(?:优惠(?!价)券?|红包|折扣)(?:金额|合计)?|抵用(?:金额|券)?|满减|共减|已减|(?:\p{Script=Han}+)?抵扣|立减|减免/iu;
export const shipping =
  /\b(?:shipping|delivery|postage|freight)(?:\s+fee)?\b|(?:餐盒|包装|配送|打包|物流|派送|送货|运输|运|快递|邮)费/iu;
export const net =
  /\bnet(?:\s+paid)?\b|(?:退款后|扣?退后)(?:净额|实付)|实付净额|实际承担|最终支出|退款后(?:实付|支付|金额)|净(?:支出|额)/iu;
// Keep the event, amount and settlement state separate. A status must
// stand on its own or belong to an explicit status/result field. A future
// consequence of a payment cannot certify that it has happened.
export const refundSubject =
  /(?:\brefund(?:ed)?\b|(?:退货款|退差价|退费|返款|退款|退回|退还|返还))/iu;
export const refundExtent = /(?:部分|全[部额]|实际|累计)/;
const credited = /(?:已?(?:入账|到账|完成|成功)|已退|已获|已返还)/;
export const refund = new RegExp(
  "(?:(?:已(?:经)?(?:完成)?|" +
    refundExtent.source +
    ")\\s*)*" +
    refundSubject.source +
    "(?:金额|额)?(?:[:\\s]*" +
    credited.source +
    ")?(?:金额|额)?|已退",
  "iu",
);
export const total = /\b(?:grand\s+)?total\b|(?:订单)?(?:合计|总计)/iu;
const future =
  /(?:即可|便可|方可|就能|才能|可)(?:领取|发货|生效|使用|下载|解锁|参与)/;
export const completed = {
  test(text: string) {
    return completion(text) === true;
  },
};
export const reversal = new RegExp(
  "(?:已(?:经)?(?:(?!申请|如何|查看|规则)[^。！？,，])*?|" +
    refundExtent.source +
    ")" +
    refundSubject.source +
    "|" +
    refundSubject.source +
    credited.source +
    "|\\brefunded\\b",
  "iu",
);
export const timestamp =
  /^(?:(?:order|paid|payment)\s+)?date\b[:\s]*|^(?:下单|拼单|付款|支付|交易|成交|消费|结算|创建|购买|账单|订单|结账|开单|记账|出票|收款)?(?:时间|日期)[:\s]*/iu;
export const obligation = { test: unsuccessful };
export const merchantLabel =
  /^(?:merchant|seller|store|shop|payee)(?:\s+name)?\b[:\s]*|^(?:商[户戶]|商家|店铺|收款商[户戶]|收款商家)(?:全称|名称)(?=\p{L})|^(?:交易对方|门店|店名|商铺|商店|餐厅|消费商[户戶]|交易商[户戶]|收款门店|收款商家|收款单位|店铺|商家|商[户戶]|卖家|卖方|销售方|收款方|收款商[户戶])(?:全称|名称)?(?:[:\s]+|$|(?=[A-Za-z\d]))/iu;
export const productLabel =
  /^(?:product|item)(?:\s+name)?\b[:\s]*|^(?:商品|物品|产品)(?:名称|名|标题)?(?:[:\s]+|$)/iu;
export const declaration =
  /^(?:currency|prices?\s+in)\b[:\s]*|^(?:(?:订单|结算|交易|支付|付款|金额|价格|标价|计价|货币|报价|计费|显示))?(?:币种|单位|货币|币别)[:\s]*/iu;
const nonPurchase =
  /^(?:(?:常见|常用)问题|(?:帮助|客服)(?:中心|文档)|(?:支付|付款|费用|价格|交易|订单|计费)(?:计算)?(?:说明|示例|指南|教程|帮助)|示例[:\s]|(?:案例|示范|演示)(?:[:\s]|$))/;
export function nonTransaction(rows: OcrLine[]) {
  for (const row of rows) {
    if (nonPurchase.test(row.text)) return true;
    if (actual.test(row.text) || completed.test(row.text)) break;
  }
  return false;
}
// A generic refund destination describes the transfer, not a person.
// Strip it only when the remainder is empty or one explicit monetary
// value. Any account suffix or bare identifier still reaches the mask.
export function financialLabel(text: string) {
  const destination = text.match(
    /^((?:部分|全额|已)?(?:退款|退还|退回))至原[账帐]户[:\s]*(.*)$/,
  );
  if (!destination) return text;
  const [, role, value] = destination;
  const parts = priceParts(value);
  return !value ||
    (parts.digits &&
      parts.markers.length &&
      parts.markers.every(isCurrencyMarker))
    ? role + " " + value
    : text;
}
export function bareDeclaration(text: string) {
  return declaration.test(text) && !text.replace(declaration, "");
}
function declaredSuffix(text: string) {
  const prefix = text.split(/\s*(?:计价|结算|标价|报价|计费)/);
  if (prefix.length === 1) return;
  const chars = Array.from(prefix[0].trim());
  // Prefer the longest recognized suffix (人民币 before a bare symbol).
  for (let i = 0; i < chars.length; i++) {
    const candidate = chars.slice(i).join("");
    if (isCurrencyMarker(candidate)) return candidate;
  }
}
export function documentUnit(rows: OcrLine[], blocked: ReadonlySet<OcrLine>) {
  const units = new Set(
    rows.flatMap((r, i) => {
      if (blocked.has(r)) return [];
      const suffix = declaredSuffix(r.text);
      const label =
        r.text.match(/\b(?:currency|prices?\s+in)\b[:\s]*(.*)/i) ??
        r.text.match(/(?:货币单位|币种|单位|货币|币别)[:\s]*(.*)/) ??
        r.text.match(/(?:结算|标价|报价|计费)[:\s]*(.*)/);
      if (!label && !suffix) return [];
      const value =
        suffix ??
        label![1].replace(/\)$/, (m) => (label![1].includes("(") ? m : ""));
      const next = rows[i + 1];
      const raw =
        value ||
        (next && !blocked.has(next) && linked(r, next) ? next.text : "");
      const parts = priceParts(raw.replace(/\s*\/\s*/g, " "));
      return parts.markerOnly ? [orderCurrency({ ...parts, digits: "1" })] : [];
    }),
  );
  return {
    unit: units.size === 1 ? [...units][0] : undefined,
    unitConflict: units.size > 1,
  };
}
export function perUnit(text: string) {
  return /(?:每|按|\/)\s*(?:月|期|天|日|年|周|季|小时)|^起(?:售|步)?$|(?:月|期|年)付|分期(?:价|金额)|\d[\d,.]*\s*(?:\p{Sc}|[A-Z]{3}|元|円)?\s*起(?:售|步|$)/iu.test(
    text,
  );
}

// A single field stream for order ranking, review evidence and receipt
// amounts. Barriers are represented by empty cells, never filtered out.
export const receiptTitle =
  /^(?:电子)?(?:消费|交易|收款|付款|结算|支付)(?:单|回单|凭证|凭单|收据|小票)$/;
export const productPayment = /(?:单品|单件|商品)(?:已付|实付|已支付)(?:金额)?/;
export const summary = /(?:合计|总计)(?:已付|实付|已支付)(?:金额)?/;
// Consume the qualifier and its monetary role together, before a shorter
// role such as "paid" can be ranked as a charge on the current receipt.
const period =
  /(?:[上本当下前](?:个)?[周月季年]|今年|去年|近\d+[天周月年]|[周月季年]度|[日周月季年]均|历史|往期|(?:上|前|最近)一?[笔单次])/;
const periodEn =
  /\b(?:(?:last|previous|prior|this)\s+(?:month|year|week|quarter|order|transaction|payment)|cumulative|monthly|annual|historical)/;
const qualifier = new RegExp(
  "^(?:" +
    period.source +
    "|累计|统计|" +
    periodEn.source +
    "|previous|last|this|prior|account)$",
  "iu",
);
const comparative = new RegExp(
  "(?:" +
    period.source +
    "\\s*(?:累计|合计|总计)?|累计|统计)\\s*" +
    "(?:实际支付|实际付款|实付|已支付|已付|支付|付款|消费|支出|交易|扣款)(?:金额|总额|合计|款)?",
);
const comparisonEn = new RegExp(
  periodEn.source +
    /\s+(?:(?:amount|total)\s+)?(?:paid|payment|spend(?:ing)?|amount|charge)(?:\s+amount)?\b/
      .source,
);
const other = new RegExp(
  [
    comparative,
    comparisonEn,
    /\baccount\s+balance\b|余额|挂牌|历史(?:最低|最高)(?:价)?/,
  ]
    .map((r) => r.source)
    .join("|"),
  "iu",
);
const roles = {
  net,
  item: productPayment,
  basket: summary,
  original,
  benefit,
  shipping,
  refund,
  due,
  other,
  nominal: /(?:支付|付款|消费|交易|扣款)?金额/,
  actual,
  current,
  offer,
  total,
  success: /(?:支付|付款)成功/,
};
export const settlementLabel = new RegExp(
  "^(?:" +
    [actual, roles.nominal, roles.success].map((re) => re.source).join("|") +
    ")[:\\s]*",
  "iu",
);
export type Role = keyof typeof roles | "unlabelled";
const keys = Object.values(roles)
  .map((r) => r.source)
  .join("|");
export const keyPattern = new RegExp("^(?:" + keys + ")", "iu");
export function roleOf(key: string): Role {
  for (const [role, pattern] of Object.entries(roles)) {
    if (key.match(pattern)?.[0] === key) return role as Role;
  }
  return "unlabelled";
}
export function hypothetical(text: string) {
  return /(?:如果|假如|若|如已|预计|一旦).*(?:支付|付款|已付|交易|扣款|退|返款)/.test(
    text,
  );
}
// Keep a split condition out of both status and amount evidence. Only
// attach a conditional fragment when the original boxes are adjacent.
export function conditionalRows(rows: OcrLine[], masked: ReadonlySet<OcrLine>) {
  return new Set(
    rows.filter((row, i) => {
      if (
        (!/\d/.test(row.text) && principalClause(row.text) !== row.text) ||
        hypothetical(row.text) ||
        future.test(row.text) ||
        (/(?:支付|付款|交易)(?:成功|完成)/.test(row.text) &&
          !completed.test(row.text) &&
          !reversal.test(row.text))
      )
        return true;
      if (
        /(?:已付(?:款)?|已支付|(?:支付|交易|付款|扣款)(?:成功|完成))\s*后/.test(
          row.text,
        ) &&
        !reversal.test(row.text)
      )
        return true;
      if (!/(?:支付|付款|已付|交易|扣款|完成|成功)/.test(row.text))
        return false;
      const previous = rows[i - 1],
        next = rows[i + 1];
      if (
        previous &&
        !masked.has(previous) &&
        /(?:如果|假如|若|一旦)$/.test(previous.text) &&
        linked(previous, row)
      )
        return true;
      return (
        next &&
        !masked.has(next) &&
        (/^后/.test(next.text) || future.test(next.text)) &&
        completed.test(row.text) &&
        linked(row, next)
      );
    }),
  );
}
// Consume a whole role at a time, so an embedded stem is never split
// again (e.g. the paid suffix of a net amount).
// An explicit sum separates components even if the OCR engine
// returned a single box. Do not split a unary sign on an amount.
function components(text: string) {
  const terms = text.split(/(?<=[\d元円])\s*\+\s*(?=\p{L})/u);
  if (terms.length < 2) return [text];
  return terms.map((t) =>
    t
      .replace(/^(餐品|菜品|商品|货品)(?=[:\s\d])/, "$1小计")
      .replace(/^(配送|打包|包装|运输)(?=[:\s\d])/, "$1费"),
  );
}
function spans(row: OcrLine, allowed: boolean, fragment: string) {
  const text =
    allowed &&
    !/(?:如何|怎么|可|支持|点击).*申请(?:退|返)/.test(row.text) &&
    !/^(?:含|包含|已含|其中含)[^\d]+$/.test(row.text)
      ? withoutNotes(fragment).replace(/^\D+?\(\d+项\)/, (m) =>
          m.slice(0, m.indexOf("(")),
        )
      : "";
  const indices = [...text.matchAll(new RegExp(keys, "giu"))]
    .filter(
      (m) => text.lastIndexOf("(", m.index) <= text.lastIndexOf(")", m.index),
    )
    .map((m) => m.index);
  const starts = [...new Set([0, ...indices])];
  return starts.map((start, i) => ({
    text: text.slice(start, starts[i + 1]).trim(),
    sources: [row],
  }));
}
export function monetaryRows(
  rows: OcrLine[],
  allowed: (r: OcrLine) => boolean,
  fragment: (r: OcrLine) => string,
) {
  const cells: PriceCell[] = [];
  const predicate = new RegExp("^" + credited.source);
  const parts: PriceCell[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    let text = fragment(row);
    const sources = [row];
    // A period may occupy its own cell. Merge only a complete comparative
    // key on the same baseline, retaining all source boxes for occupancy.
    if (allowed(row) && qualifier.test(text)) {
      let candidate = text;
      for (
        let j = i + 1;
        j < rows.length && sameBaseline(row, rows[j]) && allowed(rows[j]);
        j++
      ) {
        candidate += " " + fragment(rows[j]);
        const key = candidate.match(keyPattern)?.[0];
        if (key && roleOf(key) === "other") {
          sources.push(...rows.slice(i + 1, j + 1));
          i = j;
          text = candidate;
          break;
        }
        if (!qualifier.test(candidate) && !qualifier.test(fragment(rows[j])))
          break;
      }
    }
    for (const t of components(text))
      for (const part of spans(row, allowed(row), t))
        parts.push({ ...part, sources });
  }
  for (const cell of parts) {
    const previous = cells.at(-1);
    if (
      previous &&
      refundSubject.test(previous.text) &&
      !/[0-9]/.test(previous.text) &&
      predicate.test(cell.text) &&
      linked(previous.sources.at(-1)!, cell.sources[0])
    ) {
      previous.text += cell.text;
      previous.sources.push(...cell.sources);
    } else cells.push(cell);
  }
  return bindPrices(
    cells.filter((c, i) => {
      if (!allowed(c.sources[0])) return true;
      const before = cells[i - 1],
        after = cells[i + 1];
      if (
        !before ||
        !after ||
        !keyPattern.test(before.text) ||
        !priceParts(after.text).digits
      )
        return true;
      return !!c.text || !linked(before.sources[0], after.sources[0]);
    }),
    keyPattern,
    (key) => {
      const role = roleOf(key);
      return {
        notice: role === "success",
        deduction: role === "refund" || role === "benefit",
      };
    },
  );
}

// Compare observed typography only within a single product detail panel.
// With tied prominence, counters or an order header there is no winner.
export function prominentQuote(rows: OcrLine[], cells: PriceCell[]) {
  if (rows.some((r) => /^(?:订单|数量|[×*xX]\s*\d)/.test(r.text))) return;
  const quotes = cells.filter((cell) => {
    const parts = priceParts(cell.text);
    return parts.digits && parts.markers.length && !/^[-−]/.test(cell.text);
  });
  if (!quotes.length) return;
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
