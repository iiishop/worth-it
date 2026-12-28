import { assemblePrices, priceParts, type PriceCell } from "../priceLayout";
import { orderCurrency } from "../screenshotPrice";
import { toFen } from "../shareText";
import type { OcrLine } from "../orderScreenshotTypes";
import type { Payment } from "../orderScope";
import { date } from "./time";
export interface Settlement {
  preferred?: string;
  normalize?: (text: string) => string;
  joins?: (key: string, note: string, value: string) => boolean;
}
export const paid = /实付(?:款|金额)?|成交价|到手价?|合计|总计|应付/;
export const discount =
  /(?:支付)?优惠|共减|原价|已减|挂牌|退款|立减|运费|商品总价|折扣|减免/;
export const amount = /(?:¥\s*(\d[\d,.]*)|(\d[\d,.]*)\s*元)/;
// A single OCR row can contain several competing amounts. Keep the
// label with its own value, including when its value wraps to the next row.
export const wrappedLabel = new RegExp("^(" + paid.source + ")[:\\s()]*$");
const priceBoundary = new RegExp(
  "(?=" + paid.source + "|" + discount.source + ")",
);
function priceFields(text: string) {
  return text.replace(/免运费/g, "").split(priceBoundary);
}

export function money(
  lines: OcrLine[],
  channel: string | null,
  rows: OcrLine[],
  mode: Settlement,
) {
  const payments: Payment[] = [];
  let selected: ReturnType<typeof priceParts> | undefined;
  let unresolvedRank = 0;

  let priceRank = 0,
    purchasePriceCents: number | null = null;
  // Keep rejected lines as opaque barriers. Geometry and identity survive
  // filtering without making private text available to price extraction.
  const allowed = new Set(lines);
  const cells = rows.flatMap((row) =>
    (allowed.has(row) && !date.test(row.text)
      ? priceFields(mode.normalize?.(row.text) ?? row.text)
      : [""]
    ).map((text) => ({ text: text.trim(), sources: [row] })),
  );
  const role = new RegExp("^(?:" + paid.source + "|" + discount.source + ")");
  for (const { text: field, sources } of assemblePrices(
    settlements(cells, mode),
    role,
  )) {
    if (discount.test(field)) continue;
    const key = field.match(paid)?.[0];
    const value = key ? field.slice(key.length) : field;
    const rank = !key
      ? 1
      : /合计|总计|应付/.test(key)
        ? 2
        : /到手/.test(key)
          ? 3
          : key === mode.preferred
            ? 5
            : 4;
    // An interrupted label cannot certify a detached fallback amount.
    // Keep the raw observation for review without assigning a currency.
    if (key && !/\d/.test(value))
      unresolvedRank = Math.max(unresolvedRank, rank);
    const m = value.match(amount);
    const parts = priceParts(value);
    const raw = m?.[1] ?? m?.[2] ?? parts.digits;
    const cents = toFen(raw);
    if (
      key &&
      (parts.markerOnly || (raw && cents === undefined)) &&
      rank >= priceRank
    ) {
      priceRank = rank;
      purchasePriceCents = null;
      selected = undefined;
    }
    if (
      !raw ||
      (!key && !m && !/^\d+\.\d\d$/.test(field)) ||
      /^[:\s]*[-−]/.test(value) ||
      /[-−]\s*$/.test(value.slice(0, m?.index))
    )
      continue;
    if (cents === undefined) continue;
    payments.push({
      box: sources.find((l) => /\d/.test(l.text))!.box,
      rank,
      multiple:
        (field
          .replace(/[-−]\s*¥[\d.,]+/g, "")
          .match(/¥\s*[\d,.]+\s*元?|[\d,.]+\s*元/g)?.length ?? 0) > 1,
    });
    if (rank > priceRank) {
      purchasePriceCents = cents;
      selected = parts;
      priceRank = rank;
    }
  }
  return {
    purchasePriceCents,
    priceCurrency:
      selected && unresolvedRank < priceRank
        ? orderCurrency(selected, channel)
        : undefined,
    payments,
  };
}

// Savings can be nested inside the settlement label. Bind only the
// trailing amount, never subtract a discount from an already paid value.
export const savings = /^\(?共减[: ]*[-−]?¥?\s*[\d.,]+元?\)?$/;
export function withoutSavings(text: string) {
  return text.replace(
    /(实付(?:款|金额)?)[:\s(]*共减\s*[-−]?¥?\s*[\d.,]+(?![\d.,])元?\)?\s*(?:合计)?(?=\s*[:¥\d])/g,
    "$1 ",
  );
}

// OCR often emits the label, its parenthetical note and the value as
// separate boxes. Only bridge the known role within a contiguous group.
function settlements(fields: PriceCell[], mode: Settlement) {
  const result: PriceCell[] = [];
  for (let i = 0; i < fields.length; i++) {
    const a = fields[i],
      note = fields[i + 1],
      b = fields[i + 2];
    if (
      b &&
      wrappedLabel.test(a.text) &&
      b.sources[0].box.y - a.sources[0].box.y <= 6 * a.sources[0].box.height
    ) {
      const join = mode.joins?.(a.text, note.text, b.text);
      const value = b.text.replace(/^合计[: ]*/, "");
      // Keep the total's geometry when only its label survived in this
      // box. assemblePrices can then attach adjacent currency and digits
      // under its usual distance and interruption checks.
      if (join && (priceParts(value).digits || /^合计[: ]*$/.test(b.text))) {
        result.push({ text: a.text + " " + value, sources: b.sources });
        i += 2;
        continue;
      }
    }
    result.push(a);
  }
  return result;
}
