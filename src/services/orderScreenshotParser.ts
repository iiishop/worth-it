import { orderCurrency } from "./screenshotPrice";
import { parsePayment } from "./payment";
import {
  orderMarker,
  reviewOrder,
  type Payment,
  readingOrder,
} from "./orderScope";
import { productSlot, screenContent } from "./productSlot";
import { day } from "../domain/model";
import { toFen } from "./shareText";
import { privateRows } from "./orderScreenshotPrivacy";
import type {
  OcrLine,
  OcrResult,
  OrderScreenshotParseResult,
  OrderCategoryId,
} from "./orderScreenshotTypes";

const channels: [string, RegExp][] = [
  ["闲鱼", /闲鱼|卖家昵称|成交价/],
  ["拼多多", /拼多多|多多支付|拼单时间|来拼小圈|再次拼单/],
  ["京东", /京东|秒送|\bJD\b/i],
  ["天猫", /天猫/],
  ["淘宝", /淘宝/],
];
const categories: [OrderCategoryId, RegExp][] = [
  ["peripheral", /键盘|鼠标|显示器|手柄|扩展坞|鼠垫/],
  ["clothes", /短袖|衣|裤|鞋|袜|裙|外套|T恤|夹克|旅行箱|背包|帆布包|手提包/],
  ["home", /床|桌|椅|灯|沙发|家居|收纳|加湿器|枕/],
  ["daily", /洗面|洗发|护肤|面霜|口红|面膜|美妆|洁面|牙刷|纸巾/],
  ["hobby", /手办|模型|盲盒|玩具|积木|潮玩|收藏|乐高/],
  ["digital", /手机|电脑|平板|相机|耳机|充电|快充|电源|CUKTEC|iPhone/i],
];
export function categoryForName(name: string) {
  return categories.find(([, re]) => re.test(name))?.[0];
}
const feed = /来拼小圈|品牌特卖|清仓.*折起|猜你喜欢|为你推荐/;
const store = /店铺|旗舰店|专卖店|自营|京东自|超市|店$/;
const date = /((?:19|20)\d{2})[-./年](\d{1,2})[-./月](\d{1,2})日?/;
const paid = /实付(?:款|金额)?|成交价|到手价?|合计|总计|应付/;
const discount =
  /(?:支付)?优惠|共减|原价|已减|挂牌|退款|立减|运费|商品总价|折扣|减免/;
const amount = /(?:¥\s*(\d[\d,.]*)|(\d[\d,.]*)\s*元)/;
const controls =
  /商品信息|感谢使用|订单|配送|发货|预售|时间|支付|付款|收货|交易|物流|放入我的潮玩柜|再次拼单|联系客服|联系卖家|更多|售后|评价|包邮|复制|小票|成功|^详情$|^(京东|秒送|淘宝|天猫|拼多多|闲鱼|JD)$/i;
const skuPrefix =
  /^(?:数量\s*)?[×xX*]\s*\d+[,，\s]*|^(?:规格|颜色分类|已选|型号)[:\s]*/;
const trimEnd = /[\s∨>›»]+$/;

// Only known object classes may become suggestions. Drop generic scene,
// person and unknown labels instead of copying arbitrary strings.
const objects: [RegExp, string, OrderCategoryId][] = [
  [/^(camera|digital camera|相机)$/i, "相机", "digital"],
  [
    /^(electronics?|electronic device|gadget|电子产品)$/i,
    "电子产品",
    "digital",
  ],
  [/^(mobile phone|smartphone|手机)$/i, "手机", "digital"],
  [/^(computer|laptop|电脑)$/i, "电脑", "digital"],
  [/^(headphones?|耳机)$/i, "耳机", "digital"],
  [/^(shoes?|footwear|sneakers?|鞋)$/i, "鞋子", "clothes"],
  [/^(handbag|bag|backpack|luggage|包)$/i, "包", "clothes"],
  [/^(clothing|apparel|dress|shirt|t-shirt|fashion|服装)$/i, "服装", "clothes"],
  [/^(furniture|home goods|household item|家具)$/i, "家具", "home"],
  [/^(chair|椅子)$/i, "椅子", "home"],
  [/^(keyboard|computer keyboard|键盘)$/i, "键盘", "peripheral"],
  [/^(toy|玩具)$/i, "玩具", "hobby"],
  [/^(cosmetics|美妆)$/i, "美妆", "daily"],
];

// A single OCR row can contain several competing amounts. Keep the
// label with its own value, including when its value wraps to the next row.
const wrappedLabel = new RegExp("^(" + paid.source + ")[:\\s()]*$");
const priceBoundary = new RegExp(
  "(?=" + paid.source + "|" + discount.source + ")",
);
function priceFields(text: string) {
  return text.replace(/免运费/g, "").split(priceBoundary);
}

