import type { OcrLine } from "../orderScreenshotTypes";
import { date, datePrefix, type DocumentFacts } from "./document";
import {
  completed,
  merchantLabel,
  keyPattern,
  productLabel,
  productPayment,
  refundSubject,
  timestamp,
} from "./fields";
import { identityKey, isPrivateOrderText } from "../orderScreenshotPrivacy";
import { columnPeer } from "./spatial";

const detail = /^(?:商品|购物|购买)?(?:明细|品名|商品名称)[:：]?$/;
const documentLabel = /(?:回执|凭证|回单|清单|收据|单据|小票)$/;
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

type Identity = { value: string; sources: OcrLine[] };
export function entities(
  document: DocumentFacts,
  mask: ReadonlySet<OcrLine>,
  safe: (text: string) => boolean,
  explicit?: Identity,
) {
  const { bands, observations, consumed } = document;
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
  for (const [i, band] of bands.entries()) {
    if (band.some((r) => mask.has(r))) continue;
    // Whether the bridge splits the columns or preserves their wide
    // separator, a purchase event can own a two-part identity header.
    if (band.length === 2) {
      const [left, right] = band;
      if (itemized && date.test(right.text) && available(left)) bind(left);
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
      // When two keys sit under two values, the monetary pair anchors
      // the orientation. The other value belongs to the merchant key.
      if (
        merchantLabel.test(text) &&
        !text.replace(merchantLabel, "") &&
        band.length > 1
      ) {
        for (const edge of observations) {
          if (!edge.rank || !band.includes(edge.sources[0])) continue;
          const other = bands.find(
            (row) => row !== band && edge.sources.some((r) => row.includes(r)),
          );
          if (
            !other ||
            other.length < 2 ||
            Math.abs(i - bands.indexOf(other)) !== 1
          )
            continue;
          const value = columnPeer(cell, other);
          if (
            value &&
            readable(value) &&
            !edge.sources.includes(value) &&
            !other.some((r) => mask.has(r)) &&
            !bands[bands.indexOf(other) - 1]?.some((r) => identityKey(r.text))
          )
            bind(value);
        }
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
  return { merchant, product, productText, variant };
}
