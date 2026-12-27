import { matchPayment, type PaymentContext } from "./paymentMatch";
import { assemblePrices, priceParts } from "./priceLayout";
import { orderCurrency } from "./screenshotPrice";
import { sameBaseline } from "./receiptLayout";
import { recommendTags } from "./tagRecommender";
import type { BuiltInTag } from "../domain/tagTaxonomy";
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
  ["拼多多", /拼多多|多多支付|拼单时间|来拼小圈/],
  ["京东", /京东|秒送|\bJD\b/i],
  ["天猫", /天猫/],
  ["淘宝", /淘宝/],
];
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
const feed = /来拼小圈|品牌特卖|清仓.*折起|猜你喜欢|为你推荐/;
const store = /店铺|旗舰店|专卖店|自营|京东自|超市|店$/;
const date = /((?:19|20)\d{2})[-./年](\d{1,2})[-./月](\d{1,2})日?/;
const paid = /实付(?:款|金额)?|成交价|到手价?|合计|总计|应付/;
const discount =
  /(?:支付)?优惠|共减|原价|已减|挂牌|退款|立减|运费|商品总价|折扣|减免/;
const amount = /(?:¥\s*(\d[\d,.]*)|(\d[\d,.]*)\s*元)/;
const controls =
  /商品信息|感谢使用|订单|配送|发货|预售|时间|支付|付款|收货|交易|物流|售后|评价|包邮|复制|小票|成功|^详情$|^(京东|秒送|淘宝|天猫|拼多多|闲鱼|JD)$/i;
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

function facts(lines: OcrLine[], channel: string | null, rows: OcrLine[]) {
  const dates =
    channel === "淘宝" || channel === "天猫"
      ? ["创建时间", "付款时间", "下单时间", "支付时间"]
      : ["下单时间", "拼单时间", "付款时间", "支付时间", "创建时间"];
  const payments: Payment[] = [];
  let selected: ReturnType<typeof priceParts> | undefined;
  let unresolvedRank = 0;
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
  }
  // Keep rejected lines as opaque barriers. Geometry and identity survive
  // filtering without making private text available to price extraction.
  const allowed = new Set(lines);
  const cells = rows.flatMap((row) =>
    (allowed.has(row) && !date.test(row.text)
      ? priceFields(row.text)
      : [""]
    ).map((text) => ({ text: text.trim(), sources: [row] })),
  );
  const role = new RegExp("^(?:" + paid.source + "|" + discount.source + ")");
  for (const { text: field, sources } of assemblePrices(cells, role)) {
    if (discount.test(field)) continue;
    const key = field.match(paid)?.[0];
    const value = key ? field.slice(key.length) : field;
    const rank = !key
      ? 1
      : /合计|总计|应付/.test(key)
        ? 2
        : /到手/.test(key)
          ? 3
          : key === "成交价" && channel === "闲鱼"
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
    purchaseDate,
    purchasePriceCents,
    priceCurrency:
      selected && unresolvedRank < priceRank
        ? orderCurrency(selected, channel)
        : undefined,
    payments,
  };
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

const merchantHeading = /^(京东自营|京东超市)$|(?:官方旗舰店|官方专卖店)$/;
const platformLabel = /^(闲鱼|京东|淘宝|天猫|拼多多)$/;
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

// These markers may supply a fact but cannot authorize adjacent text.
const markers: [string, RegExp][] = [
  [
    "拼多多",
    /^(?:多多支付|\p{L}+拼单|来拼小圈|拼单时间(?:[:\s\d./年月日-]*))$/u,
  ],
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
      !letters.test(title.text) ||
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
        sameBaseline(title, { box, text }),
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
  const { anchors, poster, marketTitle } = merchandise(content, mask, input);
  const rows = content.filter((r) => !poster.has(r));
  const blocked = new Set(mask);
  const cards = confirmedCards(rows, blocked, anchors);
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
  if (!slot) {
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
  } = facts(factLines, channel, rows);
  const merchantIndex = lines.findIndex(({ text }) => store.test(text));
  const merchant = lines[merchantIndex];
  const totalIndex = lines.findIndex((r) => paid.test(r.text));
  const candidates = lines.filter(({ text, box }, i) => {
    if (platformFact(text)) return false;
    if (box.y > 0.85 || (totalIndex >= 0 && i > totalIndex)) return false;
    if (i <= merchantIndex) return false;
    return (
      !controls.test(text) &&
      !discount.test(text) &&
      !paid.test(text) &&
      !date.test(text) &&
      !skuPrefix.test(text) &&
      letters.test(text)
    );
  });
  const title =
    slot?.title ??
    candidates.find((row) => page.anchors.has(row)) ??
    candidates.find((row) => row.box.x >= 0.22) ??
    candidates[0];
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
    (skuPrefix.test(next.text) ||
      (candidates.includes(next) &&
        Math.abs(next.box.x - title.box.x) < 0.06 &&
        /[\d\s]|色|码/.test(next.text)))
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
  const specification =
    /^(?:\d{1,5}(?:W(?:快充)?|mAh|GB|TB|Hz|英寸)|[A-Z]{1,6}[- ]?\d{1,4}(?:Pro|Max|Plus)?)$/i;
  if (titleTruncated && thumbnailCropBox) {
    const { x, y, width, height } = thumbnailCropBox;
    for (const { box, text } of lines) {
      if (
        box.x >= x &&
        box.x + box.width <= x + width &&
        box.y >= y &&
        box.y + box.height <= y + height &&
        specification.test(text)
      )
        modelHints.push(text);
    }
  }
  // A truncated title may have a specification printed above its baseline
  // in the thumbnail. Use it only for classification on an unmasked card.
  const caption =
    titleTruncated && thumbnailCropBox && !mask.size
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
