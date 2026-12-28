import type {
  OcrLine,
  OcrResult,
  OrderCandidate,
  ThumbnailAnchor,
  OrderScreenshotParseResult,
} from "../orderScreenshotTypes";
import type { productSlot } from "../productSlot";
import { reviewOrder } from "../orderScope";
import { isPrivateOrderText } from "../orderScreenshotPrivacy";
import { platformFact } from "./detectChannel";
import { orderDate, date } from "./time";
import { money, amount, paid, discount, type Settlement } from "./money";

export const store = /店铺|旗舰店|专卖店|自营|京东自|超市|店$/;
export const controls =
  /已签收|预计送达|联系卖家|支付宝|^标价|商品信息|感谢使用|订单|配送|发货|预售|时间|支付|付款|收货|交易|物流|售后|评价|包邮|复制|小票|成功|^详情$|^(京东|秒送|淘宝|天猫|拼多多|闲鱼|JD)$/i;
export const skuPrefix =
  /^(?:数量\s*)?[×xX*]\s*\d+[,，\s]*|^(?:规格|颜色分类|已选|型号)[:\s]*/;
export interface CardInput {
  rows: OcrLine[];
  lines: OcrLine[];
  factLines: OcrLine[];
  channel: string | null;
  slot: ReturnType<typeof productSlot>;
  anchors: Set<OcrLine>;
  blocked: Set<OcrLine>;
  mask: Set<OcrLine>;
  footer?: OcrLine;
  input: OcrResult;
}
type Policy = {
  source: NonNullable<OrderScreenshotParseResult["parserSource"]>;
  channel: string | null;
  skip?: RegExp;
  wrapListing?: boolean;
  settlement: Settlement;
};
const variant = /^(规格|颜色|尺码|已选|型号|容量)|色|码$|件装/;
const boundary =
  /申请退款|再买|售后|评价|联系|物流|店铺|运费|实付|成交价|商品总价|订单|时间|合计|推荐/;
