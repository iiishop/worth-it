import { matchPayment, type PaymentContext } from "./paymentMatch";
import { paid, discount, amount, wrappedLabel } from "./orders/money";
import { date } from "./orders/time";
import { detectChannel, platformFact, channels } from "./orders/detectChannel";
import { readCard, store, controls, skuPrefix } from "./orders/layout";
import { jd } from "./orders/channels/jd";
import { taobao } from "./orders/channels/taobao";
import { xianyu } from "./orders/channels/xianyu";
import { pdd } from "./orders/channels/pdd";
import { sameBaseline } from "./receiptLayout";
import { recommendTags } from "./tagRecommender";
import type { BuiltInTag } from "../domain/tagTaxonomy";
import { parsePayment } from "./payment";
import { orderMarker, readingOrder } from "./orderScope";
import { productSlot, screenContent } from "./productSlot";
import { privateRows, privateOrderFields } from "./orderScreenshotPrivacy";
import type {
  OcrLine,
  OcrResult,
  OrderScreenshotParseResult,
  OrderCategoryId,
} from "./orderScreenshotTypes";

// Project canonical tags onto the smaller set of built-in category IDs.
// All spelling, alias, accessory and negation rules belong to recommendTags.
const categoryTags: [OrderCategoryId, BuiltInTag[]][] = [
  [
    "peripheral",
    ["键盘", "桌面好物", "鼠标", "鼠标垫", "显示器", "手柄", "扩展坞"],
  ],
  [
    "clothes",
    [
      "穿搭",
      "短袖",
      "卫衣",
      "裤装",
      "半身裙",
      "袜子",
      "鞋履",
      "包袋",
      "行李箱",
    ],
  ],
  [
    "home",
    [
      "家具",
      "灯具",
      "桌子",
      "椅子",
      "床品",
      "沙发",
      "收纳",
      "小家电",
      "加湿器",
      "枕头",
    ],
  ],
  ["daily", ["美妆", "护肤", "个护", "洗发", "洁面", "牙刷", "日用囤货"]],
  ["hobby", ["手办盲盒", "模型", "玩具", "积木", "收藏"]],
  [
    "digital",
    [
      "数码",
      "数码配件",
      "手机",
      "电脑",
      "笔记本",
      "平板",
      "耳机",
      "摄影",
      "存储",
      "路由器",
    ],
  ],
];
export function categoryForName(name: string) {
  const tags = new Set(recommendTags({ name }).map((t) => t.tag));
  return categoryTags.find(([, roots]) =>
    roots.some((tag) => tags.has(tag)),
  )?.[0];
}
const feed = /拼小圈|品牌特卖|清仓.*折起|猜你喜欢|为你推荐/;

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

function itemSupport(text: string) {
  return (
    paid.test(text) ||
    amount.test(text) ||
    skuPrefix.test(text) ||
    /颜色|色|尺码|容量/.test(text)
  );
}

const merchantHeading = /^(京东自营|京东超市)$|(?:官方旗舰店|官方专卖店)$/;
const letters = /\p{L}{2}/u;

