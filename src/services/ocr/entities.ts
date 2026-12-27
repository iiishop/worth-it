import type { OcrLine } from "../orderScreenshotTypes";
import { date, datePrefix, type DocumentFacts } from "./document";
import {
  completed,
  merchantLabel,
  keyPattern,
  productLabel,
  productPayment,
  refundSubject,
  settlementLabel,
  timestamp,
} from "./fields";
import { identityKey, isPrivateOrderText } from "../orderScreenshotPrivacy";
import { priceParts } from "../priceLayout";
import { columnPeer } from "./spatial";

const detail = /^(?:商品|购物|购买)?(?:明细|品名|商品名称)[:：]?$/;
const documentLabel = /(?:回执|凭证|凭单|确认单|回单|清单|收据|单据|小票)$/;
// Within a single item block a subordinate line can be a
// material, size or colour without a unit suffix. Never join columns.
function modifier(title: OcrLine, next: OcrLine) {
  const em = Math.max(title.box.height, next.box.height);
  const dy = next.box.y - title.box.y;
  if (dy <= 0 || dy > 3 * em || !columnPeer(title, [next])) return false;
  return (
    /(?:款|码|型|色|装|版|号)$/.test(next.text) ||
    (next.box.height <= title.box.height &&
      next.text.length <= title.text.length &&
      /^[\p{L}\d.-]+$/u.test(next.text))
  );
}
const business =
  /^(?:商户|商家|店铺|门店|商铺|卖家|销售方|店名|商店|seller|store|merchant)/i;

const action =
  /^(?:查看|点击|返回|复制|分享|关闭|更多|余额|帮助|取消|完成|确认|保存|下载)/;
const control = /(?:全称|名称|明细|按钮|详情)$/;
// Apply the same exclusions to labelled and inferred receipt values.
// A legible field name does not make a balance or a button a business.
export function businessValue(text: string) {
  return (
    !action.test(text) &&
    !control.test(text) &&
    !priceParts(text).digits &&
    !date.test(text)
  );
}