function facts(lines: OcrLine[], channel: string | null) {
  const dates =
    channel === "淘宝" || channel === "天猫"
      ? ["创建时间", "付款时间", "下单时间", "支付时间"]
      : ["下单时间", "拼单时间", "付款时间", "支付时间", "创建时间"];
  const payments: Payment[] = [];
  let priceCurrency: OrderScreenshotParseResult["priceCurrency"];
  let priceRank = 0,
    dateRank = 0;
  let purchaseDate: string | null = null,
    purchasePriceCents: number | null = null;
  for (const [i, { text }] of lines.entries()) {
    const previous = lines[i - 1]?.text ?? "";
    const dm = text.match(date);
    if (dm) {
      const label = dm.index === 0 ? previous : text;
      const index = dates.findIndex((key) => label.includes(key));
      const rank =
        index >= 0
          ? 10 - index
          : Number(!channel && !/配送|发货|预售|成交|预计/.test(label));
      const iso = [dm[1], dm[2].padStart(2, "0"), dm[3].padStart(2, "0")].join(
        "-",
      );
      if (rank > dateRank && day.safeParse(iso).success) {
        dateRank = rank;
        purchaseDate = iso;
      }
      continue;
    }
    const prior = priceFields(previous).at(-1)!;
    for (const field of priceFields(text)) {
      if (discount.test(field)) continue;
      const inline = field.match(paid);
      const key = inline?.[0] ?? prior.match(wrappedLabel)?.[1];
      const value = inline ? field.slice(inline[0].length) : field;
      const m = value.match(amount);
      const raw =
        m?.[1] ?? m?.[2] ?? value.match(/^[:\s]*(\d[\d,.]*)\s*$/)?.[1];
      if (
        !raw ||
        (!key && !m && !/^\d+\.\d\d$/.test(field)) ||
        (!inline && discount.test(prior) && !amount.test(prior)) ||
        /[-−]\s*$/.test(value.slice(0, m?.index))
      )
        continue;
      const cents = toFen(raw);
      const rank = !key
        ? 1
        : /合计|总计|应付/.test(key)
          ? 2
          : /到手/.test(key)
            ? 3
            : key === "成交价" && channel === "闲鱼"
              ? 5
              : 4;
      if (cents === undefined) continue;
      payments.push({
        box: lines[i].box,
        rank,
        multiple:
          (field
            .replace(/[-−]\s*¥[\d.,]+/g, "")
            .match(/¥\s*[\d,.]+\s*元?|[\d,.]+\s*元/g)?.length ?? 0) > 1,
      });
      if (rank > priceRank) {
        purchasePriceCents = cents;
        priceCurrency = orderCurrency(value, channel);
        priceRank = rank;
      }
    }
  }
  return { purchaseDate, purchasePriceCents, priceCurrency, payments };
}

function inferBox(
  input: OcrResult,
  title: OcrLine,
  nearby: OcrLine[],
  blocked: Set<OcrLine>,
  anchored: boolean,
) {
  const { x, y, width: w, height: h } = title.box;
  const width = Math.min(0.31, x - (anchored ? 0.05 : 0.06));
  const height = (width * input.imageWidth) / input.imageHeight;
  if (!(
    x >= 0.25 &&
    x <= 0.48 &&
    w > 0 &&
    w + x <= 1 &&
    y >= 0.06 &&
    y + height <= 1 &&
    height > h &&
    h > 0
  ))
    return null;
  for (const { box } of blocked) {
    if (
      box.x < 0.03 + width &&
      box.x + box.width > 0.03 &&
      box.y < y + height &&
      box.y + box.height > y
    )
      return null;
  }
  const anchor =
    anchored ||
    nearby.some(
      ({ text, box }) =>
        box.y >= y &&
        box.y < y + height &&
        box.x >= x - 0.05 &&
        !discount.test(text) &&
        (amount.test(text) ||
          paid.test(text) ||
          skuPrefix.test(text) ||
          /套装|颜色|色|尺码|容量/.test(text)),
    );
  return anchor ? { x: 0.03, y, width, height } : null;
}

function itemSupport(text: string) {
  return (
    paid.test(text) ||
    amount.test(text) ||
    skuPrefix.test(text) ||
    /颜色|色|尺码|容量/.test(text)
  );
}

