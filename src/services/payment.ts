import { outcome, requireProof, statusVeto } from "./ocr/outcome";
import {
  principalClause,
  status,
  unsuccessful,
  settlementContext,
  reviewSources,
} from "./ocr/settlement";
import { businessValue, entities as extractEntities } from "./ocr/entities";
import { annotate } from "./ocr/evidence";
import { analyzeDocument, debit } from "./ocr/document";
import {
  productLabel,
  receiptTitle,
  completed,
  refundSubject,
  refundExtent,
  hypothetical,
  merchantLabel as merchant,
  timestamp,
  reversal,
  keyPattern,
  settlementLabel as totalLabel,
} from "./ocr/fields";
import {
  continuesValue,
  follows,
  bindValue,
  receiptLayout,
  regularColumn,
  type Field,
} from "./receiptLayout";
import { recommendPaymentTags } from "./tagRecommender";
import { type QuickPreset } from "../domain/model";
import { isPrivateOrderText } from "./orderScreenshotPrivacy";
import type {
  OcrLine,
  OrderScreenshotParseResult,
} from "./orderScreenshotTypes";

const delivery = /外卖|餐饮|餐盒费|^(?:主菜|菜品|餐品|餐厅)/;
const methodName = /^(?:\p{L}+支付|支付\p{L}+|\p{L}+钱包)$/u;
const receiptHeader =
  /^receipt\b|^(?:电子小票|付款回单|消费明细|消费凭证|交易凭证|账单详情|(?:支付|付款)凭证|支付成功|付款成功|交易(?:成功|完成|详情))/i;
const orderHeader =
  /^(?:order\b|(?:我的|个人)?(?:订单(?:详情|信息|记录|明细|列表|$)|(?:购物|购货|购买)(?:记录|明细|清单|详情))|商品详情|商品信息|下单时间|拼单时间|已收货|待发货)/i;
// Classification may match a heading prefix, but a prefix alone cannot
// explain the rest of the line when inferring a debit.
const walletHeader = new RegExp(
  "(?:" + receiptHeader.source + "|" + orderHeader.source + ")$",
  "i",
);
const paymentMethod = /^(?:支付|付款)方式[:\s]*/;
const dish = /^(?:主菜品?|菜品(?:名称)?|商品名称)[:\s]*/;
// Projection metadata only. No price, date or status is selected here.
interface Entities {
  hasProduct: boolean;
  hasItemBlock: boolean;
  hasTitle: boolean;
  hasHeading: boolean;
}
function receiptContext(
  texts: string[],
  rejected: boolean,
  entities?: Entities,
) {
  const fields = texts.filter((t) => t && !paymentMethod.test(t));
  const method = texts
    .find((t) => paymentMethod.test(t))
    ?.replace(paymentMethod, "");
  const first = fields[0] ?? "";
  const hasOrder = fields.some(
    (t) => orderHeader.test(t) || productLabel.test(t),
  );
  const countedReceipt =
    !fields.some(
      (t) => productLabel.test(t) || /^(?:订单|商品|order)/i.test(t),
    ) &&
    fields.some((t) => merchant.test(t)) &&
    fields.some((t) => quantity.test(t)) &&
    fields.some((t) => receiptHeader.test(t) || /餐饮|餐厅|外卖/.test(t));
  const takeout =
    countedReceipt ||
    ((!hasOrder || fields.some((t) => /外卖|餐饮|菜品|餐品|餐盒/.test(t))) &&
      fields.some((t) => delivery.test(t)));
  const header = fields.findIndex(
    (t) => receiptHeader.test(t) || orderHeader.test(t),
  );
  const bill = fields.some(
    (t) =>
      /^(?:(?:当前|交易|支付|付款)状态|商户全称|商户名称|收款|交易对方|门店|消费商户|交易商户|(?:支付|付款|消费|交易)金额)/.test(
        t,
      ) || debit.test(t),
  );
  // Decisions about an item require actual title candidates left by
  // field binding. Counting arbitrary OCR strings here would turn
  // timestamps, notices or foreign currency labels into products.
  const consumption =
    fields.some((t) => /^消费商户/.test(t)) && !entities?.hasTitle;
  const order =
    (header >= 0 && orderHeader.test(fields[header]) && !consumption) ||
    fields.some((t) => productLabel.test(t)) ||
    (!bill &&
      entities?.hasTitle &&
      (entities.hasHeading ||
        fields.some((t) =>
          /^(?:店铺|卖家|销售方|商铺|store|seller|shop)/i.test(t),
        )) &&
      !fields.some((t) => /凭证|账单|小票|回单|交易详情|receipt/i.test(t))) ||
    (!bill &&
      header > 0 &&
      fields.slice(0, header).some((t) => totalLabel.test(t)));
  if (
    entities?.hasProduct ||
    (!takeout &&
      (entities?.hasItemBlock ||
        order ||
        (!bill && header < 0 && !rejected && !methodName.test(first))))
  )
    return null;
  // A document heading can identify a channel, a merchant value cannot.
  const heading =
    methodName.test(first) &&
    !receiptHeader.test(first) &&
    !totalLabel.test(first) &&
    !timestamp.test(first) &&
    !status.test(first);
  const intro = fields[1];
  const pageTitle =
    !!intro &&
    (receiptHeader.test(intro) ||
      merchant.test(intro) ||
      delivery.test(intro) ||
      orderHeader.test(intro) ||
      status.test(intro));
  const app =
    texts[0] &&
    ((heading && (!first.startsWith("支付") || pageTitle)) ||
      ((pageTitle || takeout) &&
        fields.slice(1).some((t) => merchant.test(t) || dish.test(t)) &&
        /^\p{L}+$/u.test(first) &&
        !merchant.test(first) &&
        !receiptHeader.test(first) &&
        !orderHeader.test(first) &&
        !status.test(first) &&
        !dish.test(first) &&
        !confirmed(first)))
      ? first
      : null;
  return {
    channel: app ?? (method && methodName.test(method) ? method : null),
    takeout,
  };
}

