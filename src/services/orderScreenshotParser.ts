import { separateReceipts, reconcileColumn } from "./ocr/settlements";
import { amount, priceParts } from "./priceLayout";
import { isCurrencyMarker } from "./screenshotPrice";
import { baselines, sameBaseline } from "./receiptLayout";
import { matchPayment, type PaymentContext } from "./paymentMatch";
import { recommendTags } from "./tagRecommender";
import type { BuiltInTag } from "../domain/tagTaxonomy";
import { readDocument, projectReceipt, safeLabel } from "./payment";
import { orderMarker, reviewOrder, readingOrder } from "./orderScope";
import {
  detachedControls,
  flowingTitle,
  supportedBlocks,
  titleRun,
  relatedStart,
  productSlots,
  productCandidates,
  cardPayments,
  quoteOptions,
  matchingQuote,
  screenContent,
  unitAmount,
  counter,
} from "./productSlot";
import { date, receiptBody } from "./ocr/document";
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
  financialLabel,
  keyPattern,
  refund,
  net,
  reversal,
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
  obligation,
  timestamp as timeLabel,
  completed,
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
  /^(?:.*推荐|猜你喜欢|(?:更多)?(?:相关|关联|相似|同类)(?:商品|款|宝贝|产品)|.*特卖|清仓.*折起|来\p{L}+圈)$/u;

const paid = new RegExp(
  [actual, current, offer, total, due].map((r) => r.source).join("|"),
  "iu",
);
const discount = new RegExp(
  [original, benefit, shipping, refund, net, /挂牌/]
    .map((r) => r.source)
    .join("|"),
  "iu",
);
const controls =
  /^(?:order|receipt|date)\b|已收货|商品(?:详情|信息)|单价|^数量|感谢使用|订单|配送|发货|预售|时间|支付|付款|收货|交易|物流|售后|评价|包邮|复制|^(?:电子)?小票(?:详情|明细)?$|成功|^详情$|状态|待付|未付|取消|关闭|币种|货币单位|拼单|渠道|平台|提示|帮助|指南|说明/i;
const skuPrefix =
  /^(?:数量\s*)?[×xX*]\s*\d+[,，\s]*|^(?:规格|颜色分类|已选|型号)[:\s]*|^(?:材质|尺码|颜色)[:\s]+/;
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
    !completed.test(text) &&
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
  const confirmed = new Set([
    ...anchors,
    ...supportedBlocks(rows, blocked, titleText, skuPrefix),
  ]);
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

