import { receiptLayout, type Field } from "./receiptLayout";
import { recommendTags } from "./tagRecommender";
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
  for (const text of texts) {
    if (paymentMethod.test(text)) {
      const methodName = text.replace(paymentMethod, "").match(wallet);
      if (methodName) method = methodName[1];
    } else fields.push(text);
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
const status = /^(?:当前|交易|支付|付款|订单|结算)?(?:状态|结果)/;
const refund =
  /^(?:商户|商家)?(?:(?:实际|累计|部分|全额|正在|已完成)?(?:退款|退回|退还)(?:金额|去向|状态|结果|成功|完成|中|至|到|已|申请|[:¥\d]|$)|已退)/;
const unsettled =
  /处理中|(?:支付|付款|交易|结算)中|失败|关闭|取消|撤销|超时|未成功|未完成|未结算|未支付|未付款|不成功|(?:等待|待)(?:支付|付款|结算)/;
const stateContext =
  /状态|结果|(?:交易|支付|付款|订单|结算)(?:处理中|中|成功|完成|已|未|失败|取消|关闭|撤销)|^(?:已|未|尚|待|等待|失败|取消|关闭|撤销|超时|不成功)/;
const evidence = /(?:部分|全额|实际|累计)退款|原路退[回还]|原路返还|退款到账/;
const help =
  /(?:规则|说明|政策|入口|须知|帮助|指南|教程|流程|服务|问题)$|^(?:如何|怎么|可|查看|申请|支持|点击|发起).*退款$/;
const quantity = /(?<![×xX*])[×xX*]\s*\d+(?:$|\s|¥)/;
const unit = /\s*(?:[×xX*]\s*\d+|¥\s*[\d.]+).*$/;
function compact(text: string) {
  return text.replace(/[\s\p{Cf}]/gu, "");
}

const refundSlot = /^(?:退款|退回|退还)(?:金额|去向|状态|结果)/;

// Terminal predicates are evidence even if OCR removes all spacing before
// a trailing control. A topic alone (e.g. a refund label in a guide) is not.
function confirmed(text: string) {
  return (
    (stateContext.test(text) && unsettled.test(text)) ||
    /已(?:申请|部分|全额)?退|退款(?:申请)?(?:成功|处理中|中|完成|已)/.test(
      text,
    ) ||
    (refundSlot.test(text) && /[¥\d]/.test(text))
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

// Positive settlement facts survive even inside an annotation or a masked
// line. Only join incomplete tokens, never remove a neighbouring field.
function vetoed(fields: Field[]) {
  return fields.some((field, i) => {
    const { key, value } = field;
    if (refundSlot.test(key)) return true;
    if (contentSlot(field)) return false;
    let text = compact(key + value);
    if (
      /(?:申请|原|未|待|已|原路|退|部分|全额)$/.test(text) ||
      /^(?:退款|申请退款|原路退回)$/.test(text)
    ) {
      const next = fields[i + 1];
      if (
        next &&
        !next.key &&
        /^(?:成功|处理中|中|支付|付款|路|退|规则|到账时间说明|说明)/.test(
          next.value,
        )
      )
        text += compact(next.value);
    }
    if (confirmed(text)) return true;
    if (help.test(text)) return false;
    if (evidence.test(text)) return true;
    if (/^(?:退款|原路退回)$/.test(text) && fields[i - 1]?.value === "申请")
      return false;
    if (refund.test(text)) return true;
    return status.test(key) && /^(?:退[款回还])/.test(value);
  });
}

// Each label is consumed once, including its immediately adjacent value.
// The first capture identifies the final tier; the second is nominal.
const totalLabel =
  /^(?:((?:订单)?(?:实付|实际(?:支付|付款))(?:款|金额)?)|((?:支付|付款|消费)金额)|(?:支付|付款)成功)[:\s]*/;
const money = /^[-−]?\s*¥?\s*([\d,.]+)\s*元?$/;
const debit = /^[-−]\s*¥?\s*([\d,.]+)\s*元?$/;
const excluded =
  /优惠|折扣|原价|减免|立减|运费|余额|配送费|订单金额|商品金额|小计/;
// A detail can have trailing annotations. A count like "(2项)" alone
// does not close the field and its amount may still wrap onto the next row.
const inlineDetailAmount = /¥\s*[-−]?\s*\d|\d\.\d|\d\s*(?:元|$)/;
function settledAmount(clean: string[], takeout: boolean) {
  const actual = new Set<number>();
  const nominal = new Set<number>();
  const debits = new Set<number>();
  const success = new Set<number>();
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
    if (cents !== undefined) target.add(cents);
  }

  // Actual payment supersedes nominal figures. Independent debits must
  // agree with each other and with whichever labelled amount applies.
  const candidates = new Set(
    actual.size ? actual : nominal.size ? nominal : success,
  );
  for (const cents of debits) candidates.add(cents);
  return candidates.size === 1 ? [...candidates][0] : null;
}

// Admit only merchant and dish slots. A wallet screenshot never falls back
// to free-form product title, specification, OCR hints or a thumbnail.
function safeLabel(text: string) {
  return (
    !isPrivateOrderText(text) &&
    /^[\p{L}·() ]{2,48}$/u.test(text) &&
    !/单号|编号|订单|支付|付款|配送|骑手|备注|收款人|收款方|转账|用户|详情|成功|状态|优惠|时间|金额|复制|联系|取餐|账号|客户|顾客|买家|商户|门牌/.test(
      text,
    )
  );
}

// Seed transactions cover everyday services missing from the product
// taxonomy. Keep them separate from OCR extraction and personal history.
// Compare adjacent characters anywhere in the label, never single Han
// characters or a required merchant suffix.
type Scene = "coffee" | "transport" | "daily" | "meal";
const examples: Record<Scene, string[]> = {
  coffee: ["午后拿铁", "冰美式", "拿铁加浓", "热美式"],
  transport: [
    "城市公交月票",
    "公交换乘地铁",
    "地铁交通卡",
    "公共交通出行",
    "夜间打车",
    "打车出行",
  ],
  daily: ["社区便利店", "便利零售", "生鲜超市", "超市采购"],
  meal: [
    "职工食堂午饭",
    "学生食堂",
    "餐厅晚餐",
    "餐厅堂食",
    "面馆早餐",
    "小面馆",
    "街边饭馆",
    "饭馆聚餐",
  ],
};
function features(text: string) {
  return new Set(
    Array.from(text.matchAll(/(?=(\p{Script=Han}{2}))/gu), (m) => m[1]),
  );
}
// Accept only features supported by independent samples. One incidental
// overlap (e.g. time of day) cannot become a category by itself.
const profiles = (Object.keys(examples) as Scene[]).map((scene) => {
  const counts = new Map<string, number>();
  for (const example of examples[scene]) {
    for (const token of features(example))
      counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  return { scene, counts };
});
const tagScenes: Partial<Record<string, Scene>> = {
  咖啡: "coffee",
  通勤: "transport",
  日用囤货: "daily",
  速食: "meal",
};
function classify(text: string, takeout: boolean) {
  const scores = new Map<Scene, number>();
  const tokens = features(text);
  for (const profile of profiles) {
    let score = 0;
    for (const token of tokens)
      if ((profile.counts.get(token) ?? 0) >= 2) score++;
    scores.set(profile.scene, score);
  }
  // Prefer a direct recommendation over a single partial match.
  for (const { tag, confidence } of recommendTags({ name: text })) {
    const scene = tagScenes[tag];
    if (scene)
      scores.set(scene, scores.get(scene)! + (confidence === "high" ? 2 : 1));
  }
  if (takeout) scores.set("meal", scores.get("meal")! + 1);
  const [best, second] = [...scores].sort((a, b) => b[1] - a[1]);
  return best[1] > second[1] ? best[0] : undefined;
}
function scene(
  text: string,
  time: string | undefined,
  takeout: boolean,
): [QuickPreset, string[]] {
  const preset = classify(text, takeout);
  if (preset === "coffee") return [preset, ["咖啡"]];
  if (preset === "transport") return [preset, ["交通"]];
  if (preset === "daily") return [preset, ["商超"]];
  if (preset === "meal") {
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
  return ["other", []];
}

const head = new RegExp(
  [merchant, dish, timestamp, status, totalLabel, paymentMethod]
    .map((re) => re.source)
    .join("|"),
);

export function parsePayment(
  rows: OcrLine[],
  blocked: ReadonlySet<OcrLine>,
  platformFact: PlatformFact,
): OrderScreenshotParseResult | null {
  const fields = receiptLayout(rows, blocked, {
    head,
    startsField,
    action: (text) => help.test(text),
  });
  // Text-only OCR may put a label on its own line. A new settlement
  // field always wins over an empty merchant or item slot.
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i],
      next = fields[i + 1];
    if (!next || next.key || f.value || !f.key || startsField(next.value))
      continue;
    if (
      merchant.test(f.key) ||
      dish.test(f.key) ||
      status.test(f.key) ||
      timestamp.test(f.key) ||
      paymentMethod.test(f.key)
    ) {
      f.value = next.value;
      f.masked ||= next.masked;
      fields.splice(i + 1, 1);
    }
  }
  const rejected = vetoed(fields);
  const clean = fields.map((f) =>
    f.masked || f.zone === "footer" ? "" : [f.key, f.value].join(" ").trim(),
  );
  const page = receiptPage(clean, platformFact, rejected);
  if (!page) return null;
  const { channel, takeout } = page;
  const purchasePriceCents = rejected ? null : settledAmount(clean, takeout);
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
      : text.startsWith(takeout ? "下单" : "付款")
        ? 3
        : 2;
    if (timestamp.test(text) && rank > timeRank) {
      const value = fields[index].value;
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
    const explicit = merchant.test(key) && contentSlot(fields[index]);
    const item = (dish.test(key) ? value : text).replace(unit, "").trim();
    const counted = unit.test(text) || /^[×xX*¥]\s*\d/.test(next);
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
          !wallet.test(text) &&
          !delivery.test(text) &&
          !receiptHeader.test(text) &&
          !counted &&
          !refund.test(text) &&
          !help.test(text))) &&
      safeLabel(candidate) &&
      (candidate.length >= 4 || /[a-z]/i.test(candidate))
    )
      storeName = candidate;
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