// Refund fields are independent of the payment status and may follow the
// total. Read masked rows here only for a veto, never for output values.
const refund = new RegExp(
  "^(?:商户|商家)?(?:(?:" +
    refundExtent.source +
    "|正在|已完成)?" +
    refundSubject.source +
    "(?:金额|去向|状态|结果|成功|完成|中|至|到|已|申请|[:\\p{Sc}\\d]|$)|已退)",
  "iu",
);
const evidence = new RegExp(
  refundExtent.source +
    refundSubject.source +
    "|原路退[回还]|原路返还|退款到账",
  "iu",
);
const request =
  /(?<!已)(?:如何|怎么|可|查看|申请|支持|点击|发起)(?:(?!退款).)*退款$/;
const help = new RegExp(
  "(?:规则|说明|政策|入口|须知|帮助|指南|教程|流程|服务|问题)$|^" +
    request.source,
);
const refundEvent =
  /已(?:申请|部分|全[额部])?退|退款(?:申请)?(?:成功|处理中|中|完成|已)/;
const quantity = /(?<![×xX*])[×xX*]\s*\d+(?:$|\s|\p{Sc})/u;
const unit = /\s*(?:[×xX*]\s*\d+|\p{Sc}\s*[\d.]+).*$/u;
function compact(text: string) {
  return text.replace(/[\s\p{Cf}]/gu, "");
}

const refundSlot = /^(?:退款|退回|退还)(?:金额|去向|状态|结果)/;

// Terminal predicates are evidence even if OCR removes all spacing before
// a trailing control. A topic alone (e.g. a refund label in a guide) is not.
function confirmed(text: string) {
  return (
    unsuccessful(text) ||
    refundEvent.test(text) ||
    (refundSlot.test(text) && /[\p{Sc}\d]/u.test(text))
  );
}

// Apply the same boundaries to geometric continuation and text-only
// labels. A standalone fact must keep its own mask and its own role.
function startsField(raw: string) {
  const text = compact(raw);
  return (
    help.test(text) ||
    refund.test(text) ||
    evidence.test(text) ||
    confirmed(text)
  );
}

// A labelled value or counted line is content even when its name contains
// a status phrase. A bare actor prefix, by contrast, can introduce a fact.
function contentSlot({ key, value }: Field) {
  const text = compact(key + value);
  if (status.test(key) || refundSlot.test(text)) return false;
  return (
    quantity.test(text) ||
    ((merchant.test(key) || dish.test(key) || productLabel.test(key)) &&
      !refund.test(text))
  );
}

// A status owns the following predicate even when it shares a box with
// a trailing action. A bare guide or unrelated field is not a status value.
function statusValue(key: string, raw: string) {
  const value = compact(raw).replace(request, "");
  return (
    status.test(key) &&
    (unsuccessful(key + value) ||
      confirmed(value) ||
      evidence.test(value) ||
      refund.test(value))
  );
}