// A category match is deliberately weaker than evidence for a product.
// In a protected section require a concrete product head noun, not a
// category anywhere in a longer phrase. Never infer a brand from it.
const itemName =
  /(?:相机|耳机|键盘|鼠标|显示器|平板电脑|充电宝|旅行箱|背包|手提包|帆布包|短袖|外套|运动鞋|折叠椅|台灯|手办|盲盒|洗面奶)$/;
const merchantHeading = /^(京东自营|京东超市)$|(?:官方旗舰店|官方专卖店)$/;
const platformLabel = /^(闲鱼|京东|淘宝|天猫|拼多多)$/;

// With a trusted merchant, explicit variant and a priced order, the
// structure identifies the title slot independently of the category.
function hasCardDetails(
  title: string,
  spec: string,
  total: OcrLine | undefined,
  blocked: Set<OcrLine>,
) {
  return (
    !!total &&
    !blocked.has(total) &&
    /^(?:规格|颜色|颜色分类|型号|已选|尺码|容量)[:\s]+\S|^(?:数量\s*)?[×xX*]\s*\d+/.test(
      spec,
    ) &&
    paid.test(total.text) &&
    /\d/.test(total.text) &&
    !controls.test(title) &&
    !store.test(title) &&
    !paid.test(title) &&
    !skuPrefix.test(title) &&
    !channels.some(([, re]) => re.test(title)) &&
    /[\p{Script=Han}a-z]{2}/iu.test(title)
  );
}

function confirmedCards(rows: OcrLine[], blocked: Set<OcrLine>) {
  const confirmed = new Set<OcrLine>();
  for (const [i, title] of rows.entries()) {
    if (blocked.has(title)) continue;
    const before = rows[i - 1];
    const next = rows[i + 1];
    const support = next && !blocked.has(next) && itemSupport(next.text);
    if (
      before &&
      !blocked.has(before) &&
      merchantHeading.test(before.text) &&
      support &&
      (itemName.test(title.text) ||
        /^[a-z0-9][a-z0-9 ….-]*$/i.test(title.text) ||
        hasCardDetails(title.text, next.text, rows[i + 2], blocked))
    ) {
      confirmed.add(before);
      confirmed.add(title);
    } else if (
      itemName.test(title.text) &&
      !channels.some(([, pattern]) => pattern.test(title.text)) &&
      (support || /^订单(?:编)?号/.test(next?.text ?? ""))
    ) {
      confirmed.add(title);
    } else continue;
    if (support) confirmed.add(next);
  }
  return confirmed;
}

// These markers may supply a fact but cannot authorize adjacent text.
const markers: [string, RegExp][] = [
  ["拼多多", /^(?:多多支付|再次拼单|来拼小圈|拼单时间(?:[:\s\d./年月日-]*))$/],
  ["闲鱼", /^(?:感谢使用闲鱼|卖家昵称|成交价)/],
  ["京东", /^(?:秒送|JD)$/i],
];
function platformFact(text: string) {
  if (platformLabel.test(text)) return text;
  return markers.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}
const timeLabel = /^(?:下单|拼单|付款|支付|创建)时间/;

// Locate merchandise from the title and its right-hand price column.
// A summary is corroboration only, never permission to ignore another count.
function merchandise(rows: OcrLine[], mask: Set<OcrLine>, input: OcrResult) {
  const clear = rows.filter((r) => !mask.has(r));
  const summary = clear.some((r) => /商品总价.*共\s*[一1]\s*件/.test(r.text));
  const market = rows.find((r) => /^\[企\].*集市$/.test(r.text));
  const anchors = new Set<OcrLine>();
  const poster = new Set<OcrLine>();
  for (const title of clear) {
    const { x, y, height } = title.box;
    if (
      x < 0.25 ||
      x > 0.48 ||
      !/[\p{Script=Han}a-z]{2}/iu.test(title.text) ||
      controls.test(title.text) ||
      discount.test(title.text) ||
      paid.test(title.text) ||
      skuPrefix.test(title.text)
    )
      continue;
    const h = (Math.min(0.31, x - 0.05) * input.imageWidth) / input.imageHeight;
    // A title alone cannot claim the text to its left. Locate its price
    // on the same baseline and corroborate with a count or summary.
    const price = clear.find(
      ({ box, text }) =>
        box.x >= 0.65 &&
        /^¥\s*\d/.test(text) &&
        box.y < y + height &&
        box.y + box.height > y,
    );
    if (
      !price ||
      !(
        summary ||
        clear.some(
          ({ box, text }) =>
            box.x >= 0.65 &&
            box.y >= y - height &&
            box.y < y + h &&
            /^[×xX*]\s*\d/.test(text),
        )
      )
    )
      continue;
    anchors.add(title);
    // The first text baseline is inset from the image edge. Test box
    // overlap, including taller poster lines above that baseline.
    const top = Math.min(y, price.box.y) - Math.max(height, price.box.height);
    for (const r of clear) {
      const b = r.box;
      const overlap = Math.min(b.y + b.height, y + h) - Math.max(b.y, top);
      if (
        b.x + b.width <= x &&
        overlap >= b.height / 2 &&
        !orderMarker(r.text) &&
        !platformFact(r.text) &&
        !store.test(r.text)
      )
        poster.add(r);
    }
  }
  // The market heading itself can be masked as an address. Only admit the
  // geometrically confirmed title immediately under it, never the heading.
  const marketTitle =
    market &&
    [...anchors].find(
      (r) => r.box.y > market.box.y && r.box.y - market.box.y < 0.15,
    );
  return { anchors, poster, marketTitle };
}

