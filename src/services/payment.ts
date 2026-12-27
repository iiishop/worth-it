import {
  obligation,
  due,
  completed,
  actual,
  monetaryRows,
  keyPattern,
} from "./ocr/fields";
import { assemblePrices, priceParts } from "./priceLayout";
import { orderCurrency } from "./screenshotPrice";
import {
  continuesValue,
  follows,
  bindValue,
  receiptLayout,
  regularColumn,
  type Field,
} from "./receiptLayout";
import { recommendPaymentTags } from "./tagRecommender";
import { day, type QuickPreset } from "../domain/model";
import { isPrivateOrderText } from "./orderScreenshotPrivacy";
import type {
  OcrLine,
  OrderScreenshotParseResult,
} from "./orderScreenshotTypes";
import { toFen } from "./shareText";

const delivery = /外卖|餐饮|配送费|餐盒费|^(?:主菜|菜品)/;
const methodName = /^(?:\p{L}+支付|支付\p{L}+|\p{L}+钱包)$/u;
const receiptHeader =
  /^(?:账单详情|(?:支付|付款)凭证|支付成功|付款成功|交易(?:成功|完成|详情))/;
const orderHeader =
  /^(?:订单详情|订单信息|商品详情|商品信息|下单时间|拼单时间)/;
const paymentMethod = /^(?:支付|付款)方式[:\s]*/;
const merchant =
  /^(?:商户全称|商户名称|商家名称|收款商家|收款商户|收款方|收款单位|商家|店铺名称|店铺|商户)[:\s]*/;
const dish = /^(?:主菜品?|菜品(?:名称)?|商品名称)[:\s]*/;
const timestamp = /^(?:下单|付款|支付|交易|创建)(?:时间|日期)[:\s]*/;

// Resolve the document before selecting an amount or a merchant.
// An order can link to a bill or name a wallet as its payment method.
function receiptPage(texts: string[], rejected: boolean) {
  const fields = texts.filter((t) => t && !paymentMethod.test(t));
  const method = texts
    .find((t) => paymentMethod.test(t))
    ?.replace(paymentMethod, "");
  const first = fields[0] ?? "";
  const takeout =
    (!fields.some((t) => /^(?:订单|商品)(?:详情|信息)/.test(t)) ||
      fields.some((t) => /外卖|餐饮|菜品|餐盒/.test(t))) &&
    (fields.some((t) => delivery.test(t)) ||
      (fields.some((t) => merchant.test(t)) &&
        fields.some((t) => quantity.test(t))));
  const header = fields.findIndex(
    (t) => receiptHeader.test(t) || orderHeader.test(t),
  );
  const bill = fields.some(
    (t) =>
      /^(?:(?:当前|交易|支付|付款)状态|商户全称|商户名称|收款|(?:支付|付款|消费|交易)金额)/.test(
        t,
      ) || debit.test(t),
  );
  const order =
    (header >= 0 && orderHeader.test(fields[header])) ||
    (!bill &&
      header > 0 &&
      fields.slice(0, header).some((t) => totalLabel.test(t)));
  if (
    !takeout &&
    (order || (!bill && header < 0 && !rejected && !methodName.test(first)))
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
const status = /^(?:当前|交易|支付|付款|订单|结算)?(?:状态|结果)/;
const refund =
  /^(?:商户|商家)?(?:(?:实际|累计|部分|全额|正在|已完成)?(?:退款|退回|退还)(?:金额|去向|状态|结果|成功|完成|中|至|到|已|申请|[:\p{Sc}\d]|$)|已退)/u;
const unsettled =
  /处理中|(?:支付|付款|交易|结算)中|失败|关闭|取消|撤销|超时|未成功|未完成|未结算|未支付|未付款|不成功|(?:等待|待)(?:支付|付款|结算)/;
const stateContext =
  /状态|结果|(?:交易|支付|付款|订单|结算)(?:处理中|中|成功|完成|已|未|失败|取消|关闭|撤销)|^(?:已|未|尚|待|等待|失败|取消|关闭|撤销|超时|不成功)/;
const evidence = /(?:部分|全额|实际|累计)退款|原路退[回还]|原路返还|退款到账/;
const request =
  /(?<!已)(?:如何|怎么|可|查看|申请|支持|点击|发起)(?:(?!退款).)*退款$/;
const help = new RegExp(
  "(?:规则|说明|政策|入口|须知|帮助|指南|教程|流程|服务|问题)$|^" +
    request.source,
);
const refundEvent =
  /已(?:申请|部分|全额)?退|退款(?:申请)?(?:成功|处理中|中|完成|已)/;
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
    (stateContext.test(text) && unsettled.test(text)) ||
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
    ((merchant.test(key) || dish.test(key)) && !refund.test(text))
  );
}

