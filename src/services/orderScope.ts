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
const unit = new RegExp(
  "(?:数量:?\\s*[×xX*]?|[×xX*])\\s*(" + numeral + ")(?=件|$|[,，;；\\s])",
  "g",
);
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
  titles: OcrLine[],
  payments: Payment[],
): ReviewReason | null {
  const titleBoxes = new Set(titles.map((t) => t.box));
  const listPrices = new Set(
    payments.filter((p) => p.rank === 1).map((p) => p.box),
  );
  const products: { priced: boolean; counted: boolean }[] = [];
  let newTitle = false;
  for (const row of purchaseRows(lines)) {
    const compact = row.text.replace(/\s/g, "");
    if (/合并付|合单|多件商品|多笔订单/.test(compact)) return "products";
    for (const match of compact.matchAll(total))
      if (!single(match[1])) return "quantity";
    if (/数量:?$|×$/.test(compact)) return "quantity";
    const quantities = Array.from(row.text.matchAll(unit));
    if (quantities.some((m) => !single(m[1]))) return "quantity";
    if (quantities.length > 1) return "products";
    const counted = quantities.length === 1,
      priced = listPrices.has(row.box);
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
    (!lines.some((row) => row.text.includes("闲鱼")) &&
      payments.filter((p) => p.rank >= 4).length > 1)
  )
    return "payment";
  return null;
}