// Build a read-only view for settlement only. Keep the original fields
// intact so neither an individual veto nor a privacy boundary can be lost.
function settlementRuns(fields: readonly Field[]) {
  const runs = new Map<Field, string>();
  let owner: Field | undefined;
  let prior: Field | undefined;
  let parts: string[] = [];
  function close() {
    if (owner && parts.length > 1) runs.set(owner, parts.join(""));
    parts = [];
    owner = undefined;
  }
  for (const f of fields) {
    const word = compact(f.value);
    const action = help.test(word) && !request.test(word);
    const stop = f.guidance || contentSlot(f) || (f.key && !status.test(f.key));
    // A self-contained reversal starts its own event. Its previous
    // heading is not evidence of the veto.
    if (
      stop ||
      unsuccessful(word) ||
      f.key ||
      (prior && !continuesValue(prior, f)) ||
      (reversal.test(word) && /\d/.test(word))
    )
      close();
    const openValue =
      owner &&
      status.test(owner.key) &&
      (!/成功$/.test(owner.value) || /^\p{P}/u.test(word));
    if (!stop && (!action || openValue)) {
      owner ??= f;
      parts.push(word);
    }
    if (action) close();
    prior = f;
  }
  close();
  return runs;
}

export interface PaymentVeto {
  code: "unknown" | "partial_refund" | "refunded" | "unpaid";
  sources: OcrLine[];
}
function vetoed(
  fields: Field[],
  runs: Map<Field, string>,
): PaymentVeto | undefined {
  const { failed, conditional } = settlementContext(fields, contentSlot);

  const facts = fields.filter((field, i) => {
    const { key, value } = field;
    if (conditional.has(field)) return false;
    if (refundSlot.test(key) || statusValue(key, value)) return true;
    if (contentSlot(field)) return false;
    let text = principalClause(compact(key + value));
    if (hypothetical(text)) return false;
    if (refundEvent.test(text)) return true;
    if (field.guidance && !refundSlot.test(text)) return false;
    if (status.test(key)) text = text.replace(request, "");
    const run = runs.get(field);
    if (
      run &&
      (statusValue(key, run) ||
        (refundSubject.test(text) && reversal.test(run) && !help.test(run)) ||
        confirmed(run.replace(request, "")) ||
        evidence.test(run.replace(request, "")))
    )
      return true;
    if (confirmed(text) || failed.has(field)) return true;
    if (help.test(text)) return false;
    if (reversal.test(text) || evidence.test(text)) return true;
    if (/^(?:退款|原路退回)$/.test(text)) {
      const previous = fields[i - 1];
      if (
        previous &&
        continuesValue(previous, field) &&
        help.test(compact(previous.value) + text)
      )
        return false;
      const next = fields[i + 1];
      if (
        next &&
        !next.key &&
        continuesValue(field, next) &&
        help.test(text + compact(next.value))
      )
        return false;
    }
    if (refund.test(text)) return true;
    return status.test(key) && /^(?:退[款回还])/.test(value);
  });
  if (!facts.length) return;
  // Classify only the predicates that vetoed settlement. Help and item
  // names on this page must never change the reason. A masked predicate
  // can veto without disclosing private qualifiers in a review.
  const predicates = facts.map((f) =>
    compact(
      f.key +
        (statusValue(f.key, f.value) ? f.value : (runs.get(f) ?? f.value)),
    ).replace(request, ""),
  );
  const code = predicates.some((v) =>
    /已申请退款|退款申请|申请退款处理中|退款(?:审核|处理)中/.test(v),
  )
    ? "unknown"
    : facts.some((f, i) => failed.has(f) || unsuccessful(predicates[i]))
      ? "unpaid"
      : predicates.some((v) => /部分退/.test(v))
        ? "partial_refund"
        : predicates.some((v) => refundSubject.test(v) || /已退/.test(v))
          ? "refunded"
          : "unpaid";
  return {
    code,
    sources: facts.flatMap(reviewSources),
  };
}

const excluded =
  /优惠|折扣|原价|减免|立减|运费|余额|配送费|订单金额|商品金额|小计/;
