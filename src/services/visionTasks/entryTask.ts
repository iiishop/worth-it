import { z } from "zod";
import { day } from "../../domain/civil";
import { currency } from "../../domain/currency";
import { categoryForName, recommendPaymentTags } from "../tagRecommender";
import { safeRegion } from "../vision/crop";
import { region, type VisionTask } from "../vision/types";
import { amountField, minorUnits, safeText, textField } from "./fields";
import { paymentHintSchema } from "./paymentHint";

const item = z.object({
  name: textField,
  skuSpec: textField,
  paidAmount: amountField.optional().catch(null),
  imageRegion: region.nullish().catch(null),
  titleTruncated: z.boolean().nullish().catch(null),
});
const schema = z.object({
  kind: z.enum(["order", "payment", "takeout", "photo"]),
  items: z.array(item).max(100),
  channel: textField,
  storeName: textField,
  currency: currency.nullish().catch(null),
  paidAmount: amountField.optional().catch(null),
  paidDate: day.nullish().catch(null),
  orderDate: day.nullish().catch(null),
  occurredTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullish()
    .catch(null),
  quickPreset: z
    .enum([
      "breakfast",
      "lunch",
      "dinner",
      "coffee",
      "snack",
      "daily",
      "transport",
      "other",
    ])
    .nullish()
    .catch(null),
  paymentHint: paymentHintSchema.nullish().catch(null),
  sensitiveRegions: z.array(region).max(100).nullish().catch(null),
});

function parseOutput(raw: z.infer<typeof schema>) {
  const photo = raw.kind === "photo";
  const instant = raw.kind === "payment" || raw.kind === "takeout";
  const storeName = photo ? null : safeText(raw.storeName);
  const priceCurrency = photo ? undefined : (raw.currency ?? undefined);
  const total = minorUnits(raw.paidAmount, priceCurrency);
  const multi = !instant && raw.items.length > 1;
  const protectedAreas = raw.sensitiveRegions?.filter((b) => b !== null) ?? [];
  const complete = protectedAreas.length === raw.sensitiveRegions?.length;
  // A meal or wallet receipt is one expense, even with multiple line items.
  const rows = instant || !raw.items.length ? [raw.items[0]] : raw.items;
  const candidates = rows.map((row) => {
    const name = safeText(row?.name) ?? (instant ? storeName : null);
    const skuSpec = instant ? null : safeText(row?.skuSpec);
    const lineAmount = minorUnits(row?.paidAmount, priceCurrency);
    const box = row?.imageRegion;
    return {
      name,
      skuSpec,
      titleTruncated: row?.titleTruncated === true,
      suggestedCategoryId: instant
        ? null
        : (categoryForName([name, skuSpec].join(" ")) ?? null),
      purchasePriceCents: multi
        ? lineAmount
        : (total ?? (instant ? null : lineAmount)),
      imageRegion:
        !instant && complete && box && safeRegion(box, protectedAreas)
          ? box
          : null,
    };
  });
  // Conflicting line amounts must never silently inflate a purchase.
  if (multi && total !== null) {
    const known = candidates.reduce(
      (sum, c) => sum + (c.purchasePriceCents ?? 0),
      0,
    );
    if (known > total) {
      for (const candidate of candidates) candidate.purchasePriceCents = null;
    }
  }
  const first = candidates[0];
  return {
    ...first,
    candidates,
    selectedCandidateIndex: 0,
    recognitionMode: photo
      ? ("product_photo" as const)
      : ("order_screenshot" as const),
    itemKind: instant ? ("instant" as const) : undefined,
    reviewReason: multi
      ? ("products" as const)
      : instant && total === null
        ? ("payment" as const)
        : null,
    orderTotalCents: multi ? (total ?? undefined) : undefined,
    channel: photo ? null : safeText(raw.channel),
    storeName,
    priceCurrency,
    purchaseDate: photo ? null : (raw.paidDate ?? raw.orderDate ?? null),
    occurredTime: photo ? undefined : (raw.occurredTime ?? undefined),
    quickPreset: instant ? (raw.quickPreset ?? undefined) : undefined,
    suggestedTags: instant
      ? recommendPaymentTags({ name: first.name, storeName })
      : undefined,
    paymentHint: photo ? null : (raw.paymentHint ?? null),
    sensitiveRegions: protectedAreas,
  };
}

export type EntryResult = ReturnType<typeof parseOutput>;
export function selectEntry(result: EntryResult, index: number): EntryResult {
  const candidate = result.candidates[index];
  if (!candidate) throw new RangeError("Invalid selection");
  return { ...result, ...candidate, selectedCandidateIndex: index };
}

export const entryTask: VisionTask<EntryResult, z.infer<typeof schema>> = {
  id: "entry",
  regionMode: "optional",
  outputSchema: schema,
  parseOutput,
  instruction: `识别本笔订单 order、付款凭证 payment、外卖 takeout 或实物照片 photo。不判断支付状态。仅取本笔，不含推荐和相邻交易。实物只提取物品信息。
items 每件一项，保留商品名、规格、标题是否截断。imageRegion 只紧贴该件商品图，不含周边文字，定位不清填 null。sensitiveRegions 列出全部个人信息、地址、单号、支付信息和条码所在区域，确认无则 []，不输出其原文。
channel 为购买渠道，storeName 为商户，paidDate 为付款日，orderDate 为下单日，日期 YYYY-MM-DD，occurredTime 为对应时刻 HH:mm。付款和外卖按一笔消费提取，可给出场景 quickPreset。
currency 为图中明确的 ISO 币种。金额均用主币单位十进制字符串。顶层 paidAmount 为整笔最终实付或成交价，已含优惠，不再扣减。每项 paidAmount 仅填可明确归属该商品的实际成交金额，不复制合计、不自行分摊，不取标价或优惠金额。
paymentHint 只在唯一明确的实际出资工具时给出银行卡类型及四位尾号，或电子钱包余额名称。支付通道不代表出资账户。所有不明或冲突字段填 null。`,
};
