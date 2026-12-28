import type { OcrLine } from "./orderScreenshotTypes";

export type Payment = { box: OcrLine["box"]; rank: number; multiple: boolean };
export type ReviewReason = "quantity" | "products" | "payment";

// OCR boxes from a shared baseline can arrive in any order. Join only
// fragments of a purchase count, never unrelated text or payment digits.
function neighbours(a: OcrLine, b: OcrLine) {
  const l = a.box,
    r = b.box;
  const sameRow = Math.abs(l.y - r.y) < Math.min(l.height, r.height) * 0.6;
  if (sameRow) return r.x >= l.x && r.x - l.x - l.width < 0.12;
  return (
    r.y > l.y &&
    r.y - l.y <= Math.max(0.07, 4.2 * l.height) &&
    Math.abs(l.x - r.x) < 0.12
  );
}

const numeral = "[0-9零一二三四五六七八九十百千两]+";
const total = new RegExp(
  "(?:共计?|合计|总计|^)(" + numeral + ")(?:件|笔订单)(?!套|装)",
  "g",
);
// A count has a syntactic role. A numeric model suffix or a dimension
// inside a title is not an item count. A dedicated quantity column,
// explicit label, unit price or variant can introduce a multiplier.
const count = new RegExp(
  "(数量:?\\s*[×xX*]?|[×xX*])\\s*(" +
    numeral +
    ")(?=件(?!套|装)|$|[,，;；\\s])",
  "g",
);
// orderLines has already applied NFKC. Drop OCR spacing only inside a
// structural quantity token, never across words in a title or price.
const standalone = /^(?:数量:?[×xX*]?|[×xX*])\d+(?:件)?$/;
const multiplier = /^[×xX*]$/;
const compactToken = (text: string) => text.replace(/[\s\p{Cf}]/gu, "");
const variant = /(?:规格|颜色|尺码|容量|已选|色|码|款|版|GB|TB|毫升|厘米|寸)$/i;
function counts(text: string) {
  const result: string[] = [];
  for (const match of text.matchAll(count)) {
    const before = text.slice(0, match.index).trimEnd();
    const explicit = match[1].startsWith("数量");
    const unitPrice = /(?:¥\s*[\d,.]+|[\d,.]+元)$/.test(before);
    if (
      explicit ||
      !before ||
      unitPrice ||
      variant.test(before) ||
      (match[1] === "×" && !/\d$/.test(before))
    )
      result.push(match[2]);
  }
  return result;
}

const merged = ["合并支付", "合并付款", "合单", "多件商品", "多笔订单"];
// Structural evidence can share the thumbnail column. Preserve split
// count and merged-payment tokens for purchaseRows and mergedPayment.
export function orderMarker(text: string) {
  const token = compactToken(text);
  return (
    merged.some((word) => word.includes(token) || token.includes(word)) ||
    /(?:合计|总计|商品总价|实付|付款|运费|支付|时间|订单|数量|^[×xX*]|^共计?$)/.test(
      token,
    ) ||
    counts(text).length > 0 ||
    token.search(total) >= 0 ||
    digits.test(token)
  );
}
// An isolated payment qualifier can survive OCR only in part. Known
// payment methods identify a channel, not the number of purchases.
const paymentLabel = /^([\p{Script=Han}]{2,})(?:支付|付款)[:：]?$/u;
const paymentMethod =
  /^(?:微信|支付宝|多多|京东|云闪付|银联|银行卡|余额|现金|花呗|实际|在线)$/;
function mergedPayment(rows: OcrLine[], start: number) {
  let part = rows[start].text.replace(/\s/g, "");
  for (let i = start; part; i++) {
    if (merged.some((word) => part.includes(word))) return true;
    const next = rows[i + 1];
    if (
      !next ||
      !merged.some((word) => word.startsWith(part)) ||
      !neighbours(rows[i], next)
    )
      break;
    const fragment = next.text.replace(/\s/g, "");
    if (!fragment) break;
    part += fragment;
  }
  return false;
}

const single = (n: string) => n === "一" || Number(n) === 1;
const prefix = /(?:共计?|合计|总计|数量:?|[×xX*])$/;
const digits = new RegExp("^" + numeral + "(?:件|笔订单)?$");