// Admit only merchant and dish slots. A wallet screenshot never falls back
// to free-form product title, specification, OCR hints or a thumbnail.
export function safeLabel(text: string) {
  return (
    !isPrivateOrderText(text) &&
    !completed.test(text) &&
    /^(?=.*\p{L})[\p{L}\d&·() .'-]{1,48}$/u.test(text) &&
    !/\d{6}/.test(text) &&
    !/单号|编号|订单|支付|付款|配送|骑手|备注|收款人|收款方|转账|用户|详情|成功|状态|优惠|时间|金额|复制|联系|取餐|账号|客户|顾客|买家|商户|门牌/.test(
      text,
    )
  );
}

function safeBusiness(text: string) {
  return safeLabel(text) && businessValue(text);
}

function scene(
  name: string | null,
  storeName: string | null,
  time: string | undefined,
  takeout: boolean,
): [QuickPreset, string[]] {
  const tags = recommendPaymentTags({ name, storeName });
  if (takeout && !tags.includes("餐饮")) tags.push("餐饮");
  if (tags.length !== 1) return ["other", []];
  const [tag] = tags;
  if (tag === "咖啡") return ["coffee", tags];
  if (tag === "交通") return ["transport", tags];
  if (tag === "商超") return ["daily", tags];
  const hour = Number(time?.slice(0, 2));
  const meal =
    hour < 10
      ? "breakfast"
      : hour < 15
        ? "lunch"
        : hour < 22
          ? "dinner"
          : "snack";
  return [time ? meal : "other", takeout ? ["外卖", "餐饮"] : ["餐饮"]];
}

const head = new RegExp(
  [merchant, dish, timestamp, status, totalLabel, paymentMethod]
    .map((re) => re.source)
    .join("|"),
  "iu",
);

export function readDocument(
  rows: OcrLine[],
  blocked: ReadonlySet<OcrLine>,
  orderLines: OcrLine[],
) {
  const fields = receiptLayout(rows, blocked, {
    head,
    startsField,
    action: (text) => help.test(text),
    ownsValue: statusValue,
  });
  const aligned = regularColumn(rows);
  // Text-only OCR may put a label on its own line. A new settlement
  // field always wins over an empty merchant or item slot.
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i],
      next = fields[i + 1];
    if (
      !next ||
      next.key ||
      f.value ||
      !f.key ||
      (!follows(f, next) &&
        !(aligned && (merchant.test(f.key) || timestamp.test(f.key)))) ||
      (startsField(next.value) && !statusValue(f.key, next.value))
    )
      continue;
    if (
      merchant.test(f.key) ||
      dish.test(f.key) ||
      status.test(f.key) ||
      timestamp.test(f.key) ||
      paymentMethod.test(f.key)
    ) {
      bindValue(f, next.value, next.sources, next.masked);
      fields.splice(i + 1, 1);
    }
  }
  const runs = settlementRuns(fields);
  const state = outcome(fields, runs);
  const veto = statusVeto(state, vetoed(fields, runs));
  const clean = fields.map((f) =>
    f.masked ||
    (f.zone === "footer" &&
      !keyPattern.test(f.value) &&
      !completed.test(f.value))
      ? ""
      : [f.key, f.value].join(" ").trim(),
  );
  const document = analyzeDocument(
    rows,
    new Set(orderLines),
    fields,
    blocked,
    veto,
    state.paid,
  );
  for (const f of fields) {
    if (
      receiptHeader.test(f.value) ||
      orderHeader.test(f.value) ||
      (dish.test(f.key) && !productLabel.test(f.key)) ||
      merchant.test(f.key) ||
      timestamp.test(f.key) ||
      status.test(f.key) ||
      paymentMethod.test(f.key) ||
      help.test(f.value)
    )
      for (const source of f.sources) document.consumed.add(source);
  }
  const explicitStore = fields.find(
    (f) =>
      !f.masked &&
      merchant.test(f.key) &&
      contentSlot(f) &&
      safeBusiness(f.value),
  );
  const layout = extractEntities(
    document,
    blocked,
    safeBusiness,
    explicitStore,
    {
      order: clean.some((t) => orderHeader.test(t)),
      receipt: clean.some((t) => receiptHeader.test(t) || receiptTitle.test(t)),
      dining: clean.some((t) => delivery.test(t)),
    },
  );
  const merchantName = layout.merchant?.value;
  document.rejected = requireProof(
    document,
    layout.merchant,
    state,
    fields,
    walletHeader,
  );
  return {
    document,
    clean,
    fields,
    explicitStore,
    merchantName,
    layout,
    merchantSources: layout.merchant?.sources,
  };
}