// A status owns the following predicate even when it shares a box with
// a trailing action. A bare guide or unrelated field is not a status value.
function statusValue(key: string, raw: string) {
  const value = compact(raw).replace(request, "");
  return (
    status.test(key) &&
    (unsettled.test(value) ||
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
    if (stop || f.key || (prior && !continuesValue(prior, f))) close();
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
  code: "partial_refund" | "refunded" | "unpaid";
  sources: OcrLine[];
}
function vetoed(fields: Field[]): PaymentVeto | undefined {
  const runs = settlementRuns(fields);
  const facts = fields.filter((field, i) => {
    const { key, value } = field;
    if (refundSlot.test(key) || statusValue(key, value)) return true;
    if (contentSlot(field)) return false;
    let text = compact(key + value);
    if (refundEvent.test(text)) return true;
    if (field.guidance && !refundSlot.test(text)) return false;
    if (status.test(key)) text = text.replace(request, "");
    const run = runs.get(field);
    if (
      run &&
      (statusValue(key, run) ||
        confirmed(run.replace(request, "")) ||
        evidence.test(run.replace(request, "")))
    )
      return true;
    if (confirmed(text) || obligation.test(text)) return true;
    if (help.test(text)) return false;
    if (evidence.test(text)) return true;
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
  // can veto but contributes neither text nor a source box.
  const predicates = facts.map((f) =>
    compact(
      f.key +
        (statusValue(f.key, f.value) ? f.value : (runs.get(f) ?? f.value)),
    ).replace(request, ""),
  );
  const code = predicates.some((v) => /部分退/.test(v))
    ? "partial_refund"
    : predicates.some((v) => /退款|退[回还]|已退/.test(v))
      ? "refunded"
      : "unpaid";
  return {
    code,
    sources: facts.filter((f) => !f.masked).flatMap((f) => f.sources),
  };
}

// Each label is consumed once, including its immediately adjacent value.
// The first capture identifies the final tier; the second is nominal.
const totalLabel =
  /^(?:((?:订单)?(?:实付|已付款?|已支付|实际(?:支付|付款|扣款))(?:款|金额)?)|((?:支付|付款|消费|交易)?金额)|(?:支付|付款)成功)[:\s]*/;
const debit =
  /^[-−]\s*(?:[A-Z]{3}|(?:[A-Z]{2})?\p{Sc})?\s*[\d,.]+\s*(?:元|[A-Z]{3})?$/iu;
const excluded =
  /优惠|折扣|原价|减免|立减|运费|余额|配送费|订单金额|商品金额|小计/;
// A detail can have trailing annotations. A count like "(2项)" alone
// does not close the field and its amount may still wrap onto the next row.
const inlineDetailAmount = /\p{Sc}\s*[-−]?\s*\d|\d\.\d|\d\s*(?:元|$)/u;
function settledAmount(clean: string[], fields: Field[], takeout: boolean) {
  const cells = assemblePrices(
    clean.map((text, i) => ({ text, sources: fields[i].sources })),
    totalLabel,
  );
  const values = cells.map((cell) => cell.text);

  // Keep evidence in the same tier as the value. Excluded or superseded
  // amounts cannot lend their unit to a settlement.
  type Amount = {
    cents: number | null;
    parts: ReturnType<typeof priceParts>;
  };
  const actual: Amount[] = [];
  const nominal: Amount[] = [];
  const debits: Amount[] = [];
  const success: Amount[] = [];
  let restricted = false;
  for (let i = 0; i < values.length; i++) {
    const text = values[i];
    if (!text) {
      restricted = true;
      continue;
    }

    // A wrapped amount belongs to its label, even when it has a minus sign.
    // An inline value closes the field and leaves the next debit independent.
    const label = text.match(totalLabel);
    const detail = !label && text.match(excluded);
    if (detail) {
      const suffix = text.slice(detail.index! + detail[0].length);
      if (
        !inlineDetailAmount.test(suffix) &&
        priceParts(values[i + 1] ?? "").digits
      )
        i++;
      continue;
    }

    let raw = text;
    let target = debits;
    if (label) {
      raw = text.slice(label[0].length);

      if (label[1]) target = actual;
      else if (label[2]) target = nominal;
      else if (takeout) continue;
      else if (!debit.test(raw)) target = success;
    } else if (takeout || restricted || !debit.test(raw)) {
      continue;
    }
    const parts = priceParts(raw);
    if (!raw && completed.test(text)) continue;
    const cents = toFen(parts.digits);
    // A visible amount field establishes its tier before OCR resolves the value.
    // A bare success heading, however, is not an amount field.
    if (
      label?.[1] ||
      label?.[2] ||
      cents !== undefined ||
      (label && (parts.markerOnly || parts.digits))
    )
      target.push({ cents: cents ?? null, parts });
  }

  // Actual payment supersedes nominal figures. Independent debits must
  // agree with each other and with whichever labelled amount applies.
  const labelled = actual.length ? actual : nominal.length ? nominal : success;
  const candidates = [...labelled, ...debits];
  const selected = candidates[0];
  if (!selected || candidates.some((row) => row.cents !== selected.cents))
    return null;
  const currencies = new Set(candidates.map((row) => orderCurrency(row.parts)));
  return {
    cents: selected.cents,
    currency: currencies.size === 1 ? [...currencies][0] : undefined,
  };
}

// Admit only merchant and dish slots. A wallet screenshot never falls back
// to free-form product title, specification, OCR hints or a thumbnail.
function safeLabel(text: string) {
  return (
    !isPrivateOrderText(text) &&
    /^(?=.*\p{L})[\p{L}\d&·() .'-]{1,48}$/u.test(text) &&
    !/\d{6}/.test(text) &&
    !/单号|编号|订单|支付|付款|配送|骑手|备注|收款人|收款方|转账|用户|详情|成功|状态|优惠|时间|金额|复制|联系|取餐|账号|客户|顾客|买家|商户|门牌/.test(
      text,
    )
  );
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
);

export function parsePayment(
  rows: OcrLine[],
  blocked: ReadonlySet<OcrLine>,
): { rejected?: PaymentVeto; result?: OrderScreenshotParseResult } {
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
  const requestField = fields.find(
    (f) => !f.masked && due.test(f.key + f.value),
  );
  const completedPayment = fields.some(
    (f) => !f.masked && completed.test(compact(f.key + f.value)),
  );
  // A stale or damaged label is not positive evidence of settlement.
  // Resolve a payable amount only after a terminal state or an observed
  // paid value. Status and refund vetoes apply equally to both readers.
  const hasPaidValue = monetaryRows(rows, (r) => !blocked.has(r)).some(
    ({ text }) => {
      const key = text.match(keyPattern)?.[0];
      return (
        key &&
        actual.test(key) &&
        toFen(priceParts(text.slice(key.length)).digits) !== undefined
      );
    },
  );
  const rejected: PaymentVeto | undefined =
    vetoed(fields) ??
    (requestField && !completedPayment && !hasPaidValue
      ? { code: "unpaid", sources: requestField.sources }
      : undefined);
  const blockedLabels = new Set(rejected?.sources);
  const clean = fields.map((f) =>
    f.masked || f.zone === "footer" ? "" : [f.key, f.value].join(" ").trim(),
  );
  const page = receiptPage(clean, !!rejected);
  if (!page) return { rejected };
  const { channel, takeout } = page;
  const receipt = clean.some((t) => receiptHeader.test(t));
  const businessContext =
    takeout || receipt || hasPaidValue || completedPayment;
  const selected = settledAmount(clean, fields, takeout);
  const purchasePriceCents = rejected ? null : (selected?.cents ?? null);
  const priceCurrency = selected?.currency;
  let storeName: string | null = null,
    name: string | null = null,
    purchaseDate: string | null = null,
    occurredTime: string | undefined;
  let restricted = false;
  let timeRank = 0;
  for (const [index, text] of clean.entries()) {
    if (fields[index].masked) restricted = true;
    if (!text) continue;
    const next = clean[index + 1] ?? "";

    const rank = text.startsWith("创建")
      ? 1
      : /^(付款|支付)/.test(text)
        ? 3
        : 2;
    if (timestamp.test(text) && rank > timeRank) {
      const value = fields[index].value.replace(
        /(\d{4}[-./年]\d\d?[-./月]\d\d)(?=\d\d:\d\d)/,
        "$1 ",
      );
      const match = value.match(
        /^((?:19|20)\d\d)[年./-](\d\d?)[月./-](\d\d?)日?(?!\d)/,
      );
      if (match) {
        const date = [
          match[1],
          match[2].padStart(2, "0"),
          match[3].padStart(2, "0"),
        ].join("-");
        if (day.safeParse(date).success) {
          purchaseDate = date;
          timeRank = rank;
          occurredTime = undefined;
          const time = (value.slice(match[0].length).trim() || next).match(
            /^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/,
          );
          if (time) occurredTime = time[1].padStart(2, "0") + ":" + time[2];
        }
      }
    }
    const { key, value, zone } = fields[index];
    if (fields[index].sources.some((line) => blockedLabels.has(line))) continue;
    const explicit = merchant.test(key) && contentSlot(fields[index]);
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
          zone === "hero" &&
          text !== channel &&
          !delivery.test(text) &&
          !receiptHeader.test(text) &&
          !counted &&
          !refund.test(text) &&
          !help.test(text))) &&
      safeLabel(candidate) &&
      (explicit
        ? selected?.cents != null ||
          !!rejected ||
          /^收款/.test(key) ||
          !fields.some((f) => f.masked)
        : businessContext)
    )
      storeName = candidate;
  }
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
    rejected,
    result: {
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
    },
  };
}