// In a protected section admit only the card's own rows. A bare field
// heading still owns its following value, even immediately above a total.
function confirmedCards(
  rows: OcrLine[],
  blocked: Set<OcrLine>,
  anchors: Set<OcrLine>,
) {
  const confirmed = new Set(anchors);
  let protectedBy: OcrLine | undefined;
  for (const [i, title] of rows.entries()) {
    if (blocked.has(title)) {
      protectedBy = title;
      continue;
    }
    if (
      !protectedBy ||
      /[×*]\s*\d/.test(title.text) ||
      !letters.test(title.text) ||
      controls.test(title.text) ||
      store.test(title.text) ||
      paid.test(title.text) ||
      discount.test(title.text) ||
      skuPrefix.test(title.text) ||
      channels.some(([, re]) => re.test(title.text))
    )
      continue;
    const before = rows[i - 1],
      next = rows[i + 1];
    if (!next) continue;
    const support = !blocked.has(next) && itemSupport(next.text);
    const heading = !blocked.has(before) && merchantHeading.test(before.text);
    const open =
      blocked.has(before) &&
      /^(?:收货|收件|联系|联络|自提|寄件|配送|地址|姓名|电话)(?:人|点|信息|地址|方式|号码)?[:]?$/.test(
        before.text.replace(/\s/g, ""),
      );
    const reference =
      /单号|编号|订单号|交易号/.test(protectedBy.text) &&
      !(protectedBy.text.endsWith("号") && /^[a-z0-9-]+$/i.test(before.text));
    if (!heading && /[A-Za-z]\d+/.test(before.text) && !blocked.has(before))
      continue;
    if (
      !heading &&
      (open ||
        reference ||
        (!blocked.has(before) &&
          platformFact(before.text) &&
          !/^订单(?:编)?号/.test(next.text)))
    )
      continue;
    if (!support && !/^订单(?:编)?号/.test(next.text)) continue;
    if (heading) confirmed.add(before);
    confirmed.add(title);
    if (support) confirmed.add(next);
  }
  return confirmed;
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
  const details = new Set<OcrLine>();
  for (const title of clear) {
    const { x, y, height } = title.box;
    if (
      x * input.imageWidth < 1.6 * height * input.imageHeight ||
      !letters.test(title.text) ||
      amount.test(title.text) ||
      controls.test(title.text) ||
      discount.test(title.text) ||
      paid.test(title.text) ||
      skuPrefix.test(title.text)
    )
      continue;
    const h = (x * input.imageWidth) / input.imageHeight;
    // A title alone cannot claim the text to its left. Locate its price
    // on the same baseline and corroborate with a count or summary.
    const price = clear.find(
      ({ box, text }) =>
        box.x >= x + title.box.width - height &&
        /^¥\s*\d/.test(text) &&
        sameBaseline(title, { box, text }),
    );
    if (
      !price ||
      !(
        summary ||
        clear.some(
          ({ box, text }) =>
            box.x >= price.box.x - height &&
            box.y >= y - height &&
            box.y < y + h &&
            /^[×xX*]\s*\d/.test(text),
        )
      )
    )
      continue;
    anchors.add(title);
    // The right-hand price can intervene between title and variant in
    // reading order. Admit only unmasked detail cells in those columns,
    // without reopening the surrounding delivery section.
    details.add(price);
    for (const line of clear) {
      const b = line.box;
      if (b.y <= y || b.y >= y + h) continue;
      const aligned =
        Math.abs(b.x - x) * input.imageWidth <= height * input.imageHeight;
      if (
        (aligned && skuPrefix.test(line.text) && b.y - y <= 3.5 * height) ||
        (b.x >= price.box.x - height && /^[×xX*]\s*\d+$/.test(line.text))
      )
        details.add(line);
    }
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
  return { anchors, poster, marketTitle, details };
}

function pageRows(input: OcrResult) {
  const ordered = readingOrder(
    (input.lines.every((r) => !r.box?.height)
      ? input.lines.map(({ text }, i) => ({
          text,
          box: {
            x: 0,
            y: 0.06 + (0.88 * i) / input.lines.length,
            width: 0,
            height: 0,
          },
        }))
      : input.lines
    )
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
  const maskValues = privateOrderFields(content);
  for (const row of maskValues) mask.add(row);
  const { anchors, poster, marketTitle, details } = merchandise(
    content,
    mask,
    input,
  );
  const rows = content.filter((r) => !poster.has(r));
  const blocked = new Set(mask);
  const cards = confirmedCards(rows, blocked, anchors);
  for (const line of details) cards.add(line);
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
    maskValues,
    taobao: !!marketTitle,
    footer: ordered[cutoff],
  };
}

function orderLines({
  rows,
  blocked,
  cards,
  maskValues,
  footer,
}: ReturnType<typeof pageRows>) {
  const lines: OcrLine[] = [];
  const factLines: OcrLine[] = [];
  let channel: string | null = null;
  let restricted = false;

  for (const [i, line] of rows.entries()) {
    const { text } = line;
    if (maskValues.has(line)) continue;
    channel ??= platformFact(text);
    if (blocked.has(line)) {
      // Seller metadata terminates the delivery section. Other identifiers
      // neither open nor close it. Their values remain masked throughout.
      if (/^卖家昵称/.test(text)) restricted = false;
      else if (!/^(支付宝交易号|银行卡)/.test(text)) restricted = true;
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
    if (!rows.some((r) => /^支付宝交易号/.test(r.text)))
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
  context?: PaymentContext,
): OrderScreenshotParseResult {
  const result = parseDocument(input);
  if (context) result.paymentCandidates = matchPayment(input.lines, context);
  return result;
}
function parseDocument(input: OcrResult): OrderScreenshotParseResult {
  const page = pageRows(input);
  const { rows, mask, blocked, slot } = page;
  // A verified marketplace slot can contain a wallet link. A price and
  // count alone also occur on takeout receipts, so keep their status veto.
  const { lines, factLines, channel: platform } = orderLines(page);
  const channel = detectChannel(
    rows.filter((r) => !page.maskValues.has(r)),
    platform ?? (page.taobao ? "淘宝" : slot ? "拼多多" : null),
  );
  const orderSettlement =
    channel &&
    factLines.some((r) => /实付|成交价/.test(r.text)) &&
    factLines.some((r) => /下单时间|创建时间|拼单时间|商品总价/.test(r.text));
  if (
    !slot &&
    (!orderSettlement || rows.some((r) => /^(美团外卖|饿了么)/.test(r.text)))
  ) {
    const payment = parsePayment(rows, mask, (text) =>
      merchantHeading.test(text) ? "order" : platformFact(text),
    );
    if (payment) return payment;
  }
  const { imageLabels, visual } = summarizeLabels(input);
  const cardInput = {
    rows,
    lines,
    factLines,
    channel,
    slot,
    anchors: page.anchors,
    blocked,
    mask,
    footer: page.footer,
    input,
  };
  const parser =
    channel === "京东"
      ? jd
      : channel === "闲鱼"
        ? xianyu
        : channel === "拼多多"
          ? pdd
          : channel === "淘宝" || channel === "天猫"
            ? taobao
            : undefined;
  const {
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
  } = parser
    ? parser(cardInput)
    : readCard(cardInput, { source: "generic", channel, settlement: {} });
  const photo =
    !reviewReason &&
    !channel &&
    purchasePriceCents === null &&
    !purchaseDate &&
    !lines.some(({ text }) => /订单|下单|实付|小票/.test(text)) &&
    lines.length <= 3;
  const first = items[0];
  const name = photo ? (visual?.[1] ?? null) : (first?.name ?? null);
  const skuSpec = photo ? null : (first?.skuSpec ?? null);
  const titleTruncated = !photo && !!first?.titleTruncated;
  const cue = photo ? null : (first?.thumbnailAnchor ?? null);
  const actual = payments.filter((p) => p.rank >= 4);
  const modelHints: string[] = [];
  const specification =
    /^(?:\d{1,5}(?:W(?:快充)?|mAh|GB|TB|Hz|英寸)|[A-Z]{1,6}[- ]?\d{1,4}(?:Pro|Max|Plus)?)$/i;
  if (titleTruncated && cue) {
    const { x, y } = cue.textBox;
    for (const { box, text } of lines) {
      if (
        box.x + box.width <= x &&
        box.y >= y &&
        box.y + box.height <= cue.lowerBoundY &&
        specification.test(text)
      )
        modelHints.push(text);
    }
  }
  // A truncated title may have a specification printed above its baseline
  // in the thumbnail. Use it only for classification on an unmasked card.
  const caption =
    titleTruncated && cue && !mask.size
      ? lines.find(
          (row) =>
            row.box.x < title.box.x &&
            row.box.y < title.box.y &&
            title.box.y - row.box.y < 0.06 &&
            specification.test(row.text),
        )?.text
      : undefined;
  const matched = categoryForName(
    [name, skuSpec, ...modelHints, caption].join(" "),
  );
  const suggestedCategoryId = matched ?? visual?.[2] ?? (name ? "other" : null);
  const warnings: string[] = [];
  if (!name || purchasePriceCents === null || !purchaseDate || !channel)
    warnings.push("partial");
  if (titleTruncated) warnings.push("title_truncated");
  return {
    reviewReason,
    parserSource: source,
    thumbnailAnchor: cue,
    ...(!photo && items.length
      ? { candidates: items, selectedCandidateIndex: 0 }
      : {}),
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
    thumbnailCropBox: null,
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
