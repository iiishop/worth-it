import { separateReceipts, reconcileColumn } from "./ocr/settlements";
import { amount, priceParts } from "./priceLayout";
import { isCurrencyMarker, orderCurrency } from "./screenshotPrice";
import { baselines, linked, sameBaseline } from "./receiptLayout";
import { recommendTags } from "./tagRecommender";
import type { BuiltInTag } from "../domain/tagTaxonomy";
import { parsePayment } from "./payment";
import {
  orderMarker,
  reviewOrder,
  type Payment,
  readingOrder,
} from "./orderScope";
import {
  productSlots,
  productCandidates,
  screenContent,
  unitAmount,
  counter,
} from "./productSlot";
import { day } from "../domain/model";
import { toFen } from "./shareText";
import {
  privateRows,
  isPrivateOrderText,
  identityKey,
} from "./orderScreenshotPrivacy";
import type {
  OcrLine,
  OcrResult,
  OrderScreenshotParseResult,
  OrderCategoryId,
} from "./orderScreenshotTypes";

import { annotate } from "./ocr/evidence";
import {
  original,
  benefit,
  shipping,
  actual,
  current,
  offer,
  total,
  due,
  nonTransaction,
  merchantLabel as store,
  productLabel,
  declaration,
  bareDeclaration,
  documentUnit,
  obligation,
  monetaryRows,
  completed,
  prominentQuote,
} from "./ocr/fields";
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
const feed =
  /^(?:.*推荐|猜你喜欢|(?:相关|关联|相似)商品|.*特卖|清仓.*折起|来\p{L}+圈)$/u;
