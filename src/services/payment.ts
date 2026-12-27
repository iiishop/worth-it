import { day, type QuickPreset } from "../domain/model";
import { isPrivateOrderText } from "./orderScreenshotPrivacy";
import type {
  OcrLine,
  OrderScreenshotParseResult,
} from "./orderScreenshotTypes";
import { toFen } from "./shareText";

const delivery = /^(美团外卖|饿了么)/;
const wallet = /^(微信支付|支付宝)(?!交易号)/;
const receiptHeader = /^(?:账单详情|支付成功|付款成功|交易详情)/;
const orderHeader =
  /^(?:订单详情|订单信息|商品详情|商品信息|下单时间|拼单时间)/;
const paymentMethod = /^(?:支付|付款)方式[:\s]*/;
const merchant =
  /^(?:商户全称|商户名称|商家名称|收款商家|收款方|商家|店铺名称|店铺|商户)[:\s]*/;
const merchantField = new RegExp(merchant.source + "$");
const business =
  /(?:公司|商行|商店|店|餐厅|食堂|饭堂|厨房|餐饮|茶饮|饭馆|咖啡|面馆|超市|便利|商场|出行|打车|地铁|公交|交通|出租车|奶茶|汉堡|快餐|小吃|烘焙)(?:\([^()]+\))?$/;
const dish = /^(?:主菜品?|菜品(?:名称)?|商品名称)[:\s]*/;
const dishField = new RegExp(dish.source + "$");
const timestamp = /^(?:下单|付款|支付|交易|创建)时间[:\s]*/;

// Resolve the document before selecting an amount or a merchant.
// An order can link to a bill or name a wallet as its payment method.
type PlatformFact = (text: string) => string | null;
function receiptPage(
  texts: string[],
  platformFact: PlatformFact,
  rejected: boolean,
) {
  // A method can identify the wallet on a cropped bill, but neither the
  // label nor its value is a page header. Keep later order evidence visible.
  const fields: string[] = [];
  let method: string | undefined;
  for (let i = 0; i < texts.length; i++) {
    const text = texts[i];
    if (merchantField.test(texts[i - 1] ?? "")) continue;
    if (paymentMethod.test(text)) {
      const inline = text.replace(paymentMethod, "");
      const value = (inline || texts[i + 1] || "").match(wallet);
      if (value) {
        method = value[1];
        if (!inline) i++;
      }
      continue;
    }
    fields.push(text);
  }
  const takeout = fields.find((t) => delivery.test(t));
  if (takeout) return { channel: takeout.match(delivery)![1], takeout: true };
  const header = fields.find(
    (t) =>
      platformFact(t) ||
      orderHeader.test(t) ||
      wallet.test(t) ||
      receiptHeader.test(t),
  );
  if (header && (platformFact(header) || orderHeader.test(header))) return null;
  // A compressed screenshot can lose the page title. Status labels
  // identify a bill whether OCR joins their values or wraps them.
  const timed = fields.some((t) => /^(?:支付|付款|交易)时间/.test(t));
  const billFields = fields.some(
    (t) =>
      /^(?:(?:当前|交易|支付|付款)状态|商户全称|商户名称|支付金额|付款金额)/.test(
        t,
      ) ||
      ((method || timed) && debit.test(t)),
  );
  // A cropped rejection must not fall through to generic price extraction
  // when the status was the only field on a masked row.
  if (!header && !billFields && !rejected) return null;
  const app = fields.find((t) => wallet.test(t));
  return { channel: app?.match(wallet)?.[1] ?? method ?? null, takeout: false };
}

// Refund fields are independent of the payment status and may follow the
// total. Read masked rows here only for a veto, never for output values.
const reversal = /退款|退回|退还|已退|部分退|全额退|原路返还/;
const statusField =
  /状态|(?:交易|支付|付款|订单|结算)(?:结果|处理中|中|成功|完成|已|未|失败|取消|关闭|撤销)|^(?:款项|资金|钱款|已|未|尚|待|等待|失败|取消|关闭|撤销|超时|不成功)/;
const unsettled =
  /处理中|(?:支付|付款|交易|结算)中|失败|关闭|取消|撤销|超时|未成功|未完成|未结算|未支付|未付款|不成功|(?:等待|待)(?:支付|付款|结算)/;
const guidance =
  /(?:退款|原路退回)(?:到账时间|金额|去向|申请)?(?:规则|说明|政策|入口|须知|帮助|指南|教程|流程|服务|问题)/g;
