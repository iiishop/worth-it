import { day } from "../domain/model";
import { toFen } from "./shareText";
import { isPrivateOrderText } from "./orderScreenshotPrivacy";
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
  ["淘宝", /淘宝|支付宝交易号/],
];
const categories: [OrderCategoryId, RegExp][] = [
  ["peripheral", /键盘|鼠标|显示器|手柄|扩展坞|鼠垫/],
  ["clothes", /短袖|衣|裤|鞋|袜|裙|外套|T恤|夹克|旅行箱|背包|帆布包|手提包/],
  ["home", /床|桌|椅|灯|沙发|家居|收纳|加湿器|枕/],
  ["daily", /洗面|洗发|护肤|面霜|口红|面膜|美妆|洁面|牙刷|纸巾/],
  ["hobby", /手办|模型|盲盒|玩具|积木|潮玩|收藏|乐高/],
  ["digital", /手机|电脑|平板|相机|耳机|充电|快充|电源|CUKTEC|iPhone/i],
];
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
      if (cents !== undefined && rank > priceRank) {
        purchasePriceCents = cents;
        priceRank = rank;
      }
    }
  }
  return { purchaseDate, purchasePriceCents };
}

function inferBox(
  input: OcrResult,
  title: OcrLine,
  nearby: OcrLine[],
  blocked: Set<OcrLine>,
) {
  const { x, y, width: w, height: h } = title.box;
  const width = Math.min(0.31, x - 0.06);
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
  const anchor = nearby.some(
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

// A merchant heading needs a separate title and price/specification.
// Do not decide that an identifier fragment is a title from its brand alone.
function cardStart(rows: OcrLine[], i: number, blocked: Set<OcrLine>) {
  const { text } = rows[i];
  if (/^(商品信息|订单详情|订单信息)$/.test(text)) return true;
  const next = rows[i + 1];
  if (!next || blocked.has(next)) return false;
  if (/^(京东自营|京东超市)$|(?:官方旗舰店|官方专卖店)$/.test(text)) {
    const support = rows[i + 2];
    return (
      !store.test(next.text) &&
      !paid.test(next.text) &&
      !!support &&
      !blocked.has(support) &&
      itemSupport(support.text)
    );
  }
  if (/^(闲鱼|京东|淘宝|天猫|拼多多)$/.test(text))
    return (
      categories.some(([, pattern]) => pattern.test(next.text)) &&
      !store.test(next.text)
    );
  return (
    !store.test(text) &&
    /\p{Script=Han}/u.test(text) &&
    categories.some(([, pattern]) => pattern.test(text)) &&
    itemSupport(next.text)
  );
}

function orderLines(input: OcrResult) {
  const ordered = input.lines
    .map(({ text, box }) => ({
      text: text
        .split("…")
        .map((part) => part.normalize("NFKC"))
        .join("…")
        .trim()
        .replace(trimEnd, ""),
      box,
    }))
    .sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
  // Classify the original text before looking for products. Every private
  // row starts a protected span, even if an identifier already has a value.
  const blocked = new Set<OcrLine>();
  for (const [i, line] of ordered.entries()) {
    const phone = ordered
      .slice(i, i + 3)
      .map((row) => row.text)
      .join("")
      .replace(/[ -]/g, "");
    const phoneStart = /^1[\d*×]{10}/.test(phone);
    if (phoneStart || isPrivateOrderText(line.text)) blocked.add(line);
    const before = ordered[i - 1];
    if (
      phoneStart &&
      before &&
      /^[\p{Script=Han}·]{2,4}$|^[a-zA-Z ]{2,32}$/u.test(before.text) &&
      !store.test(before.text)
    )
      blocked.add(before);
  }

  const lines: OcrLine[] = [];
  const factLines: OcrLine[] = [];
  let channel: string | null = null;
  let protectedSpan = false;
  for (const [i, line] of ordered.entries()) {
    const { text } = line;
    if (feed.test(text)) {
      if (/来拼小圈/.test(text)) channel ??= "拼多多";
      blocked.add(line);
      break;
    }
    if (blocked.has(line)) {
      // Only a known label may convey a platform, never its private value.
      if (/^支付宝交易号/.test(text)) channel ??= "淘宝";
      if (/^卖家昵称/.test(text)) channel ??= "闲鱼";
      protectedSpan = true;
      continue;
    }
    if (protectedSpan) {
      if (cardStart(ordered, i, blocked)) protectedSpan = false;
      else {
        // A total is useful even if no title can be trusted. It does not
        // terminate the span or make later fragments eligible as card data.
        if (
          paid.test(text) ||
          date.test(text) ||
          amount.test(text) ||
          (wrappedLabel.test(ordered[i - 1].text) &&
            /^\d+(?:\.\d{1,2})?$/.test(text))
        )
          factLines.push(line);
        blocked.add(line);
        continue;
      }
    }
    channel ??= channels.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
    if (text) {
      lines.push(line);
      factLines.push(line);
    }
  }
  return { lines, factLines, channel, blocked };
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
  const { lines, factLines, channel, blocked } = orderLines(input);
  const { imageLabels, visual } = summarizeLabels(input);
  const { purchaseDate, purchasePriceCents } = facts(factLines, channel);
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
  const title = candidates.find((row) => row.box.x >= 0.22) ?? candidates[0];
  const photo =
    !channel &&
    purchasePriceCents === null &&
    !purchaseDate &&
    !lines.some(({ text }) => /订单|下单|实付|小票/.test(text)) &&
    lines.length <= 3;
  const name = photo
    ? (visual?.[1] ?? null)
    : title?.text.replace(amount, "").trim() || null;
  const nearby = lines.slice(
    lines.indexOf(title) + 1,
    lines.indexOf(title) + 4,
  );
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
  const thumbnailCropBox =
    title && channel ? inferBox(input, title, nearby, blocked) : null;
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
  const matched = categories.find(([, re]) =>
    re.test([name, skuSpec, ...modelHints].join(" ")),
  );
  const suggestedCategoryId =
    matched?.[0] ?? visual?.[2] ?? (name ? "other" : null);
  const warnings: string[] = [];
  if (!name || purchasePriceCents === null || !purchaseDate || !channel)
    warnings.push("partial");
  if (titleTruncated) warnings.push("title_truncated");
  return {
    recognitionMode: photo ? "product_photo" : "order_screenshot",
    imageLabels,
    name,
    titleTruncated,
    purchasePriceCents,
    purchaseDate,
    channel,
    storeName: photo ? null : (merchant?.text ?? null),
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