function pageRows(input: OcrResult) {
  const ordered = readingOrder(
    input.lines
      .filter((row) => screenContent(row) || /^\[企\].*集市/.test(row.text))
      .map(({ text, box }) => ({
        text: text
          .split("…")
          .map((part) => part.normalize("NFKC"))
          .join("…")
          .trim()
          .replace(trimEnd, ""),
        box,
      }))
      .sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x),
  );
  const cutoff = ordered.findIndex((row) => feed.test(row.text));
  const content = cutoff < 0 ? ordered : ordered.slice(0, cutoff);
  // Keep the original privacy boundary separate from the stricter
  // allowlist for copying titles and deriving thumbnail coordinates.
  const mask = privateRows(content);
  const { anchors, poster, marketTitle } = merchandise(content, mask, input);
  const rows = content.filter((r) => !poster.has(r));
  const blocked = new Set(mask);
  const cards = confirmedCards(rows, blocked);
  if (marketTitle) cards.add(marketTitle);
  const slot = productSlot(rows, blocked);
  slot?.parts.forEach((row) => cards.add(row));
  return {
    rows,
    mask,
    blocked,
    cards,
    slot,
    anchors,
    taobao: !!marketTitle,
    footer: ordered[cutoff],
  };
}

function orderLines({
  rows,
  blocked,
  cards,
  footer,
}: ReturnType<typeof pageRows>) {
  const lines: OcrLine[] = [];
  const factLines: OcrLine[] = [];
  let channel: string | null = null;
  let restricted = false;
  for (const [i, line] of rows.entries()) {
    const { text } = line;
    channel ??= platformFact(text);
    if (blocked.has(line)) {
      restricted = true;
      continue;
    }
    // A validated card admits its own rows only. Never reopen the rest
    // of the screenshot because a price or a platform label was found.
    if (!restricted || cards.has(line)) {
      if (!restricted || merchantHeading.test(text))
        channel ??=
          channels.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
      if (text) lines.push(line);
      factLines.push(line);
      continue;
    }
    const previous = rows[i - 1].text;
    if (
      paid.test(text) ||
      amount.test(text) ||
      timeLabel.test(text) ||
      (timeLabel.test(previous) && date.test(text)) ||
      (wrappedLabel.test(previous) && /^\d+(?:\.\d{1,2})?$/.test(text))
    )
      factLines.push(line);
    blocked.add(line);
  }
  if (footer) {
    channel ??= platformFact(footer.text);
    blocked.add(footer);
  }
  // A reference is a weak platform hint, never evidence of an order by itself.
  if (
    !channel &&
    rows.some((row) => /^支付宝交易号/.test(row.text)) &&
    (cards.size ||
      lines.some((row) => /订单详情|商品总价|下单时间|规格/.test(row.text)))
  )
    channel = "淘宝";
  return { lines, factLines, channel };
}

function summarizeLabels(input: OcrResult) {
  const imageLabels = (input.imageLabels ?? [])
    .filter(
      ({ label, confidence }) =>
        confidence >= 0.6 &&
        confidence <= 1 &&
        objects.some(([pattern]) => pattern.test(label)),
    )
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, 3)
    .map(({ label, confidence }) => ({ label, confidence }));
  const visual = objects.find(([pattern]) =>
    pattern.test(imageLabels[0]?.label),
  );
  return { imageLabels, visual };
}