const action =
  /(?:如何|怎么|(?<!已)申请|查看|点击|发起|支持(?:七天无理由)?|可)(?:原路退回|退款)(?!成功|中|处理中|金额|已|到账|完成|结果|状态|[:¥\d])/g;
const dishName =
  /(?:面|饭|粥|汤|粉|饺|堡|套餐|沙拉|奶茶|拿铁|鸡腿|披萨|米线|馄饨)$/;

// A merchant can be the actor of a refund. A wrapped dish label can
// also be followed by a new field when OCR misses the dish itself.
const refundField =
  /^(?:已退|(?:实际|累计|部分|全额|正在|已完成)(?:退款|退回|退还)|(?:退款|退回|退还)(?:金额|去向|状态|结果|成功|完成|中|至|到|已|[:¥\d]|$))/;
function isRefundField(text: string) {
  return refundField.test(text.replace(merchant, "").replace(/\s/g, ""));
}

function vetoed(rows: OcrLine[]) {
  const fields: string[] = [];
  for (const [i, { text }] of rows.entries()) {
    const value = text.replace(/[\s\p{Cf}]/gu, "");
    const previous = rows[i - 1]?.text ?? "";
    if (
      business.test(value) ||
      dishName.test(value.replace(/[×xX*¥].*$/, "")) ||
      (!isRefundField(value) &&
        (merchant.test(value) ||
          dish.test(value) ||
          (dishField.test(previous) && safeLabel(text))))
    ) {
      fields.push("");
      continue;
    }
    // Join OCR fragments within a field, keeping adjacent facts separate
    // so removing a help link cannot consume a later refund.
    const last = fields[fields.length - 1] ?? "";
    if (
      /(?:状态:?|申请|原|未|待|已|原路|退)$/.test(last) ||
      (/^(?:退款|原路退回)$/.test(last) && (last + value).match(guidance)) ||
      (last.endsWith("申请退款") && /^(?:成功|处理中|中)$/.test(value))
    ) {
      fields[fields.length - 1] += value;
    } else {
      fields.push(value);
    }
  }
  return fields.some((field) => {
    const evidence = field.replace(guidance, "").replace(action, "");
    return (
      reversal.test(evidence) ||
      (statusField.test(evidence) && unsettled.test(evidence))
    );
  });
}

// Each label is consumed once, including its immediately adjacent value.
// The first capture identifies the final tier; the second is nominal.
const totalLabel =
  /^(?:((?:订单)?(?:实付|实际(?:支付|付款))(?:款|金额)?)|((?:支付|付款|消费)金额)|(?:支付|付款)成功)[:\s]*/;
const money = /^[-−]?\s*¥?\s*([\d,.]+)\s*元?$/;
const debit = /^[-−]\s*¥?\s*([\d,.]+)\s*元?$/;
const excluded =
  /优惠|折扣|原价|退款|减免|立减|运费|余额|配送费|订单金额|商品金额|小计/;
// A detail can have trailing annotations. A count like "(2项)" alone
// does not close the field and its amount may still wrap onto the next row.
const inlineDetailAmount = /¥\s*[-−]?\s*\d|\d\.\d|\d\s*(?:元|$)/;
function settledAmount(clean: string[], takeout: boolean) {
  // Keep evidence in the same tier as the value. Excluded or superseded
  // amounts cannot lend their unit to a settlement.
  type Amount = { cents: number; marked: boolean };
  const actual: Amount[] = [];
  const nominal: Amount[] = [];
  const debits: Amount[] = [];
  const success: Amount[] = [];
  let restricted = false;
  for (let i = 0; i < clean.length; i++) {
    const text = clean[i];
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
      if (!inlineDetailAmount.test(suffix) && money.test(clean[i + 1] ?? ""))
        i++;
      continue;
    }

    let raw = text;
    let target = debits;
    if (label) {
      raw = text.slice(label[0].length);
      if (!raw && money.test(clean[i + 1] ?? "")) raw = clean[++i];
      if (label[1]) target = actual;
      else if (label[2]) target = nominal;
      else if (takeout) continue;
      else if (!debit.test(raw)) target = success;
    } else if (takeout || restricted || !debit.test(raw)) {
      continue;
    }
    const cents = toFen(raw.match(money)?.[1]);
    if (cents !== undefined) target.push({ cents, marked: /[¥元]/.test(raw) });
  }

  // Actual payment supersedes nominal figures. Independent debits must
  // agree with each other and with whichever labelled amount applies.
  const labelled = actual.length ? actual : nominal.length ? nominal : success;
  const candidates = [...labelled, ...debits];
  const selected = candidates[0];
  return selected && candidates.every((row) => row.cents === selected.cents)
    ? selected
    : null;
}

