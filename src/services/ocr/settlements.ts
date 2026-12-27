import type {
  OcrLine,
  OcrResult,
  OrderCandidate,
  OrderScreenshotParseResult,
} from "../orderScreenshotTypes";
import { baselines } from "../receiptLayout";
import { priceParts } from "../priceLayout";
import { orderCurrency } from "../screenshotPrice";
import { toFen } from "../shareText";
import { benefit, shipping, original } from "./evidence";

// No correction of arbitrary words, numbers, currency codes or merchant
// names. Only a measure with an intact semantic stem can have a damaged
// amount suffix. Validate the entire value column before using any repair.
function amountKey(label: string) {
  const text = label.replace(/[:\s]/g, "");
  if (benefit.test(text)) return "discount";
  if (shipping.test(text)) return "shipping";
  if (original.test(text)) return "original";
  const stem = text.match(/^(商品|订单|餐品|实付|实际支付|实际付款)/)?.[0];
  if (!stem) return;
  const suffix = text.slice(stem.length);
  if (
    suffix &&
    (suffix.length !== 2 || ![..."金额"].some((char, i) => suffix[i] === char))
  )
    return;
  if (stem.startsWith("实")) return "paid";
  if (suffix) return "original";
}
function readPair(row: OcrLine[]) {
  if (row.length !== 2) return;
  const [label, amount] = row;
  const role = amountKey(label.text);
  if (!role) return;
  const raw = amount.text.trim();
  const negative = /^[-−]/.test(raw);
  if (negative && role !== "discount") return;
  const parts = priceParts(raw);
  // An unknown single glyph in the unit position supplies no currency.
  // Reject malformed digits, extra values, percent signs and suffixes.
  const digits =
    parts.digits ?? raw.match(/^[-−]?\s*\p{L}\s*(\d[\d,.]*)$/u)?.[1];
  const cents = toFen(digits);
  if (cents === undefined || !digits) return;
  return {
    role,
    label,
    amount,
    unit: orderCurrency(parts),
    cents,
    digits,
    negative,
    damaged: !parts.digits,
  };
}

export function reconcileColumn(rows: OcrLine[], mask: ReadonlySet<OcrLine>) {
  const pairs = baselines(rows).flatMap((row) => {
    const pair = readPair(row);
    return pair && !row.some((r) => mask.has(r)) ? [pair] : [];
  });
  const byRole = new Map(pairs.map((p) => [p.role, p]));
  if (byRole.size !== pairs.length) return;
  const gross = byRole.get("original"),
    saving = byRole.get("discount"),
    paid = byRole.get("paid"),
    fee = byRole.get("shipping");
  if (!gross || !saving || !paid) return;
  if (pairs.some((p) => p.label.box.y > paid.label.box.y)) return;
  const aligned = pairs.every(({ amount: { box } }) => {
    const right = paid.amount.box;
    return (
      Math.abs(box.x + box.width - right.x - right.width) <=
      Math.max(box.height, right.height)
    );
  });
  if (!aligned || new Set(pairs.map((p) => p.unit).filter(Boolean)).size > 1)
    return;
  if (gross.cents - saving.cents + (fee?.cents ?? 0) !== paid.cents) return;
  // Only rewrite parser-owned working cells. The numeric observations,
  // source rectangles, original input, statuses and privacy mask survive.
  gross.label.text = "原价";
  paid.label.text = "实付";
  for (const pair of pairs)
    if (pair.damaged)
      pair.amount.text = (pair.negative ? "-" : "") + pair.digits;
}

// A stitched image can contain several independent receipts. Split only
// at complete payment timestamps followed by a new receipt heading.
// Require each section to own its payment and date, including duplicates.
export function separateReceipts(
  input: OcrResult,
  parse: (input: OcrResult) => OrderScreenshotParseResult,
) {
  if (input.lines.some((l) => !l.box)) return;
  const groups: OcrLine[][] = [[]];
  let dated = false;
  for (const row of baselines(input.lines)) {
    const text = row
      .map((r) => r.text)
      .join("")
      .replace(/\s/g, "");
    if (dated && /^(?:(?:支付|付款|交易)成功|账单详情|交易详情)$/.test(text)) {
      groups.push([]);
      dated = false;
    }
    groups.at(-1)!.push(...row);
    if (/^(?:付款|支付|交易)(?:时间|日期).*\d{4}/.test(text)) dated = true;
  }
  if (groups.length < 2) return;
  const results = groups.map((lines) => parse({ ...input, lines }));
  if (
    !results.every(
      (r) => r.itemKind === "instant" && r.purchaseDate && r.name && r.evidence,
    )
  )
    return;
  const candidates: OrderCandidate[] = results.map((r) => ({
    name: r.name!,
    storeName: r.storeName,
    purchaseDate: r.purchaseDate,
    occurredTime: r.occurredTime,
    priceCurrency: r.priceCurrency,
    purchasePriceCents: r.purchasePriceCents,
    evidence: r.evidence,
    fieldReviews: r.fieldReviews,
    sourceBoxes: r.evidence!.sourceBoxes,
  }));
  const aggregate: OrderScreenshotParseResult = {
    ...results[0],
    name: null,
    storeName: null,
    purchaseDate: null,
    occurredTime: undefined,
    purchasePriceCents: null,
    priceCurrency: undefined,
    channel: null,
    evidence: undefined,
    suggestedTags: [],
    quickPreset: "other",
    reviewReason: "products",
    confidence: 0,
    warnings: ["partial"],
    candidates,
    fieldReviews: [
      {
        field: "purchasePriceCents",
        code: "unallocated",
        reason: "发现多笔消费，请选择一笔",
        sourceBoxes: candidates.flatMap((c) => c.sourceBoxes),
      },
    ],
  };
  return aggregate;
}
