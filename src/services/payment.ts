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
  /(?:公司|商行|商店|店|餐厅|食堂|厨房|餐饮|茶饮|饭馆|咖啡|面馆|超市|便利|商场|出行|打车|地铁|公交|交通|出租车|奶茶|汉堡|快餐|小吃|烘焙)(?:\([^()]+\))?$/;
const dish = /^(?:主菜品?|菜品(?:名称)?|商品名称)[:\s]*/;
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
  const billFields = fields.some(
    (t) =>
      /^(?:当前状态|交易状态|商户全称|商户名称|支付金额|付款金额)/.test(t) ||
      (method && debit.test(t)),
  );
  // A cropped rejection must not fall through to generic price extraction
  // when the status was the only field on a masked row.
  if (!header && !billFields && !rejected) return null;
  const app = fields.find((t) => wallet.test(t));
  return { channel: app?.match(wallet)?.[1] ?? method ?? null, takeout: false };
}

// Read complete status fields before ranking any amounts. OCR may separate
// the label, a successful debit and a later reversal into adjacent boxes.
// Masked text is used for a veto only; it never becomes an output value.
const statusLabel = /(?:当前|交易|支付|付款|订单|结算)状态:?|^状态:?/;
const resultMarker =
  /(?:交易|支付|付款|订单|结算)(?:成功|完成|已|未|失败|取消|关闭|撤销)|(?:已|原路|全额|部分)(?:退|原路)|^(?:款项|资金|钱款|已|未|尚|待|等待|失败|取消|关闭|撤销|超时|退款|原路|全额|全部|部分|退回|退还|不成功)/;
const continuation =
  /^(?:路|退|款|回|还|结算|支付|付款|完成|成功|规则|说明|入口|帮助|[()])/;
const reversal = /退款|退回|退还|已退(?:全款|款)|原路返还/;
const unsettled =
  /失败|关闭|取消|撤销|超时|未成功|未完成|未结算|未支付|未付款|不成功|(?:等待|待)(?:支付|付款|结算)/;
const assistance =
  /(?:如何|怎么|(?<!已)申请|查看|点击|发起|支持|可申请|可)(?:原路退回|退款)|(?:退款|原路退回)(?:到账时间|申请)?(?:规则|说明|政策|入口|须知|帮助|指南|教程|流程|服务|问题)/g;
function vetoed(rows: OcrLine[]) {
  const fields: string[] = [];
  let inStatus = false;
  for (const { text } of rows) {
    const value = text.replace(/[\s\p{Cf}]/gu, "");
    const label = value.match(statusLabel);
    if (label) {
      fields.push(value.slice(label.index! + label[0].length));
      inStatus = true;
    } else if (
      merchant.test(value) ||
      paymentMethod.test(value) ||
      timestamp.test(value) ||
      dish.test(value) ||
      business.test(value)
    ) {
      inStatus = false;
    } else if (inStatus && continuation.test(value)) {
      fields[fields.length - 1] += value;
    } else {
      inStatus = resultMarker.test(value);
      if (inStatus) fields.push(value);
    }
  }
  return fields.some((field) => {
    const status = field.replace(assistance, "");
    return reversal.test(status) || unsettled.test(status);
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
function settledAmount(clean: string[], takeout: boolean) {
  const final = new Set<number>(),
    nominal = new Set<number>(),
    standalone = new Set<number>();
  let restricted = false;
  for (const [i, text] of clean.entries()) {
    if (!text) {
      restricted = true;
      continue;
    }
    const label = text.match(totalLabel);
    if (label) {
      if (takeout && !label[1] && !label[2]) continue;
      const raw = text.slice(label[0].length) || clean[i + 1] || "";
      const cents = toFen(raw.match(money)?.[1]);
      if (cents !== undefined) {
        const tier = label[1] ? final : label[2] ? nominal : standalone;
        tier.add(cents);
      }
    } else if (!takeout && !restricted && !excluded.test(clean[i - 1] ?? "")) {
      const cents = toFen(text.match(debit)?.[1]);
      if (cents !== undefined) standalone.add(cents);
    }
  }
  const best = final.size ? final : nominal.size ? nominal : standalone;
  return {
    purchasePriceCents: best.size === 1 ? [...best][0] : null,
    conflict: best.size > 1,
  };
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
  const { purchasePriceCents, conflict } = rejected
    ? { purchasePriceCents: null, conflict: true }
    : settledAmount(clean, takeout);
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
        (dish.test(text) ||
          (/(?:面|饭|粥|汤|粉|饺|堡|套餐|沙拉|奶茶|拿铁|鸡腿|披萨|米线|馄饨)$/.test(
            dishText,
          ) &&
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
    reviewReason: conflict ? "payment" : null,
    sourceEngine: "ocr",
    itemKind: "instant",
    channel,
    name,
    storeName,
    purchasePriceCents,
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