// Admit only merchant and dish slots. A wallet screenshot never falls back
// to free-form product title, specification, OCR hints or a thumbnail.
function safeLabel(text: string) {
  return (
    !isPrivateOrderText(text) &&
    /^[\p{Script=Han}a-zA-Z·() ]{2,48}$/u.test(text) &&
    !/单号|编号|订单|支付|付款|配送|骑手|备注|收款人|收款方|转账|用户|详情|成功|状态|优惠|时间|金额|复制|联系|取餐|账号|客户|顾客|买家|商户|门牌/.test(
      text,
    )
  );
}

function scene(
  text: string,
  time: string | undefined,
  takeout: boolean,
): [QuickPreset, string[]] {
  if (/咖啡|拿铁|美式/.test(text)) return ["coffee", ["咖啡"]];
  if (/打车|出行|公交|交通|地铁|出租车/.test(text))
    return ["transport", ["交通"]];
  if (/超市|便利|商场/.test(text)) return ["daily", ["商超"]];
  if (takeout || /餐|食堂|饭|面馆|小吃|汉堡/.test(text)) {
    const hour = Number(time?.slice(0, 2));
    const preset =
      hour < 10
        ? "breakfast"
        : hour < 15
          ? "lunch"
          : hour < 22
            ? "dinner"
            : "snack";
    return [time ? preset : "other", takeout ? ["外卖", "餐饮"] : ["餐饮"]];
  }
  return ["other", []];
}

export function parsePayment(
  rows: OcrLine[],
  blocked: ReadonlySet<OcrLine>,
  platformFact: PlatformFact,
): OrderScreenshotParseResult | null {
  const rejected = vetoed(rows);
  const clean = rows.map((row) => (blocked.has(row) ? "" : row.text));
  const page = receiptPage(clean, platformFact, rejected);
  if (!page) return null;
  const { channel, takeout } = page;
  const selected = rejected ? null : settledAmount(clean, takeout);
  const purchasePriceCents = selected?.cents ?? null;
  const priceCurrency =
    selected &&
    (selected.marked || channel === "微信支付" || channel === "支付宝")
      ? "CNY"
      : undefined;
  let storeName: string | null = null,
    name: string | null = null,
    purchaseDate: string | null = null,
    occurredTime: string | undefined;
  let restricted = false;
  let timeRank = 0;
  for (const [index, text] of clean.entries()) {
    if (blocked.has(rows[index])) restricted = true;
    if (!text) continue;
    const next = clean[index + 1] ?? "";
    const field = (pattern: RegExp) => text.replace(pattern, "").trim() || next;
    const rank = text.startsWith("创建")
      ? 1
      : text.startsWith(takeout ? "下单" : "付款")
        ? 3
        : 2;
    if (timestamp.test(text) && rank > timeRank) {
      const value = field(timestamp);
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
          const time = (
            value.slice(match[0].length).trim() ||
            clean[index + (value === next ? 2 : 1)] ||
            ""
          ).match(/^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/);
          if (time) occurredTime = time[1].padStart(2, "0") + ":" + time[2];
        }
      }
    }
    const labeled = merchant.test(text);
    const candidate = labeled ? field(merchant) : text;
    if (
      (labeled || (!storeName && !restricted)) &&
      safeLabel(candidate) &&
      business.test(candidate)
    ) {
      storeName = candidate;
    }
    if (takeout && !name) {
      const dishText = (dish.test(text) ? field(dish) : text)
        .replace(/\s*(?:[×xX*]\s*\d+|¥\s*[\d.]+).*$/, "")
        .trim();
      if (
        safeLabel(dishText) &&
        !isRefundField(dishText) &&
        (dish.test(text) ||
          (dishName.test(dishText) &&
            (/[×xX*¥]/.test(text) || /^[×xX*¥]\s*\d/.test(next))))
      )
        name = dishText;
    }
  }
  name ??= storeName;
  const [quickPreset, suggestedTags] = scene(
    [name, storeName].join(" "),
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
  };
}
