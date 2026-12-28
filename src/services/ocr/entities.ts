import { fulfillment } from "./outcome";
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

function layoutState(text: string) {
  return fulfillment.test(text) || completed.test(text);
}
const detail = /^(?:商品|购物|购买)?(?:明细|品名|商品名称)[:：]?$/;
const documentLabel =
  /(?:回执|凭证|凭单|确认单|回单|清单|收据|单据|小票|(?:交易|消费|购物|购货|购买|电子|结算|收款|付款|支付)单)$/;
// Leave close, unmarked words for titleRun. Only a separate line or
// explicit variant should suppress wrapping, regardless of seller labels.
function productTail(title: OcrLine, next: OcrLine) {
  const em = Math.max(title.box.height, next.box.height);
  const dy = next.box.y - title.box.y;
  if (dy <= 0 || dy > 3 * em || !columnPeer(title, [next])) return;
  const suffixed = /[款码型色装版号]$/.test(next.text);
  const compact =
    next.box.height <= title.box.height &&
    next.text.length <= title.text.length &&
    /^[\p{L}\d.-]+$/u.test(next.text);
  if (!suffixed && !compact) return;
  // A size at the end of a wrapped phrase need not describe the whole line.
  if (dy > 2.2 * em || !/\p{L}{2}/u.test(next.text)) return "variant";
  return suffixed && !/\s/.test(next.text) ? "variant" : "continuation";
}
const business =
  /^(?:商[户戶]|商家|店铺|门店|商铺|卖家|销售方|店名|商店|seller|store|merchant)/i;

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
  context: { order: boolean; receipt: boolean; dining: boolean },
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
  const freight = observations.some((o) => o.role === "shipping");
  const nominal = payment.some((o) => o.role === "nominal");
  const paymentBody =
    nominal ||
    (sales &&
      document.visible.some(
        (r) =>
          timestamp.test(r.text) &&
          /^(?:支付|付款|交易|结账|结算|收款)/.test(r.text),
      ));
  const receipt =
    (!context.order ||
      bands.some(
        (b) =>
          b.length === 1 && /^(?:账单|交易|支付|付款)详情$/.test(b[0].text),
      )) &&
    !document.receiptTable &&
    (context.receipt || paymentBody);
  let receiptBlock = false;
  const bodyStart = bands.findIndex((row) =>
    row.some(
      (r) =>
        readable(r) &&
        (/^(?:账单|交易|支付|付款|订单)详情$/.test(r.text) ||
          documentLabel.test(r.text) ||
          timestamp.test(r.text) ||
          layoutState(r.text) ||
          settlementLabel.test(r.text)),
    ),
  );
  const shortKey = (s: string) =>
    /^\p{L}{2,6}[:：]?$/u.test(s) &&
    !keyPattern.test(s) &&
    !layoutState(s) &&
    !timestamp.test(s) &&
    !documentLabel.test(s) &&
    !detail.test(s) &&
    !productLabel.test(s);
  const amountKey = (cell: OcrLine) =>
    !layoutState(cell.text) && !cell.text.replace(settlementLabel, "");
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
    if (receipt && !freight) receiptBlock = true;
    for (const line of [key, value])
      if (line && readable(line) && document.visible.includes(line))
        document.nameSources.add(line);
    consumed.add(key);
    if (value) consumed.add(value);
    if (valid) bind(value, body);
  }
  for (const [i, band] of bands.entries()) {
    // Do not interpret two words in a heading as a damaged key/value
    // pair. The receipt body starts after the first transaction marker.
    if (
      !merchant &&
      receipt &&
      payment.length &&
      band.length <= 2 &&
      i > bodyStart &&
      bodyStart >= 0
    ) {
      const [left, right] = band;
      const pair = right ? [left.text, right.text] : left.text.split(/\s{2,}/);
      if (
        pair.length === 2 &&
        !bands[i + 1]?.some((r) => detail.test(r.text)) &&
        shortKey(pair[0]) &&
        !consumed.has(left) &&
        !keyPattern.test(pair[1]) &&
        !documentLabel.test(pair[1]) &&
        !layoutState(pair[1]) &&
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
      // Require a single aligned value bounded by other fields. Never
      // continue across a masked row, another key or a price column.
      const next = bands[i + 1];
      if (
        !right &&
        shortKey(left.text) &&
        !consumed.has(left) &&
        !freight &&
        next?.length === 1 &&
        bands[i + 2]?.some(
          (r) => settlementLabel.test(r.text) || timestamp.test(r.text),
        ) &&
        (paymentBody ||
          bands[bodyStart].some((r) => documentLabel.test(r.text))) &&
        !priceParts(next[0].text).digits &&
        !timestamp.test(next[0].text) &&
        !date.test(next[0].text) &&
        !keyPattern.test(next[0].text) &&
        !layoutState(next[0].text) &&
        columnPeer(left, next) &&
        next[0].box.y - left.box.y <=
          3 * Math.max(next[0].box.height, left.box.height)
      )
        reserve(left, next[0]);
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
      if (band.length >= 2 && (known || (!context.order && shortKey(text)))) {
        const anchors = band.filter((r) => r !== cell && amountKey(r));
        const anchor = anchors.length === 1 ? anchors[0] : undefined;
        const edge =
          anchor &&
          payment.find((o) => o.sources[0] === anchor && o.sources.length > 1);
        const other =
          edge &&
          [bands[i - 1], bands[i + 1]].find((row) =>
            row?.some((r) => edge.sources.includes(r)),
          );
        if (anchor && edge && other && other.length >= 2) {
          const value = columnPeer(cell, other);
          const price = columnPeer(anchor, other);
          // Ignore counters and other numeric columns. With several
          // text columns only an explicit merchant key may select one.
          const unique = other.filter(
            (r) => r !== price && !priceParts(r.text).digits,
          );
          const valid =
            value &&
            price &&
            value !== price &&
            columnPeer(value, band) === cell &&
            (known || (unique.length === 1 && unique[0] === value)) &&
            edge.sources.includes(price) &&
            !other.some((r) => mask.has(r)) &&
            !bands[bands.indexOf(other) - 1]?.some((r) => identityKey(r.text));
          receiptBlock = true;
          reserve(cell, valid ? value : undefined);
        } else if (receipt && anchor) reserve(cell);
      }
      const right = band[j + 1];
      if (detail.test(text) && right && available(right) && band.length === 2) {
        consumed.add(cell);
        product = right;
      }
      if (
        band.length === 2 &&
        (layoutState(text) || documentLabel.test(text)) &&
        payment.length
      ) {
        const sibling = band[1 - j];
        if (
          available(sibling) ||
          (documentLabel.test(text) && document.visible.includes(sibling))
        )
          bind(sibling);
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
  // An unlabelled seller needs an independent, aligned item, optionally
  // followed by a variant. A shipping charge alone never establishes
  // a meal or a business identity.
  if (
    !context.dining &&
    !document.table.size &&
    !merchant &&
    !product &&
    sales &&
    freight
  ) {
    const titles = bands.flat().filter((r) => available(r) && beforePayment(r));
    const [store, item, option] = titles;
    const tail = option && productTail(item, option);
    if (
      (titles.length === 2 || titles.length === 3) &&
      bands.some(
        (row, i) =>
          row.length === 1 && row[0] === store && bands[i + 1]?.[0] === item,
      ) &&
      columnPeer(store, [item]) &&
      !productLabel.test(store.text) &&
      (!option || tail)
    ) {
      bind(store);
      product = item;
      if (tail === "variant") variant = option;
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
    const tail = next && productTail(first, next);
    if (first && (!next || (candidates.length === 2 && tail))) {
      product = first;
      if (tail === "variant") variant = next;
    }
  }
  return {
    merchant,
    product,
    productText,
    variant,
    reservedMerchant,
    receiptBlock,
  };
}
