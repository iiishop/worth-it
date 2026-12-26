import {
  imageTags,
  matchTags,
  relatedTags,
  type BuiltInTag,
} from "../domain/tagTaxonomy";

export interface TagInput {
  name?: string | null;
  skuSpec?: string | null;
  storeName?: string | null;
  note?: string;
  modelHints?: readonly string[];
  channel?: string | null;
  categoryId?: string;
  suggestedCategoryId?: string | null;
  ownerId?: string;
  purchasePrice?: number;
  purchasePriceCents?: number | null;
  orderFlags?: readonly string[];
  discountCents?: number;
  imageLabels?: readonly { label: string; confidence: number }[];
}

type Reason = "keyword" | "context" | "image" | "history";
export interface TagRecommendation {
  tag: string;
  score: number;
  confidence: "high" | "medium";
  reasons: Reason[];
  autoSelectRecommended: boolean;
}

function normalize(value?: string | null) {
  return (
    value?.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ") ?? ""
  );
}

// Strip only an explicitly excluded badge or accessory, within its own field.
// Keep the original store identity for history lookups.
const excludedClue =
  /(?:非|不是|并非|无|没有|未享受|不参加|不支持|不含|不包含|不带|不送|不配|不提供|不享受|不赠送|不包|不适用|不享)\s*(?:(?:京东|平台|百亿|官方)\s*)?(?:预售|预定款|自营|官方旗舰|官旗|二手|补贴|优惠|立减|共减|折扣|满减|特价|好价|(?:\d+(?:\.\d+)?\s*w\s*)?(?:快充|闪充|充电器|充电头|电源适配器|数据线|充电线|耳机)|pre-?order|charger)|\b(?:no|without|not|non)[ -]+(?:pre-?order|charger|fast charging|discount|subsidy|self-operated)\b/g;

function evidence(value?: string | null) {
  return normalize(value).replace(excludedClue, " ").trim();
}

const maxRoots = 12;
const highConfidenceScore = 75;

// Persist product roots, never notes, OCR text or photo labels. Cap the
// per-item fan-out even for unrecognized names or long imported descriptions.
export function affinityKeys(input: TagInput): string[] {
  const product = [input.name, input.skuSpec].map(evidence).join(" ").trim();
  const keys = new Set<string>();
  for (const tag of matchTags(product)) {
    keys.add("root:" + normalize(tag));
    if (keys.size === maxRoots) break;
  }
  for (const [word] of product.matchAll(/[a-z0-9]+|\p{Script=Han}+/gu)) {
    if (keys.size >= maxRoots) break;
    // Bare wattage must not connect an appliance to a charger of the same power.
    if (/^\d+w$/.test(word) && !keys.has("root:充电器")) continue;
    if (word.length >= 2 && word.length <= 24 && !/^\d+$/.test(word)) {
      keys.add("root:" + word);
    }
  }
  const store = normalize(input.storeName);
  const category = (input.categoryId ?? input.suggestedCategoryId)?.trim();
  const channel = normalize(input.channel);
  if (store) keys.add("store:" + store);
  if (category) keys.add("category:" + category);
  if (channel) keys.add("channel:" + channel);
  return [...keys];
}

function orderTags(
  input: TagInput,
  add: (tag: BuiltInTag, score: number) => void,
) {
  if (normalize(input.channel) === "闲鱼") add("二手", 80);
  const store = evidence(input.storeName);
  if (store.includes("自营")) add("自营", 75);
  if (store.includes("官方旗舰") || store.includes("官旗")) add("官旗", 75);
  const discount = input.discountCents ?? 0;
  const flags = input.orderFlags?.map(evidence).join(" ") ?? "";
  if (/预售|\bpre-?order\b/.test(flags)) add("预售", 75);
  if (flags.includes("补贴")) add("补贴", 65);
  if (
    /补贴|优惠|立减|共减|折扣|满减/.test(flags) ||
    (Number.isSafeInteger(discount) && discount > 0)
  )
    add("好价", 55);

  const owner = input.ownerId?.trim();
  if (owner && owner !== "self") {
    add("礼物", 70);
    if (owner === "partner") add("给TA", 35);
  }
  // ItemRecord and the screenshot parser both store integer fen.
  const price = input.purchasePrice ?? input.purchasePriceCents;
  if (price != null && Number.isSafeInteger(price) && price >= 0) {
    if (price < 5000) add("小物", 30);
    if (price >= 100000) add("大件", 30);
  }
}

export function recommendTags(
  input: TagInput,
  historyStats?: ReadonlyMap<string, number>,
): TagRecommendation[] {
  // Keep the strongest contribution per source. Duplicated OCR, aliases
  // and multiple image labels must not create additional independent votes.
  const candidates = new Map<string, Map<Reason, number>>();
  function add(tag: string, reason: Reason, points: number) {
    let votes = candidates.get(tag);
    if (!votes) {
      votes = new Map();
      candidates.set(tag, votes);
    }
    votes.set(reason, Math.max(points, votes.get(reason) ?? 0));
  }

  // Store badges already provide order context. Don't count them twice.
  const merchant = evidence(input.storeName).replace(
    /自营|官方旗舰|官旗/g,
    " ",
  );
  const text = [
    input.name,
    input.skuSpec,
    merchant,
    input.note,
    ...(input.modelHints ?? []),
  ]
    .map(evidence)
    .join(" ")
    .trim();
  for (const tag of matchTags(text)) {
    add(tag, "keyword", 80);
    for (const related of relatedTags[tag] ?? []) add(related, "keyword", 45);
  }
  orderTags(input, (tag, score) => add(tag, "context", score));

  for (const { label, confidence } of input.imageLabels ?? []) {
    if (!(confidence >= 0.6 && confidence <= 1)) continue;
    const key = normalize(label);
    const match = imageTags.find(([pattern]) => pattern.test(key));
    if (!match) continue;
    const [, direct, ...related] = match;
    add(direct, "image", Math.round(85 * confidence));
    for (const tag of related) add(tag, "image", Math.round(25 * confidence));
  }

  // Frequencies are aggregated by the data layer for affinityKeys(input).
  // Diminishing returns let frequent personal tags compete with exact matches.
  for (const [tag, count] of historyStats ?? []) {
    if (Number.isSafeInteger(count) && count > 0 && tag.trim())
      add(
        tag,
        "history",
        Math.min(110, 35 + Math.round(20 * Math.log2(count))),
      );
  }

  const ranked = Array.from(candidates, ([tag, votes]) => ({
    tag,
    score: [...votes.values()].reduce((sum, n) => sum + n, 0),
    reasons: [...votes.keys()],
  }));
  ranked.sort(
    (a, b) =>
      b.score - a.score || Number(a.tag > b.tag) - Number(a.tag < b.tag),
  );
  return ranked.slice(0, 6).map((item, i) => ({
    ...item,
    confidence: item.score >= highConfidenceScore ? "high" : "medium",
    autoSelectRecommended: i < 2 && item.score >= highConfidenceScore,
  }));
}