const date = /((?:19|20)\d{2})[-./年](\d{1,2})[-./月](\d{1,2})日?/;
const paid = new RegExp(
  [actual, current, offer, total, due].map((r) => r.source).join("|"),
  "u",
);
const discount = new RegExp(
  [original, benefit, shipping, /挂牌|退款/].map((r) => r.source).join("|"),
  "u",
);
const controls =
  /商品(?:详情|信息)|单价|^数量|感谢使用|订单|配送|发货|预售|时间|支付|付款|收货|交易|物流|售后|评价|包邮|复制|小票|成功|^详情$|状态|待付|未付|取消|关闭|币种|货币单位|拼单|渠道|平台|帮助|指南|说明/i;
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
function facts(lines: OcrLine[], channel: string | null, rows: OcrLine[]) {
  const dates = [
    "付款时间",
    "支付时间",
    "付款日期",
    "支付日期",
    "下单时间",
    "拼单时间",
    "创建时间",
    "购买日期",
  ];
  let occurredTime: string | undefined;
  const payments: Payment[] = [];
  let selected: ReturnType<typeof priceParts> | undefined;
  let unresolvedRank = 0;
  let unbound: OcrLine | undefined;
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
        const time = (
          text.slice(dm.index! + dm[0].length).trim() || lines[i + 1]?.text
        )?.match(/^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/);
        occurredTime =
          time && index >= 0
            ? time[1].padStart(2, "0") + ":" + time[2]
            : undefined;
      }
      continue;
    }
  }
  // Keep rejected lines as opaque barriers. Geometry and identity survive
  // filtering without making private text available to price extraction.
  const allowed = new Set(lines);
  const cells = monetaryRows(rows, (r) => allowed.has(r) && !date.test(r.text));
  const principal = prominentQuote(lines, cells);
  for (const cell of cells) {
    const { text: field, sources } = cell;
    if (discount.test(field)) continue;
    const key = field.match(paid)?.[0];
    const value = key ? field.slice(key.length) : field;
    const rank = !key
      ? cell === principal
        ? 2
        : 1
      : total.test(key) || due.test(key)
        ? 2
        : offer.test(key)
          ? 3
          : current.test(key)
            ? 4
            : 5;
    // An interrupted label cannot certify a detached fallback amount.
    // Keep the raw observation for review without assigning a currency.
    if (key && !completed.test(field) && !/\d/.test(value)) {
      unresolvedRank = Math.max(unresolvedRank, rank);
      unbound = sources[0];
    }
    if (!key && unbound && sameBaseline(unbound, sources[0])) continue;
    const m = value.match(amount);
    const parts = priceParts(value);
    const raw = parts.digits ?? m?.[1] ?? m?.[2];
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
      (!key && !m && !parts.markers.length && !/^\d+\.\d\d$/.test(field)) ||
      /^[:\s]*[-−]/.test(value) ||
      /[-−]\s*$/.test(value.slice(0, m?.index))
    )
      continue;
    if (cents === undefined) continue;
    payments.push({
      box: sources.find((l) => /\d/.test(l.text))!.box,
      rank,
      multiple:
        [...field.matchAll(new RegExp(amount.source, "giu"))].filter(
          (m) => !/[-−]\s*$/.test(field.slice(0, m.index)),
        ).length > 1,
    });
    if (rank > priceRank) {
      purchasePriceCents = cents;
      selected = parts;
      priceRank = rank;
    }
  }
  return {
    purchaseDate,
    occurredTime,
    purchasePriceCents,
    priceCurrency:
      selected && unresolvedRank < priceRank
        ? orderCurrency(selected)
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
  const em = (h * input.imageHeight) / input.imageWidth;
  const margin = em / 2;
  const width = x - 2 * margin;
  const height = (width * input.imageWidth) / input.imageHeight;
  if (!(
    width >= 4 * em &&
    w > 0 &&
    w + x <= 1 &&
    y >= 0 &&
    y + height <= 1 &&
    height > h &&
    h > 0
  ))
    return null;
  for (const { box } of blocked) {
    if (
      box.x < margin + width &&
      box.x + box.width > margin &&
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
        box.x >= x - em &&
        !discount.test(text) &&
        (amount.test(text) ||
          paid.test(text) ||
          skuPrefix.test(text) ||
          /套装|颜色|色|尺码|容量/.test(text)),
    );
  return anchor ? { x: margin, y, width, height } : null;
}

function itemSupport(text: string) {
  return (
    paid.test(text) ||
    amount.test(text) ||
    skuPrefix.test(text) ||
    /颜色|色|尺码|容量/.test(text)
  );
}

const letters = /\p{L}{2}/u;
function titleText(text: string) {
  return (
    letters.test(text) &&
    !controls.test(text) &&
    !store.test(text) &&
    !declaration.test(text) &&
    !obligation.test(text) &&
    !paid.test(text) &&
    !discount.test(text) &&
    !date.test(text) &&
    !skuPrefix.test(text) &&
    !unitAmount.test(text) &&
    !isCurrencyMarker(text)
  );
}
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
    if (!protectedBy || /[×*]\s*\d/.test(title.text) || !titleText(title.text))
      continue;
    const before = rows[i - 1],
      next = rows[i + 1];
    if (!next) continue;
    const support = !blocked.has(next) && itemSupport(next.text);
    const heading =
      !blocked.has(before) &&
      (store.test(before.text) ||
        (titleText(before.text) &&
          support &&
          !orderMarker(before.text) &&
          !anchors.has(before)));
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
          /时间|支付|付款/.test(before.text) &&
          !/^订单(?:编)?号/.test(next.text)))
    )
      continue;
    if (!support && !/^订单(?:编)?号/.test(next.text)) continue;
    // A free-standing line next to an identity block may be a person's
    // name. Require a labelled business, specification or independently
    // delimited item before accepting a heading from that region.
    if (
      heading &&
      (store.test(before.text) ||
        (!productLabel.test(title.text) &&
          !/^(?:收货|收件|联系|地址)/.test(protectedBy.text) &&
          !identityKey(protectedBy.text) &&
          (skuPrefix.test(next.text) ||
            /^(?:颜色|规格)/.test(next.text) ||
            /[0-9a-z]/i.test(title.text))))
    )
      confirmed.add(before);
    confirmed.add(title);
    if (support) confirmed.add(next);
  }
  return confirmed;
}