export function readingOrder(lines: OcrLine[]) {
  const rows: OcrLine[][] = [];
  for (const line of lines) {
    const last = rows.at(-1);
    if (
      last &&
      Math.abs(last[0].box.y - line.box.y) <
        Math.min(last[0].box.height, line.box.height) * 0.6
    )
      last.push(line);
    else rows.push([line]);
  }
  return rows.flatMap((row) => row.sort((a, b) => a.box.x - b.box.x));
}
function purchaseRows(boxes: OcrLine[]) {
  const result: OcrLine[] = [];
  for (let i = 0; i < boxes.length; i++) {
    const first = boxes[i];
    let text = first.text;
    if (
      prefix.test(text) &&
      boxes[i + 1] &&
      neighbours(first, boxes[i + 1]) &&
      digits.test(boxes[i + 1].text)
    ) {
      text += boxes[++i].text;
      if (boxes[i + 1]?.text === "件" && neighbours(boxes[i], boxes[i + 1]))
        text += boxes[++i].text;
    }
    result.push({ ...first, text });
  }
  return result;
}

// One purchase can have both a unit count and an order summary. Only
// item-level anchors form separate merchandise groups. Summary counts
// constrain the whole purchase, not an additional product.
export function reviewOrder(
  lines: OcrLine[],
  mask: Set<OcrLine>,
  titles: OcrLine[],
  payments: Payment[],
): ReviewReason | null {
  const titleBoxes = new Set(titles.map((t) => t.box));
  const listPrices = new Set(
    payments.filter((p) => p.rank === 1).map((p) => p.box),
  );
  const products: { priced: boolean; counted: boolean }[] = [];
  let newTitle = false;
  // Never reintroduce masked data into fields or combine fragments across
  // a mask. A suppressed quantity column invalidates payment attribution.
  const visible: OcrLine[] = [];
  for (const [index, line] of lines.entries()) {
    const compact = compactToken(line.text);
    const token = standalone.test(compact);
    if (!mask.has(line)) {
      visible.push(token ? { ...line, text: compact } : line);
      continue;
    }
    // The mask can swallow a dimension together with its multiplier.
    // Only veto attribution here. No masked text goes into visible rows.
    const next = lines[index + 1];
    if (
      token ||
      compact === "×" ||
      (multiplier.test(compact) &&
        next &&
        mask.has(next) &&
        /^\d+$/.test(compactToken(next.text))) ||
      /\d[×xX*]\d+[×xX*]\d+$/.test(compact)
    )
      return "quantity";
    visible.push({ box: line.box, text: "" });
  }
  const rows = purchaseRows(visible);
  for (const [i, row] of rows.entries()) {
    const compact = row.text.replace(/\s/g, "");
    if (mergedPayment(rows, i)) return "products";
    const label = paymentLabel.exec(
      compact.replace(/^(?:支付|付款)方式:?/, ""),
    );
    if (label && !paymentMethod.test(label[1])) return "payment";
    for (const match of compact.matchAll(total))
      if (!single(match[1])) return "quantity";
    if (/数量:?$|×$/.test(compact)) return "quantity";
    const priced = listPrices.has(row.box);
    const quantities = counts(row.text);
    if (quantities.some((n) => !single(n))) return "quantity";
    if (quantities.length > 1) return "products";
    const counted = quantities.length === 1;
    // A wrapped title without a second price or count is still one item.
    if (
      titleBoxes.has(row.box) &&
      !counted &&
      !/^(?:共|数量|合计|总计|规格|颜色|已选)/.test(compact)
    )
      newTitle = true;
    if (!counted && !priced) continue;
    const last = products.at(-1);
    if (
      !last ||
      (counted && last.counted) ||
      (priced && last.priced && newTitle)
    ) {
      products.push({ priced, counted });
    } else {
      last.counted ||= counted;
      last.priced ||= priced;
    }
    newTitle = false;
  }
  if (products.length > 1) return "products";
  // Compare the strongest actual payment fields, not the sum of every
  // monetary value. Xianyu separately labels its transaction price.
  const best = payments.reduce((rank, p) => Math.max(rank, p.rank), 0);
  const winners = payments.filter((p) => p.rank === best);
  if (
    winners.length > 1 ||
    winners[0]?.multiple ||
    (!visible.some((row) => row.text.includes("闲鱼")) &&
      payments.filter((p) => p.rank >= 4).length > 1)
  )
    return "payment";
  return null;
}