const quantity = /^(?:数量[: ]*)?[×xX*]\s*\d+/;
function anchorFor(
  card: CardInput,
  title: OcrLine,
  next?: OcrLine,
): ThumbnailAnchor | null {
  const b = title.box;
  if (!b.height || !b.width) return null;
  const priceColumn = card.lines.some(
    (r) =>
      Math.abs(r.box.y - b.y) < b.height &&
      r.box.x > b.x &&
      amount.test(r.text),
  );
  const side = priceColumn || b.x >= 1 - b.x - b.width ? "left" : "right";
  const scale = card.input.imageHeight / card.input.imageWidth;
  let upper = 0,
    lower = card.footer?.box.y ?? 1;
  const excludeBoxes = [...card.blocked]
    .filter((r) => r !== card.footer)
    .map((r) => r.box);
  for (const r of card.rows) {
    const a = r.box;
    if (
      a.y + a.height <= b.y &&
      (a.x + a.width > b.x || boundary.test(r.text) || card.blocked.has(r))
    )
      upper = Math.max(upper, a.y + a.height);
    if (
      a.y > b.y + b.height &&
      (boundary.test(r.text) || card.blocked.has(r) || r === next)
    )
      lower = Math.min(lower, a.y);
  }
  if (next) lower = Math.min(lower, next.box.y);
  if (lower <= b.y || Math.max(b.x, 1 - b.x - b.width) < b.height * scale)
    return null;
  const clean = (v: number) => Number(v.toFixed(10));
  const box = (a: OcrLine["box"]) => ({
    x: clean(a.x),
    y: clean(a.y),
    width: clean(a.width),
    height: clean(a.height),
  });
  return {
    textBox: box(b),
    side,
    upperBoundY: clean(upper),
    lowerBoundY: clean(lower),
    excludeBoxes: excludeBoxes.map(box),
  };
}
export function readCard(card: CardInput, policy: Policy) {
  const { rows, lines, mask, anchors, slot, factLines } = card;
  const { source, channel, skip, settlement } = policy;
  const purchaseDate = orderDate(factLines, channel);
  const merchantIndex = lines.findIndex((r) => store.test(r.text));
  const merchant = lines[merchantIndex];
  // A banner above a confirmed store/card pair is not a second list
  // price. Keep explicit settlement roles and all count evidence.
  const priceLines =
    merchant && lines.slice(merchantIndex + 1).some((r) => anchors.has(r))
      ? factLines.filter(
          (r) => r.box.y + r.box.height >= merchant.box.y || paid.test(r.text),
        )
      : factLines;
  const {
    purchasePriceCents: price,
    priceCurrency,
    payments,
  } = money(priceLines, channel, rows, settlement);
  const totalIndex = lines.findIndex((r) => paid.test(r.text));
  const candidates = lines.filter(
    ({ text }, i) =>
      i > merchantIndex &&
      (totalIndex < 0 || i < totalIndex) &&
      !platformFact(text) &&
      !skip?.test(text) &&
      !store.test(text) &&
      !controls.test(text) &&
      !discount.test(text) &&
      !date.test(text) &&
      !skuPrefix.test(text) &&
      /\p{L}{2}/u.test(text),
  );
  const title =
    slot?.title ??
    candidates.find((r) => anchors.has(r)) ??
    candidates.find(
      (r) =>
        !mask.size &&
        lines.some(
          (support) =>
            support.box.y > r.box.y &&
            support.box.y - r.box.y <= 3.5 * r.box.height &&
            Math.abs(support.box.x - r.box.x) * card.input.imageWidth <=
              r.box.height * card.input.imageHeight &&
            (skuPrefix.test(support.text) ||
              variant.test(support.text) ||
              paid.test(support.text)),
        ),
    ) ??
    candidates[0];
  const titles: OcrLine[] = title ? [title] : [];
  for (const r of candidates) {
    const last = titles.at(-1);
    if (!last || r.box.y <= last.box.y || variant.test(r.text)) continue;
    const between = lines.filter(
      (l) => l.box.y >= last.box.y && l.box.y < r.box.y,
    );
    if (
      anchors.has(r) ||
      (between.some((l) => quantity.test(l.text)) &&
        Math.abs(last.box.x - r.box.x) <
          (r.box.height * card.input.imageHeight) / card.input.imageWidth)
    )
      titles.push(r);
  }
  const reviewReason =
    titles.length > 1
      ? "products"
      : reviewOrder(rows, mask, candidates, payments);
  const purchasePriceCents = reviewReason ? null : price;
  const items: OrderCandidate[] = [];
  for (const [i, row] of titles.entries()) {
    const next = titles[i + 1];
    let name = row.text.replace(amount, "").trim();
    let skuSpec: string | null = null;
    const start = rows.findIndex((r) => r.box === row.box);
    const tolerance =
      (row.box.height * card.input.imageHeight) / card.input.imageWidth;
    for (const line of rows.slice(start + 1, start + 6)) {
      if (
        line === next ||
        card.blocked.has(line) ||
        boundary.test(line.text) ||
        paid.test(line.text)
      )
        break;
      if (
        Math.abs(line.box.x - row.box.x) > tolerance ||
        amount.test(line.text)
      )
        continue;
      if (slot && slot.parts.includes(line)) continue;
      if (line.box.y - row.box.y > row.box.height * 3.5) break;
      if (
        skuPrefix.test(line.text) ||
        (candidates.includes(line) &&
          (variant.test(line.text) ||
            (!policy.wrapListing && /[\d\s]/.test(line.text))))
      ) {
        const spec = line.text
          .replace(skuPrefix, "")
          .replace(/[【】\][\s]+$/g, "")
          .replace(/^【/, "")
          .trim();
        if (spec && !isPrivateOrderText(spec)) skuSpec = spec;
        break;
      }
      if (
        (policy.wrapListing || anchors.has(row)) &&
        !slot &&
        !/…|\.{2,}$/.test(name) &&
        candidates.includes(line) &&
        !isPrivateOrderText(name + " " + line.text)
      )
        name += " " + line.text;
    }
    if (!name || isPrivateOrderText(name)) continue;
    const thumbnailAnchor =
      channel ||
      (purchaseDate &&
        price !== null &&
        factLines.some((r) => paid.test(r.text)))
        ? anchorFor(card, row, next)
        : null;
    items.push({
      name,
      skuSpec,
      titleTruncated: /(?:…|\.{2,})$/.test(name),
      purchasePriceCents,
      priceCurrency,
      thumbnailAnchor,
    });
  }
  return {
    purchaseDate,
    price,
    priceCurrency,
    payments,
    merchant,
    title,
    reviewReason,
    purchasePriceCents,
    items,
    source,
  };
}