type Identity = { value: string; sources: OcrLine[] };
export function entities(
  document: DocumentFacts,
  mask: ReadonlySet<OcrLine>,
  safe: (text: string) => boolean,
  explicit: Identity | undefined,
  context: { order: boolean; receipt: boolean },
) {
  const { bands, observations, consumed } = document;
  let reservedMerchant = false;
  let merchant = explicit,
    product: OcrLine | undefined,
    productText: string | undefined,
    variant: OcrLine | undefined;
  const readable = (r: OcrLine) => !mask.has(r) && !isPrivateOrderText(r.text);
  const label = (s: string) =>
    safe(s) &&
    !keyPattern.test(s) &&
    !timestamp.test(s) &&
    !merchantLabel.test(s) &&
    !documentLabel.test(s) &&
    !detail.test(s);
  const available = (r: OcrLine) =>
    readable(r) && !consumed.has(r) && label(r.text);
  const payment = observations.filter((o) => o.rank > 0);
  const hasRefund =
    document.rejected?.code === "refunded" ||
    document.rejected?.code === "partial_refund";
  const itemized = observations.some((o) => o.role === "item");
  const sales = payment.some(
    (o) => o.role === "actual" || o.role === "basket" || o.role === "success",
  );
  const beforePayment = (r: OcrLine) =>
    payment.some((o) => o.sources[0].box.y > r.box.y);
  const bind = (r: OcrLine, value = r.text) => {
    if (merchant || !readable(r) || !label(value)) return;
    merchant = { value, sources: [r] };
    consumed.add(r);
  };
  // Reserve both ends of the merchant slot, including unreadable cells.
  // Otherwise a rejected key or its neighbour can re-enter as a free
  // title or be joined by the receipt's heading fallback.
  const receipt = context.receipt && !context.order && !document.receiptTable;
  const shortKey = (s: string) =>
    /^\p{L}{2,6}[:：]?$/u.test(s) &&
    !keyPattern.test(s) &&
    !completed.test(s) &&
    !timestamp.test(s) &&
    !documentLabel.test(s) &&
    !detail.test(s) &&
    !productLabel.test(s);
  const amountKey = (cell: OcrLine) =>
    !completed.test(cell.text) && !cell.text.replace(settlementLabel, "");
  const unpairedAmount = (cell: OcrLine) =>
    amountKey(cell) && !payment.some((o) => o.sources.includes(cell));
  // An isolated text field between the receipt heading and a nominal
  // amount has no reliable split. A separate status, dated event or
  // signed posting can support an independent business heading.
  const bare =
    !document.settled &&
    !document.purchaseDate &&
    payment.every((o) => o.role === "nominal");
  function reserve(key: OcrLine, value?: OcrLine, body = value?.text) {
    const valid =
      value &&
      body &&
      readable(key) &&
      readable(value) &&
      document.visible.includes(value) &&
      !consumed.has(value) &&
      !action.test(key.text);
    reservedMerchant = true;
    consumed.add(key);
    if (value) consumed.add(value);
    if (valid) bind(value, body);
  }
  for (const [i, band] of bands.entries()) {
    if (!merchant && receipt && payment.length && band.length <= 2) {
      const [left, right] = band;
      const pair = right ? [left.text, right.text] : left.text.split(/\s{2,}/);
      if (
        pair.length === 2 &&
        shortKey(pair[0]) &&
        !consumed.has(left) &&
        !keyPattern.test(pair[1]) &&
        !documentLabel.test(pair[1]) &&
        !completed.test(pair[1]) &&
        !date.test(pair[1]) &&
        !priceParts(pair[1]).digits
      )
        reserve(left, right ?? left, pair[1]);
      // Never reinterpret the caption of an unrelated numeric cell as
      // a product when another amount already owns the settlement.
      if (
        right &&
        shortKey(left.text) &&
        priceParts(right.text).digits &&
        (payment.some(
          (o) => o.role !== "unlabelled" && !o.sources.includes(right),
        ) ||
          bands[i + 1]?.some(unpairedAmount)) &&
        !consumed.has(left)
      )
        reserve(left);
      // A name field without a visible boundary is not itself a name.
      if (
        !right &&
        !consumed.has(left) &&
        ((bare && available(left)) ||
          /^(?:\p{L}{1,4}(?:全称|名称|单位|机构)|收款)/u.test(left.text) ||
          (shortKey(left.text) &&
            !beforePayment(left) &&
            bands[i + 1]?.some((r) => mask.has(r)))) &&
        !merchantLabel.test(left.text)
      )
        reserve(left);
    }
    if (band.some((r) => mask.has(r))) continue;
    // Whether the bridge splits the columns or preserves their wide
    // separator, a purchase event can own a two-part identity header.
    if (itemized && band.some((r) => date.test(r.text))) {
      const owners = band.filter(
        (r) => !/^\d+$/.test(r.text) && !date.test(r.text),
      );
      if (owners.length === 1 && available(owners[0])) bind(owners[0]);
    }
    if (band.length === 2) {
      const [left, right] = band;
      if (
        !merchant &&
        hasRefund &&
        document.purchaseDate &&
        sales &&
        beforePayment(left) &&
        band.every(available)
      ) {
        bind(right);
        product = left;
      }
    }
    for (const [j, cell] of band.entries()) {
      const text = cell.text;
      if (documentLabel.test(text)) consumed.add(cell);
      if (band.length === 1 && payment.length && readable(cell)) {
        const pair = text.split(/\s{2,}/);
        if (pair.length === 2 && documentLabel.test(pair[1]))
          bind(cell, pair[0]);
        if (pair.length === 2 && documentLabel.test(pair[0]))
          bind(cell, pair[1]);
        if (
          pair.length === 2 &&
          detail.test(pair[0]) &&
          label(pair[1]) &&
          !consumed.has(cell)
        ) {
          consumed.add(cell);
          product = cell;
          productText = pair[1];
        }
      }
      // Follow an actual vertical amount edge. The peer must share
      // the other column, never the monetary column or a nearby panel.
      const known =
        merchantLabel.test(text) && !text.replace(merchantLabel, "");
      if (band.length === 2 && (known || (receipt && shortKey(text)))) {
        const anchor = band[1 - j];
        const edge = payment.find(
          (o) => o.sources[0] === anchor && o.sources.length > 1,
        );
        const other =
          edge &&
          [bands[i - 1], bands[i + 1]].find((row) =>
            row?.some((r) => edge.sources.includes(r)),
          );
        if (edge && other && other.length === 2) {
          const value = columnPeer(cell, other);
          const price = columnPeer(anchor, other);
          const valid =
            value &&
            price &&
            value !== price &&
            edge.sources.includes(price) &&
            !other.some((r) => mask.has(r)) &&
            !bands[bands.indexOf(other) - 1]?.some((r) => identityKey(r.text));
          reserve(cell, valid ? value : undefined);
        } else if (receipt && amountKey(anchor)) reserve(cell);
      }
      const right = band[j + 1];
      if (detail.test(text) && right && available(right) && band.length === 2) {
        consumed.add(cell);
        product = right;
      }
      if (
        band.length === 2 &&
        (completed.test(text) || documentLabel.test(text)) &&
        payment.length
      ) {
        const sibling = band[1 - j];
        if (available(sibling)) bind(sibling);
      }
      const prefix = datePrefix(text);
      if (prefix && itemized) bind(cell, prefix);
      if (!merchant && hasRefund && !consumed.has(cell)) {
        // A wide internal gutter is a column boundary, unlike ordinary
        // word spaces in a product name. Require a dated payment event.
        const pair = text.split(/\s{2,}/);
        if (
          pair.length === 2 &&
          pair.every(label) &&
          document.purchaseDate &&
          sales &&
          beforePayment(cell)
        ) {
          bind(cell, pair[1]);
          product = cell;
          productText = pair[0];
        }
      }
    }
  }
  // An unlabelled seller needs an independent, aligned item and
  // option underneath it. A shipping charge alone never establishes
  // a meal or a business identity.
  if (
    context.order &&
    !merchant &&
    !product &&
    sales &&
    observations.some((o) => o.role === "shipping")
  ) {
    const titles = bands.flat().filter((r) => available(r) && beforePayment(r));
    const [store, item, option] = titles;
    if (
      titles.length === 3 &&
      store.box.y < item.box.y &&
      columnPeer(store, [item]) &&
      modifier(item, option)
    ) {
      bind(store);
      product = item;
      variant = option;
    }
  }
  if (document.receiptTable) {
    const header = [...document.table.values()][0].header;
    const previous = bands[bands.indexOf(header) - 1];
    if (previous?.length === 1 && available(previous[0])) bind(previous[0]);
  }
  // A labelled business, followed by an independent item before the
  // settlement block, is stronger than a generic transaction heading.
  if (
    !product &&
    merchant &&
    business.test(merchant.sources[0].text) &&
    sales &&
    !document.visible.some(
      (r) => productLabel.test(r.text) || /[×xX*]\s*\d+/.test(r.text),
    )
  ) {
    const after = merchant.sources.at(-1)!;
    const candidates = bands
      .flat()
      .filter(
        (r) =>
          r.box.y > after.box.y &&
          beforePayment(r) &&
          available(r) &&
          !productLabel.test(r.text) &&
          !refundSubject.test(r.text) &&
          !productPayment.test(r.text),
      );
    const [first, next] = candidates;
    if (
      first &&
      (!next || (candidates.length === 2 && modifier(first, next)))
    ) {
      product = first;
      variant =
        next &&
        (!/\p{L}{2}/u.test(next.text) ||
          next.box.y - first.box.y >
            2.2 * Math.max(first.box.height, next.box.height))
          ? next
          : undefined;
    }
  }
  return { merchant, product, productText, variant, reservedMerchant };
}
