import { sameBaseline } from "./receiptLayout";
import { priceParts } from "./priceLayout";
import { orderCurrency } from "./screenshotPrice";
import { toFen } from "./shareText";
import type { OcrLine, OrderCandidate } from "./orderScreenshotTypes";
import { isPrivateOrderText } from "./orderScreenshotPrivacy";
import { sources } from "./ocr/evidence";

export function screenContent({ text }: OcrLine) {
  return !/^(?:[\d.]+\s*)?(?:[km]b\s*\/\s*s|[345]G|LTE|Wi-?Fi|[1-9]\d?%|100%|[|!Il\s]+)$/i.test(
    text.trim(),
  );
}
export const counter = /^[xX×*]\s*\d+$/;
export const unitAmount =
  /^(?:[A-Z]{3}|(?:[A-Z]{2})?\p{Sc})\s*\d|^\d[\d.,]*\s*(?:元|[A-Z]{3})$/iu;

// Find the nearest non-overlapping title left of each price on the
// same baseline. A separate count column also supports wrapped titles.
export function productSlots(
  rows: OcrLine[],
  eligible: (line: OcrLine) => boolean,
) {
  const slots = new Map<OcrLine, { price: OcrLine; count?: OcrLine }>();
  for (const price of rows) {
    if (!unitAmount.test(price.text)) continue;
    const { x, y, height } = price.box;
    const first = rows
      .filter(
        (r) =>
          eligible(r) &&
          sameBaseline(r, price) &&
          r.box.x < x &&
          r.box.x + r.box.width <= x + height,
      )
      .at(-1);
    if (!first) continue;
    const count = rows.find(
      (r) =>
        counter.test(r.text) &&
        r.box.y >= y - height &&
        r.box.y <= y + 4 * height &&
        r.box.x >= first.box.x + first.box.width,
    );
    slots.set(first, { price, count });
  }
  return slots;
}

export function productCandidates(
  titles: OcrLine[],
  rows: OcrLine[],
  total: number | undefined,
  currency: OrderCandidate["priceCurrency"],
  declared?: OrderCandidate["priceCurrency"],
) {
  const list: OrderCandidate[] = [];
  for (const [i, title] of titles.entries()) {
    const start = rows.indexOf(title);
    const end = titles[i + 1] ? rows.indexOf(titles[i + 1]) : rows.length;
    const body = rows.slice(start, end);
    const price = body.find(
      (r) => unitAmount.test(r.text) || /^单价/.test(r.text),
    );
    const marker = body.find(
      (r) => counter.test(r.text) || /^数量/.test(r.text),
    );
    if (!price && !marker) continue;
    const name = title.text.replace(/^(?:商品|物品)(?:名称)?[:\s]+/, "").trim();
    if (!name || isPrivateOrderText(name)) continue;
    const parts = priceParts(price?.text.replace(/^单价[:\s]*/, "") ?? "");
    const value = toFen(parts.digits);
    const priceCurrency =
      orderCurrency(parts) ??
      (declared &&
        orderCurrency({ ...parts, markers: [...parts.markers, declared] }));
    const sourceBoxes = sources([
      title,
      ...(price ? [price] : []),
      ...(marker ? [marker] : []),
    ]);
    list.push({
      name,
      sourceBoxes,
      priceCurrency,
      purchasePriceCents:
        marker &&
        Number(marker.text.replace(/^(?:数量[:\s]*)?[×xX*]?/, "")) !== 1
          ? null
          : (value ?? null),
    });
  }
  if (list.length < 2) return;
  const allocated =
    currency !== undefined &&
    total !== undefined &&
    list.every((item) => item.purchasePriceCents !== null) &&
    list.reduce((sum, c) => sum + c.purchasePriceCents!, 0) === total &&
    list.every((c) => c.priceCurrency === currency);
  for (const item of list) {
    if (!allocated) item.purchasePriceCents = null;
    if (!allocated || !item.priceCurrency)
      item.fieldReviews = [
        {
          field: allocated ? "priceCurrency" : "purchasePriceCents",
          code: allocated ? "ambiguous_currency" : "unallocated",
          reason: allocated ? "请核对币种" : "请核对单件实际金额",
          sourceBoxes: item.sourceBoxes,
        },
      ];
  }
  return list;
}