export function parseOrderScreenshot(
  input: OcrResult,
): OrderScreenshotParseResult {
  const page = pageRows(input);
  const { rows, mask, blocked, slot, cards } = page;
  // A validated product card owns its page. For all other pages, decide
  // before orderLines infers a marketplace from a store or transaction ID.
  if (!cards.size) {
    const payment = parsePayment(rows, mask, platformFact);
    if (payment) return payment;
  }
  const { lines, factLines, channel: platform } = orderLines(page);
  const channel = platform ?? (page.taobao ? "淘宝" : slot ? "拼多多" : null);
  const { imageLabels, visual } = summarizeLabels(input);
  const {
    purchaseDate,
    purchasePriceCents: price,
    priceCurrency,
    payments,
  } = facts(factLines, channel);
  const merchantIndex = lines.findIndex(({ text }) => store.test(text));
  const merchant = lines[merchantIndex];
  const candidates = lines.filter(({ text }, i) => {
    if (i <= merchantIndex) return false;
    return (
      !controls.test(text) &&
      !discount.test(text) &&
      !paid.test(text) &&
      !date.test(text) &&
      !skuPrefix.test(text) &&
      /[\p{Script=Han}a-z]{2}/iu.test(text)
    );
  });
  const title =
    slot?.title ?? candidates.find((row) => row.box.x >= 0.22) ?? candidates[0];
  const reviewReason = reviewOrder(rows, mask, candidates, payments);
  const purchasePriceCents = reviewReason ? null : price;
  const photo =
    !reviewReason &&
    !channel &&
    purchasePriceCents === null &&
    !purchaseDate &&
    !lines.some(({ text }) => /订单|下单|实付|小票/.test(text)) &&
    lines.length <= 3;
  const name = photo
    ? (visual?.[1] ?? null)
    : title?.text.replace(amount, "").trim() || null;
  const nearby = slot
    ? []
    : lines.slice(lines.indexOf(title) + 1, lines.indexOf(title) + 4);
  const next = title && nearby.find(({ box }) => box.x >= title.box.x - 0.05);
  const skuSpec =
    !photo &&
    title &&
    channel !== "闲鱼" &&
    next &&
    next.box.y - title.box.y < 0.09 &&
    (skuPrefix.test(next.text) || candidates.includes(next))
      ? next.text
          .replace(skuPrefix, "")
          .replace(/[【】\][\s]+$/g, "")
          .replace(/^【/, "")
          .trim() || null
      : null;
  const titleTruncated = !!name && /(?:…|\.{2,})$/.test(name);
  const cue =
    title &&
    (channel ||
      (purchaseDate &&
        price !== null &&
        factLines.some((row) => paid.test(row.text))))
      ? inferBox(
          input,
          title,
          nearby,
          blocked,
          !!slot || page.anchors.has(title),
        )
      : null;
  const thumbnailCropBox = reviewReason ? null : cue;
  const actual = payments.filter((p) => p.rank >= 4);
  const modelHints: string[] = [];
  if (titleTruncated && thumbnailCropBox) {
    const { x, y, width, height } = thumbnailCropBox;
    for (const { box, text } of lines) {
      if (
        box.x >= x &&
        box.x + box.width <= x + width &&
        box.y >= y &&
        box.y + box.height <= y + height &&
        /^(?:\d{1,5}(?:W(?:快充)?|mAh|GB|TB|Hz|英寸)|[A-Z]{1,6}[- ]?\d{1,4}(?:Pro|Max|Plus)?)$/i.test(
          text,
        )
      )
        modelHints.push(text);
    }
  }
  const matched = categoryForName([name, skuSpec, ...modelHints].join(" "));
  const suggestedCategoryId = matched ?? visual?.[2] ?? (name ? "other" : null);
  const warnings: string[] = [];
  if (!name || purchasePriceCents === null || !purchaseDate || !channel)
    warnings.push("partial");
  if (titleTruncated) warnings.push("title_truncated");
  return {
    reviewReason,
    ...(reviewReason && cue ? { reviewCropBox: cue } : {}),
    ...(reviewReason &&
    price !== null &&
    actual.length === 1 &&
    !actual[0].multiple
      ? { orderTotalCents: price }
      : {}),
    recognitionMode: photo ? "product_photo" : "order_screenshot",
    imageLabels,
    name,
    titleTruncated,
    priceCurrency,
    purchasePriceCents,
    purchaseDate,
    channel,
    storeName: photo ? null : (slot?.store ?? merchant?.text ?? null),
    skuSpec,
    suggestedCategoryId,
    thumbnailCropBox,
    modelHints,
    confidence: photo
      ? (imageLabels[0]?.confidence ?? 0)
      : [
          !!name && !titleTruncated,
          purchasePriceCents !== null,
          !!purchaseDate,
          !!channel,
        ].filter(Boolean).length / 4,
    warnings,
    sourceEngine: "ocr",
  };
}
export { parseHoldingScreenshot } from "./holdingScreenshotParser";
