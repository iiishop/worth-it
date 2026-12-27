import { day, type QuickPreset } from "../domain/model";
import { isPrivateOrderText } from "./orderScreenshotPrivacy";
import type {
  OcrLine,
  OrderScreenshotParseResult,
} from "./orderScreenshotTypes";
import { toFen } from "./shareText";

const delivery = /美团外卖|饿了么/;
const wallet = /^(?:微信支付|支付宝)(?!交易号)/;
const marker = /^(?:支付成功|账单详情|当前状态|商户全称|付款成功)/;
const merchant =
  /^(?:商户全称|商户名称|商家名称|收款商家|收款方|商家|店铺名称|店铺|商户)[:\s]*/;
const business =
  /(?:公司|商行|商店|店|餐厅|食堂|厨房|餐饮|茶饮|饭馆|咖啡|面馆|超市|便利|商场|出行|打车|地铁|公交|交通|出租车|奶茶|汉堡|快餐|小吃|烘焙)(?:\([^()]+\))?$/;
const dish = /^(?:主菜品?|菜品(?:名称)?|商品名称)[:\s]*/;
const paid =
  /^(?:实付(?:款|金额)?|付款金额|支付金额|消费金额|订单实付|支付成功|付款成功)[:\s]*/;
const unpaid =
  /(?:未|待|等待|尚未)(?:支付|付款)|(?:支付|付款|交易|订单)(?:已)?(?:失败|关闭|取消|超时|未完成)|已取消|已关闭/;
const notTotal =
  /优惠|折扣|原价|退款|减免|立减|运费|余额|配送费|订单金额|商品金额|小计/;
const timestamp = /^(?:下单|付款|支付|交易|创建)时间[:\s]*/;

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
): OrderScreenshotParseResult | null {
  const texts = rows.map((row) => row.text);
  const platform = texts.find((t) => delivery.test(t))?.match(delivery)?.[0];
  const app = texts.find((t) => wallet.test(t))?.match(wallet)?.[0];
  if (!platform && !app && !texts.some((t) => marker.test(t))) return null;
  const channel = platform ?? app ?? null;

  const clean = rows.map((row) => (blocked.has(row) ? "" : row.text));
  let storeName: string | null = null,
    name: string | null = null,
    purchaseDate: string | null = null,
    occurredTime: string | undefined;
  // Keep distinct values within each tier. A contradiction at the strongest
  // tier requires confirmation, never a fallback to a lower-ranked price.
  const actual = new Set<number>(),
    labeledAmounts = new Set<number>(),
    standalone = new Set<number>();
  let restricted = false;
  let timeRank = 0;
  for (const [index, text] of clean.entries()) {
    if (blocked.has(rows[index])) restricted = true;
    if (!text) continue;
    const next = clean[index + 1] ?? "";
    const field = (pattern: RegExp) => text.replace(pattern, "").trim() || next;
    const rank = text.startsWith("创建")
      ? 1
      : text.startsWith(platform ? "下单" : "付款")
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
    if (paid.test(text)) {
      const value = field(paid).match(/^[-−]?\s*¥?\s*([\d,.]+)\s*元?$/);
      const cents = toFen(value?.[1]);
      if (cents !== undefined)
        (/^(?:订单)?实付/.test(text) ? actual : labeledAmounts).add(cents);
    } else if (
      !platform &&
      !restricted &&
      !notTotal.test(clean[index - 1] ?? "")
    ) {
      // Takeout item prices and fees can occupy separate, unlabelled rows.
      const value = text.match(/^(?:[-−]\s*¥?|¥)\s*([\d,.]+)\s*元?$/);
      const cents = toFen(value?.[1]);
      if (cents !== undefined) standalone.add(cents);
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
    if (platform && !name) {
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
  const amounts = actual.size
    ? actual
    : labeledAmounts.size
      ? labeledAmounts
      : standalone;
  const purchasePriceCents =
    amounts.size === 1 && !unpaid.test(texts.join("").replace(/\s/g, ""))
      ? [...amounts][0]
      : null;
  const [quickPreset, suggestedTags] = scene(
    [name, storeName].join(" "),
    occurredTime,
    !!platform,
  );
  const confidence =
    [name, purchasePriceCents !== null, purchaseDate, channel].filter(Boolean)
      .length / 4;
  return {
    recognitionMode: "order_screenshot",
    reviewReason: null,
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