const timeLabel = /^(?:下单|拼单|付款|支付|创建|购买)(?:时间|日期)/;
function pageRows(input: OcrResult) {
  const ordered = readingOrder(
    input.lines
      .filter(screenContent)
      .map(({ text, box }, i) => ({
        text: text
          .split("…")
          .map((t) => t.normalize("NFKC"))
          .join("…")
          .trim()
          .replace(trimEnd, ""),
        box: box?.height
          ? box
          : { x: 0, y: i / input.lines.length, width: 0, height: 0 },
      }))
      .sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x),
  );
  const cutoff = ordered.findIndex((row) => feed.test(row.text));
  const content = cutoff < 0 ? ordered : ordered.slice(0, cutoff);
  const mask = privateRows(content);
  for (const [i, row] of content.entries()) {
    if (
      identityKey(row.text) &&
      content[i + 1] &&
      !store.test(content[i + 1].text) &&
      !orderMarker(content[i + 1].text) &&
      !timeLabel.test(content[i + 1].text) &&
      !/[×xX*]\s*\d/.test(content[i + 1].text)
    )
      mask.add(content[i + 1]);
  }
  for (const band of baselines(content)) {
    if (band.some((r) => mask.has(r))) for (const cell of band) mask.add(cell);
  }
  const clear = content.filter((r) => !mask.has(r));
  const slots = productSlots(clear, (r) => titleText(r.text));
  const anchors = new Set(slots.keys());
  const poster = new Set<OcrLine>();
  for (const [title, { price, count }] of slots) {
    const { x, y, height } = title.box;
    const bottom = count ? count.box.y + count.box.height : y + height;
    for (const row of clear) {
      const b = row.box;
      if (
        b.x + b.width <= x &&
        b.y + b.height / 2 >= Math.min(y, price.box.y) - height &&
        b.y < bottom &&
        !orderMarker(row.text) &&
        !store.test(row.text)
      )
        poster.add(row);
    }
  }
  const rows = content.filter((r) => !poster.has(r));
  const blocked = new Set(mask);
  const cards = confirmedCards(rows, blocked, anchors);
  for (const [title, { count }] of slots) {
    if (!count) continue;
    const index = rows.indexOf(title);
    const heading = rows[index - 1];
    if (
      heading &&
      !mask.has(heading) &&
      heading.box.x < title.box.x &&
      heading.box.y + heading.box.height * 4 >= title.box.y &&
      /^[a-zA-Z]+\s+\p{L}+$/u.test(heading.text)
    )
      cards.add(heading);
    for (const row of rows.slice(index + 1, rows.indexOf(count))) {
      if (
        !mask.has(row) &&
        Math.abs(row.box.x - title.box.x) < title.box.height &&
        titleText(row.text)
      )
        cards.add(row);
    }
  }
  if (cutoff >= 0) blocked.add(ordered[cutoff]);
  return { rows, blocked, mask, cards, anchors };
}
function orderLines({ rows, blocked, cards }: ReturnType<typeof pageRows>) {
  const lines: OcrLine[] = [],
    factLines: OcrLine[] = [];
  let restricted = false;
  let channel: string | null = null;
  for (const [i, line] of rows.entries()) {
    const { text } = line;
    if (blocked.has(line)) {
      restricted = true;
      continue;
    }
    if (!restricted || cards.has(line)) {
      const source = text.match(
        /^(?:(?:购买)?(?:渠道|平台)[:\s]+|感谢使用)([\p{L}\d]+)$/u,
      )?.[1];
      if (source) channel ??= source;
      if (text) lines.push(line);
      factLines.push(line);
      continue;
    }
    const previous = rows[i - 1].text;
    const part = priceParts(text);
    if (
      paid.test(text) ||
      discount.test(text) ||
      amount.test(text) ||
      timeLabel.test(text) ||
      (timeLabel.test(previous) && date.test(text)) ||
      part.markerOnly ||
      ((wrappedLabel.test(previous) || priceParts(previous).markerOnly) &&
        part.digits)
    )
      factLines.push(line);
    blocked.add(line);
  }
  // A standalone heading needs a distinct item row. Never copy one from a
  // protected continuation or from the value of a payment-method label.
  const first = lines.find(
    (r, i) =>
      !/^(?:付款|支付)方式/.test(r.text) &&
      !/^(?:付款|支付)方式$/.test(lines[i - 1]?.text ?? ""),
  );
  if (
    !channel &&
    first &&
    rows.slice(0, rows.indexOf(first)).every((r) => !blocked.has(r)) &&
    /^\p{L}+$/u.test(first.text) &&
    titleText(first.text)
  ) {
    const next = lines[lines.indexOf(first) + 1];
    if (
      next &&
      (titleText(next.text) || /订单详情|商品信息|评价/.test(next.text)) &&
      !/^\p{L}*色/u.test(next.text) &&
      !counter.test(next.text)
    )
      channel = first.text;
  }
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
  return separateReceipts(input, parseSingle) ?? parseSingle(input);
}
function parseSingle(input: OcrResult): OrderScreenshotParseResult {
  const page = pageRows(input);
  const { rows, mask, blocked } = page;
  if (nonTransaction(rows))
    return {
      nonTransaction: true,
      recognitionMode: "order_screenshot",
      reviewReason: null,
      imageLabels: [],
      name: null,
      titleTruncated: false,
      purchasePriceCents: null,
      purchaseDate: null,
      channel: null,
      storeName: null,
      suggestedCategoryId: null,
      skuSpec: null,
      thumbnailCropBox: null,
      confidence: 0,
      warnings: ["partial"],
      sourceEngine: "ocr",
      modelHints: [],
    };
  reconcileColumn(rows, mask);
  const { result: payment, rejected } = parsePayment(rows, mask);
  if (payment) return annotate(payment, rows, mask, rejected);
  const { lines, factLines, channel } = orderLines(page);
  const { imageLabels, visual } = summarizeLabels(input);
  const {
    purchaseDate,
    occurredTime,
    purchasePriceCents: price,
    priceCurrency,
    payments,
  } = facts(factLines, channel, rows);
  const merchantKey = lines.find((r) => store.test(r.text));
  const value = merchantKey && lines[lines.indexOf(merchantKey) + 1];
  const detached =
    merchantKey &&
    !merchantKey.text.replace(store, "") &&
    value &&
    rows[rows.indexOf(merchantKey) + 1] === value &&
    linked(merchantKey, value) &&
    !orderMarker(value.text) &&
    !productLabel.test(value.text);
  const merchant = detached ? value : merchantKey;
  const merchantIndex = merchant ? lines.indexOf(merchant) : -1;
  const totalIndex = lines.findIndex(
    (r) =>
      paid.test(r.text) && !completed.test(r.text) && !obligation.test(r.text),
  );
  const candidates = lines.filter(
    ({ text }, i) =>
      text !== channel &&
      !(i === 0 && rows[0] === lines[i] && blocked.has(rows[1])) &&
      !(
        i === 0 &&
        totalIndex === 1 &&
        lines.slice(2).some((r) => titleText(r.text))
      ) &&
      (totalIndex < 0 || i < totalIndex) &&
      (i > merchantIndex || productLabel.test(text)) &&
      titleText(text) &&
      !/^(?:商品|物品|产品)(?:名称|标题|名)?:?$/.test(text) &&
      !bareDeclaration(lines[i - 1]?.text ?? ""),
  );
  const first = candidates[0],
    second = candidates[1];
  // A separate heading above a supported item block. Two item slots or
  // two adjacent fragments of the same labelled name are never a header.
  const headingRow =
    !merchant &&
    first &&
    second &&
    !page.anchors.has(first) &&
    !productLabel.test(first.text) &&
    !skuPrefix.test(second.text) &&
    lines
      .slice(lines.indexOf(first) + 1, lines.indexOf(second))
      .every((r) => r.box.x < second.box.x && !orderMarker(r.text)) &&
    (page.anchors.has(second) ||
      page.cards.has(first) ||
      lines
        .slice(0, lines.indexOf(first))
        .some((r) => /订单详情|订单信息|发货|配送/.test(r.text))) &&
    second.box.y > first.box.y &&
    !/(?:色(?:\s|$)|^规格)/.test(second.text)
      ? candidates.shift()
      : undefined;
  const title =
    candidates.find((row) => page.anchors.has(row)) ??
    candidates.find((r) =>
      lines.some(
        (l) =>
          itemSupport(l.text) &&
          Math.abs(l.box.x - r.box.x) < r.box.height &&
          l.box.y > r.box.y,
      ),
    ) ??
    candidates[0];
  const heading =
    title && page.anchors.has(title) && lines[lines.indexOf(title) - 1];
  const headingName =
    heading && page.cards.has(heading)
      ? heading.text.match(/^([A-Za-z]+)\s+\p{L}+$/u)?.[1]
      : undefined;
  const reviewReason = reviewOrder(rows, mask, candidates, payments);
  const purchasePriceCents = reviewReason ? null : price;
  const photo =
    !reviewReason &&
    !channel &&
    purchasePriceCents === null &&
    !purchaseDate &&
    !lines.some(({ text }) => /订单|下单|实付|小票/.test(text)) &&
    lines.length <= 3;
  let name = photo
    ? (visual?.[1] ?? null)
    : title?.text
        .replace(/^(?:商品|物品)(?:名称)?[:\s]+/, "")
        .replace(/^(?:\[[^\]]+\]\s*)+/, "")
        .replace(amount, "")
        .trim() || null;
  const nearby = lines.slice(
    lines.indexOf(title) + 1,
    lines.indexOf(title) + 4,
  );
  const next =
    title &&
    nearby.find(
      ({ box, text }) =>
        !unitAmount.test(text) && box.x >= title.box.x - title.box.height,
    );
  const wrap =
    title &&
    next &&
    (page.anchors.has(title) || /^(?:商品|物品)名称[:\s]/.test(title.text)) &&
    !/^(?:商品|物品)名称[:\s]/.test(next.text) &&
    candidates.includes(next) &&
    !page.anchors.has(next) &&
    Math.abs(next.box.x - title.box.x) < title.box.height &&
    next.box.y - title.box.y <= 2 * title.box.height;

  const skuSpec =
    !photo &&
    !wrap &&
    title &&
    next &&
    next.box.y - title.box.y <= 3 * title.box.height &&
    (skuPrefix.test(next.text) ||
      (candidates.includes(next) &&
        Math.abs(next.box.x - title.box.x) < title.box.height &&
        /[\d\s]|色|码/.test(next.text)))
      ? next.text
          .replace(skuPrefix, "")
          .replace(/[【】\][\s]+$/g, "")
          .replace(/^【/, "")
          .trim() || null
      : null;
  if (
    name &&
    title &&
    next &&
    candidates.includes(next) &&
    !page.anchors.has(next) &&
    !skuSpec &&
    Math.abs(next.box.x - title.box.x) < title.box.height &&
    (wrap || next.box.y - title.box.y <= 1.5 * title.box.height) &&
    !isPrivateOrderText(name + next.text)
  )
    name += " " + next.text;
  const titleTruncated = !!name && /(?:…|\.{2,})$/.test(name);
  const cue =
    title &&
    (channel ||
      page.anchors.has(title) ||
      (purchaseDate &&
        price !== null &&
        factLines.some((row) => paid.test(row.text))))
      ? inferBox(input, title, nearby, blocked, page.anchors.has(title))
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
            title.box.y - row.box.y <= 2 * title.box.height &&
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
  const result = annotate(
    {
      reviewReason,
      occurredTime,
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
      storeName: photo
        ? null
        : merchant?.text.replace(store, "") ||
          headingRow?.text ||
          headingName ||
          null,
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
    },
    rows,
    new Set(rows.filter((r) => !factLines.includes(r))),
    rejected,
  );
  if (reviewReason === "products" || reviewReason === "quantity")
    result.candidates = productCandidates(
      candidates,
      lines,
      result.orderTotalCents,
      result.priceCurrency,
      documentUnit(rows, blocked),
    );
  return result;
}
export { parseHoldingScreenshot } from "./holdingScreenshotParser";