function pageRows(input: OcrResult) {
  const ordered = readingOrder(
    input.lines
      .filter(screenContent)
      .map(({ text, box }, i) => ({
        text: financialLabel(text.trim().replace(/\u3000/g, "  "))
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
  const cutoff = relatedStart(ordered, feed);
  const content = cutoff < 0 ? ordered : ordered.slice(0, cutoff);
  const mask = privateRows(content);
  for (const [i, row] of content.entries()) {
    if (
      identityKey(row.text) &&
      content[i + 1] &&
      !store.test(content[i + 1].text) &&
      !orderMarker(content[i + 1].text) &&
      !timeLabel.test(content[i + 1].text) &&
      !keyPattern.test(content[i + 1].text) &&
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
function orderLines({
  rows,
  blocked,
  cards,
  anchors,
}: ReturnType<typeof pageRows>) {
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
    if (
      !restricted ||
      cards.has(line) ||
      store.test(text) ||
      productLabel.test(text) ||
      declaration.test(text)
    ) {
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
      reversal.test(text) ||
      discount.test(text) ||
      amount.test(text) ||
      timeLabel.test(text) ||
      (timeLabel.test(previous) && date.test(text)) ||
      (date.test(previous) && /^\d\d?:\d\d/.test(text)) ||
      part.markerOnly ||
      /^[+−-]$/.test(text) ||
      ((wrappedLabel.test(previous) ||
        keyPattern.test(previous) ||
        reversal.test(previous) ||
        discount.test(previous) ||
        priceParts(previous).markerOnly ||
        /^[+−-]$/.test(previous)) &&
        part.digits)
    )
      factLines.push(line);
    blocked.add(line);
  }
  let masthead: OcrLine | undefined;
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
    safeLabel(first.text) &&
    !/\d|\s/.test(first.text) &&
    titleText(first.text)
  ) {
    const next = lines[lines.indexOf(first) + 1];
    if (
      next &&
      !flowingTitle(first, next) &&
      (/订单详情|商品信息|评价/.test(next.text) ||
        (titleText(next.text) &&
          !productLabel.test(next.text) &&
          (anchors.has(next) ||
            next.box.x > first.box.x + first.box.height ||
            lines.indexOf(first) > 0 ||
            blocked.size > 0 ||
            (first.box.x > 1 - first.box.x - first.box.width &&
              lines
                .slice(2)
                .some((r) =>
                  /^(?:(?:支付|付款|交易)(?!时间|日期)|账单|颜色|数量|规格)|色(?:\s|$)|[×*]\s*\d/.test(
                    r.text,
                  ),
                ))))) &&
      !/^\p{L}*色/u.test(next.text) &&
      !counter.test(next.text)
    )
      masthead = first;
  }
  return {
    lines,
    factLines,
    channel: channel ?? masthead?.text ?? null,
    masthead,
  };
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
  options?: Partial<PaymentContext> & { targetName?: string },
): OrderScreenshotParseResult {
  input = { ...input, lines: receiptBody(input.lines) };
  const result =
    separateReceipts(input, parseSingle) ??
    parseSingle(input, options?.targetName);
  const { currency, accounts, pots, balances } = options ?? {};
  if (currency && accounts && pots && balances)
    result.paymentCandidates = matchPayment(input.lines, {
      currency,
      accounts,
      pots,
      balances,
    });
  return result;
}
function parseSingle(
  input: OcrResult,
  targetName?: string,
): OrderScreenshotParseResult {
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
  const { lines, factLines, channel, masthead } = orderLines(page);
  const context = readDocument(rows, mask, factLines);
  const { document, merchantName, merchantSources } = context;
  const { imageLabels, visual } = summarizeLabels(input);
  const {
    purchaseDate,
    occurredTime,
    purchasePriceCents: price,
    priceCurrency,
    payments,
  } = document;
  const merchant = merchantSources?.at(-1);
  // Exclude the footprints of bound fields, independently of whether
  // the summary and seller are above, between or below product blocks.
  const occupied = document.consumed;
  for (const r of rows)
    if (controls.test(r.text) || blocked.has(r)) occupied.add(r);
  const candidates = detachedControls(lines, document, titleText)
    ? []
    : lines.filter(
        ({ text }, i) =>
          lines[i] !== masthead &&
          !(i === 0 && rows[0] === lines[i] && blocked.has(rows[1])) &&
          !occupied.has(lines[i]) &&
          (titleText(text) ||
            (!merchant &&
              !lines.slice(0, i).some((r) => titleText(r.text)) &&
              /^[\p{L}\d]+$/u.test(text) &&
              /\d/.test(text) &&
              safeLabel(text) &&
              lines[i + 1] &&
              titleText(lines[i + 1].text) &&
              lines[i + 1].box.y > lines[i].box.y &&
              lines[i + 1].box.x <= lines[i].box.x + lines[i].box.height)) &&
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
    !amount.test(first.text) &&
    !productLabel.test(first.text) &&
    !skuPrefix.test(second.text) &&
    lines
      .slice(lines.indexOf(first) + 1, lines.indexOf(second))
      .every((r) => r.box.x < second.box.x && !orderMarker(r.text)) &&
    (safeLabel(first.text) || page.cards.has(first)) &&
    (productLabel.test(second.text) ||
      page.anchors.has(second) ||
      (!mask.size &&
        first === rows[0] &&
        second === rows[1] &&
        !flowingTitle(first, second) &&
        second.box.y - first.box.y >=
          1.5 * first.box.height - Number.EPSILON) ||
      page.cards.has(first) ||
      lines
        .slice(0, lines.indexOf(first))
        .some(
          (r) =>
            completed.test(r.text) ||
            /订单详情|订单记录|订单信息|发货|收货|配送/.test(r.text),
        )) &&
    first.box.x <= second.box.x + second.box.width &&
    second.box.y > first.box.y &&
    !/(?:色(?:\s|$)|^规格)/.test(second.text)
      ? candidates.shift()
      : undefined;
  const labelled = candidates.find((r) => productLabel.test(r.text));
  const anchored = candidates.find((row) => page.anchors.has(row));
  const supported = candidates.find((r) =>
    lines.some(
      (l) =>
        itemSupport(l.text) &&
        l.box.y > r.box.y &&
        Math.abs(r.box.x - l.box.x) < r.box.height,
    ),
  );
  const ambiguous =
    !channel && candidates.some((r) => r !== first && sameBaseline(r, first));
  const title =
    context.layout.product ??
    labelled ??
    anchored ??
    (ambiguous ? undefined : (supported ?? candidates[0]));
  const heading =
    title && page.anchors.has(title) && lines[lines.indexOf(title) - 1];
  const headingName =
    heading && page.cards.has(heading)
      ? heading.text.match(/^([A-Za-z]+)\s+\p{L}+$/u)?.[1]
      : undefined;
  const quotes = quoteOptions(document, titleText);
  const basket = quotes
    ? { items: quotes, total: undefined, currency: undefined }
    : cardPayments(rows, document, titleText);
  const independent =
    !!labelled ||
    (!!title &&
      !!merchant &&
      lines.some(
        (l) =>
          skuPrefix.test(l.text) &&
          !counter.test(l.text) &&
          Math.abs(l.box.x - title.box.x) < title.box.height &&
          l.box.y > title.box.y &&
          l.box.y - title.box.y <= 4 * title.box.height,
      ));
  const payment = projectReceipt(context, {
    hasProduct: independent,
    hasItemBlock: !!basket || !!anchored,
    hasTitle: !!title,
    hasHeading: !!headingRow || !!masthead,
  });
  if (payment) return annotate(payment, document);
  const reviewReason = basket
    ? "products"
    : reviewOrder(rows, mask, candidates, payments);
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
    : (context.layout.productText ??
      (title?.text
        .replace(productLabel, "")
        .replace(/^(?:\[[^\]]+\]\s*)+/, "")
        .replace(amount, "")
        .trim() ||
        null));
  const nearby = title
    ? lines.slice(lines.indexOf(title) + 1, lines.indexOf(title) + 4)
    : [];
  const next =
    title &&
    nearby.find(
      ({ box, text }) =>
        !unitAmount.test(text) && box.x >= title.box.x - title.box.height,
    );
  const continuation =
    name &&
    !context.layout.variant &&
    title &&
    !input.lines.some((r) => r.box === title.box && /[∨>›»]\s*$/.test(r.text))
      ? titleRun(title, nearby, candidates, page.anchors, skuPrefix)
      : [];
  const last = continuation.at(-1);
  const spec = last ? nearby.find((r) => skuPrefix.test(r.text)) : next;
  const skuSpec =
    context.layout.variant?.text ??
    (!photo &&
    title &&
    spec &&
    spec.box.y - (last ?? title).box.y <= (last ? 4 : 3) * title.box.height &&
    (skuPrefix.test(spec.text) ||
      (candidates.includes(spec) &&
        Math.abs(spec.box.x - title.box.x) < title.box.height &&
        /[\d\s]|色|码/.test(spec.text)))
      ? spec.text
          .replace(skuPrefix, "")
          .replace(/[【】\][\s]+$/g, "")
          .replace(/^【/, "")
          .trim() || null
      : null);
  for (const part of continuation) {
    if (!isPrivateOrderText(name + part.text)) name += " " + part.text;
  }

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
  const confirmedTotal = basket ? basket.total : document.orderTotal;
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
    title && titleTruncated && thumbnailCropBox && !mask.size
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
      ...(reviewReason && confirmedTotal != null
        ? { orderTotalCents: confirmedTotal }
        : {}),
      recognitionMode: photo ? "product_photo" : "order_screenshot",
      imageLabels,
      name: quotes ? null : name,
      titleTruncated,
      priceCurrency: basket ? basket.currency : priceCurrency,
      purchasePriceCents,
      purchaseDate,
      channel,
      storeName:
        photo || quotes
          ? null
          : merchantName || headingRow?.text || headingName || null,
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
    document,
    !!quotes,
  );
  if (reviewReason === "products" || reviewReason === "quantity")
    result.candidates = basket
      ? basket.items
      : productCandidates(
          candidates,
          lines,
          result.orderTotalCents,
          result.priceCurrency,
          document.unit,
        );
  if (quotes)
    Object.assign(result, matchingQuote(document, quotes, targetName));
  return result;
}
export { parseHoldingScreenshot } from "./holdingScreenshotParser";