export function projectReceipt(
  context: ReturnType<typeof readDocument>,
  entities?: Entities,
) {
  const { document, clean, fields, explicitStore } = context;
  const { rejected, purchaseDate, occurredTime, priceCurrency } = document;
  const layout = context.layout;
  if (layout.product) return;
  const page =
    document.receiptTable || layout.receiptBlock
      ? { channel: null, takeout: false }
      : receiptContext(clean, !!rejected, entities);
  if (!page) return;
  const blockedLabels = new Set(rejected?.sources);
  const { channel, takeout } = page;
  const businessContext =
    takeout ||
    document.observations.some((o) => o.role === "refund") ||
    clean.some((t) => receiptHeader.test(t)) ||
    document.observations.some(
      (o) =>
        o.rank && !o.signed && ["actual", "nominal", "basket"].includes(o.role),
    ) ||
    document.settled;
  const purchasePriceCents = rejected ? null : document.purchasePriceCents;
  let storeName: string | null = null,
    name: string | null = null;
  let restricted = false;
  for (const [index, text] of clean.entries()) {
    if (fields[index].masked) restricted = true;
    if (!text) continue;
    const next = clean[index + 1] ?? "";

    const { key, value, zone } = fields[index];
    if (fields[index].sources.some((line) => blockedLabels.has(line))) continue;
    const explicit = fields[index] === explicitStore;
    const item = (dish.test(key) ? value : text).replace(unit, "").trim();
    const counted = unit.test(text) || /^[×xX*\p{Sc}]\s*\d/u.test(next);
    if (
      takeout &&
      !name &&
      !merchant.test(key) &&
      !totalLabel.test(text) &&
      (dish.test(key) || counted) &&
      safeLabel(item) &&
      (contentSlot(fields[index]) || !refund.test(compact(item))) &&
      !excluded.test(item)
    ) {
      name = item;
      continue;
    }
    const candidate = explicit ? value : text;
    // Require context for a free-standing heading. A cropped wallet may
    // show a person's name where a business heading normally sits.
    if (
      (explicit ||
        (!storeName &&
          !restricted &&
          !layout.reservedMerchant &&
          !fields[index].sources.some((r) => document.consumed.has(r)) &&
          (zone === "hero" ||
            (zone === "detail" &&
              (document.settled || document.charge) &&
              !key &&
              !merchant.test(fields[index - 1].key))) &&
          text !== channel &&
          !keyPattern.test(text) &&
          !delivery.test(text) &&
          !receiptHeader.test(text) &&
          !counted &&
          !refund.test(text) &&
          !help.test(text))) &&
      safeBusiness(candidate) &&
      (explicit
        ? document.purchasePriceCents != null ||
          (document.settled &&
            !fields.some(
              (f) =>
                f.masked &&
                isPrivateOrderText(f.value) &&
                !/(?:尾号|卡号)/.test(f.value),
            )) ||
          !!rejected ||
          /^收款/.test(key) ||
          !fields.some((f) => f.masked)
        : businessContext)
    )
      storeName = candidate;
  }
  if (!explicitStore && layout.merchant) storeName = layout.merchant.value;
  name = storeName ?? name;
  const [quickPreset, suggestedTags] = scene(
    name,
    storeName,
    occurredTime,
    takeout,
  );
  const confidence =
    [name, purchasePriceCents !== null, purchaseDate, channel].filter(Boolean)
      .length / 4;
  return {
    recognitionMode: "order_screenshot",
    reviewReason: purchasePriceCents === null ? "payment" : null,
    sourceEngine: "ocr",
    itemKind: "instant",
    channel,
    name,
    storeName,
    purchasePriceCents,
    priceCurrency,
    purchaseDate,
    occurredTime,
    quickPreset,
    suggestedTags,
    titleTruncated: false,
    skuSpec: null,
    thumbnailCropBox: null,
    imageLabels: [],
    modelHints: [],
    suggestedCategoryId: "other",
    confidence,
    warnings: confidence === 1 ? [] : ["partial"],
  } satisfies OrderScreenshotParseResult;
}

// Preserve the public receipt projection. Internal observations stay
// local to the document reader and cannot escape through this API.
export function parsePayment(
  rows: OcrLine[],
  blocked: ReadonlySet<OcrLine>,
): { rejected?: PaymentVeto; result?: OrderScreenshotParseResult } {
  const context = readDocument(
    rows,
    blocked,
    rows.filter((r) => !blocked.has(r)),
  );
  const result = projectReceipt(context);
  return {
    rejected: context.document.rejected,
    result: result && annotate(result, context.document),
  };
}
