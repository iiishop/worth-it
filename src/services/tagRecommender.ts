import {
  accessoryPrefix,
  imageTags,
  matchTags,
  paymentTaxonomy,
  type PaymentTag,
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

// Match within one field only. Consume the whole accessory (including its
// optional specifications) before trying shorter, standalone clues.
const negativePrefix =
  /(?:并非|非|不是|无(?!线)|没有|未享受|不参加|不支持|不含|不包含|不带|不送|不配|不提供|不享受|不赠送|不包|不适用|不享)\s*|\b(?:no|without|not|non)[ -]+/g;
const transactionPhrases: [RegExp, ...BuiltInTag[]][] = [
  [/^(?:预售|预定款|pre-?order\b)/, "预售"],
  [/^(?:京东\s*)?自营\s*(?:官方旗舰|官旗)店?/, "自营", "官旗"],
  [/^(?:京东\s*|平台\s*|官方\s*)?(?:自营店?|self-operated\b)/, "自营"],
  [/^(?:(?:官方旗舰|官旗)店?|official flagship\b)/, "官旗"],
  [/^(?:二手|second[- ]hand\b|pre-owned\b)/, "二手"],
  [/^(?:平台\s*|官方\s*)?(?:百亿\s*)?(?:补贴|subsidy\b)/, "补贴", "好价"],
  [
    /^(?:平台\s*|官方\s*)?(?:优惠|立减|共减|折扣|满减|特价|好价|discount\b|bargain\b)/,
    "好价",
  ],
  [/^(?:礼物|礼品|送礼|gift\b)/, "礼物"],
  [/^(?:限量|限定版|limited edition\b)/, "限量"],
  [/^(?:联名|collab\b)/, "联名"],
];

function fieldEvidence(
  value: string | null | undefined,
  excluded: Set<BuiltInTag>,
) {
  const text = normalize(value);
  let clean = "",
    end = 0;
  for (const prefix of text.matchAll(negativePrefix)) {
    if (prefix.index < end) continue;
    const start = prefix.index + prefix[0].length;
    const rest = text.slice(start);
    const transaction = transactionPhrases.find(([pattern]) =>
      pattern.test(rest),
    );
    let length: number;
    if (transaction) {
      const [pattern, ...tags] = transaction;
      length = pattern.exec(rest)![0].length;
      for (const tag of tags) excluded.add(tag);
    } else {
      const phrase = accessoryPrefix(rest);
      if (!phrase) continue;
      length = phrase.length;
      const tags = matchTags(phrase);
      for (const tag of tags) excluded.add(tag);
      if (tags.includes("快充") && tags.length === 1) excluded.add("充电器");
    }
    clean += text.slice(end, prefix.index) + " ";
    end = start + length;
  }
  return (clean + text.slice(end)).trim();
}

function evidence(input: TagInput) {
  const excluded = new Set<BuiltInTag>();
  const read = (value?: string | null) => fieldEvidence(value, excluded);
  const product = [input.name, input.skuSpec].map(read).join("\n").trim();
  const store = read(input.storeName);
  const extra = [input.note, ...(input.modelHints ?? [])].map(read).join("\n");
  const flags = input.orderFlags?.map(read).join("\n") ?? "";
  return { product, store, extra, flags, excluded };
}

const maxRoots = 12;
const highConfidenceScore = 75;

// Persist product roots, never notes, vision text or photo labels. Cap the
// per-item fan-out even for unrecognized names or long imported descriptions.
export function affinityKeys(input: TagInput): string[] {
  const { product, excluded } = evidence(input);
  const keys = new Set<string>();
  for (const tag of matchTags(product, excluded)) {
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
  { store, flags }: ReturnType<typeof evidence>,
  add: (tag: BuiltInTag, score: number) => void,
) {
  if (normalize(input.channel) === "闲鱼") add("二手", 80);

  if (store.includes("自营")) add("自营", 75);
  if (store.includes("官方旗舰") || store.includes("官旗")) add("官旗", 75);
  const discount = input.discountCents ?? 0;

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
  // Keep the strongest contribution per source. Duplicated vision, aliases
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
  const clues = evidence(input);
  const { product, store, extra, excluded } = clues;
  const merchant = store.replace(/自营|官方旗舰|官旗/g, " ");
  const text = [product, merchant, extra].join("\n").trim();
  const direct = matchTags(text, excluded);
  for (const tag of direct) {
    add(tag, "keyword", 80);
    for (const related of relatedTags[tag] ?? []) add(related, "keyword", 45);
  }
  // Only explicit product text or independent order facts override exclusions.
  // Related tags, image guesses and repeated history cannot do so.
  for (const tag of direct) excluded.delete(tag);
  orderTags(input, clues, (tag, score) => {
    excluded.delete(tag);
    add(tag, "context", score);
  });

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

  for (const tag of excluded) candidates.delete(tag);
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

// Payment has a distinct context from a product paid for via a wallet.
// Preserve conflicts across fields instead of choosing the first hit.
export function recommendPaymentTags(
  input: Pick<TagInput, "name" | "storeName">,
): PaymentTag[] {
  const { product, store, excluded } = evidence(input);
  const values = [product, store];
  const roots = new Set<BuiltInTag>();
  for (const value of values) {
    for (const root of matchTags(value, excluded)) {
      roots.add(root);
      for (const parent of relatedTags[root] ?? [])
        if (!excluded.has(parent)) roots.add(parent);
    }
  }
  return (Object.keys(paymentTaxonomy) as PaymentTag[]).filter((tag) => {
    const { roots: source, aliases } = paymentTaxonomy[tag];
    return (
      source.some((root) => roots.has(root)) ||
      values.some((value) => aliases.test(value))
    );
  });
}

const categoryTags = [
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
] as const satisfies readonly [string, readonly BuiltInTag[]][];
export function categoryForName(name: string) {
  const tags = new Set(recommendTags({ name }).map((t) => t.tag));
  return categoryTags.find(([, roots]) =>
    roots.some((tag) => tags.has(tag)),
  )?.[0];
}
