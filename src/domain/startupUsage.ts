import { analyzePool, type BurnPool } from "./burnPool";
import type { ItemRecord } from "./model";
import { daysBetween, plusDays } from "./civil";
import type {
  CostSource,
  CostGap,
  StartupQuery,
  InactiveSource,
} from "./startupCost";

export type PurchaseFact = {
  kind: "consumable" | "instant";
  item: ItemRecord;
  minor: number;
  refundIds: string[];
};
type InstantSource = CostSource & {
  purchaseDate: string;
  amountMinor: number;
  refundIds: string[];
  days30: number;
  days90: number;
};
type UsageSource = CostSource & {
  basisMinor: number;
  days: number;
  openingBasis: "purchase" | "explicit" | "pool";
  sampleIds: string[];
  refundIds: string[];
};

// Keep the existing policy fields for callers. Distance is the maximum
// age in the inclusive 90-day window, never a gap between transactions.
export const instantPolicy = {
  maxDistanceDays: 89,
  recoverySpanDays: 0,
} as const;
export type InstantGap = CostGap & {
  ownerId: string;
  lastRecorded?: string;
  previousRecord?: string;
};
export function instantUsage(
  rows: PurchaseFact[],
  to: string,
  gaps: InstantGap[],
) {
  const owners = new Map<string, PurchaseFact[]>();
  for (const row of rows) {
    const owner = row.item.ownerId;
    const list = owners.get(owner) ?? [];
    list.push(row);
    owners.set(owner, list);
  }
  const sources: InstantSource[] = [];
  for (const list of owners.values()) {
    list.sort((a, b) => a.item.purchaseDate.localeCompare(b.item.purchaseDate));
    const latest = list.at(-1)!.item;
    if (daysBetween(latest.purchaseDate, to) > instantPolicy.maxDistanceDays) {
      gaps.push({
        id: latest.id,
        ownerId: latest.ownerId,
        lastRecorded: latest.purchaseDate,
        reason: "stale",
      });
      continue;
    }
    // The first purchase bounds the estimated span. Quiet days neither
    // prove a lapse nor restart the denominator. Report both divisors.
    const span = daysBetween(list[0].item.purchaseDate, to) + 1;
    const days30 = Math.min(30, span),
      days90 = Math.min(instantPolicy.maxDistanceDays + 1, span);
    for (const { item, minor, refundIds } of list) {
      const age = daysBetween(item.purchaseDate, to);
      if (age > instantPolicy.maxDistanceDays) continue;
      sources.push({
        id: item.id,
        ownerId: item.ownerId,
        reason: "weighted",
        purchaseDate: item.purchaseDate,
        amountMinor: minor,
        refundIds,
        days30,
        days90,
        interval: { from: plusDays(to, 1 - days90), to },
        rawMinor:
          (age < 30 ? (minor * 7) / (10 * days30) : 0) +
          (minor * 3) / (10 * days90),
      });
    }
  }
  return sources;
}

type Sample = {
  id: string;
  days: number;
  minor: number;
  refundIds: string[];
  profile: ConsumableProfile;
};
type ConsumableProfile = {
  ownerId: string;
  categoryId: string;
  title: string;
  identity: string;
  residualSpec: string;
  residualQty: string;
  measures: readonly string[];
  packaging: string | null;
  packagingConflict: boolean;
  refill: boolean;
  brandHint: string | null;
  genericOnly: boolean;
};

const physicalUnits: Readonly<Record<string, readonly [string, number]>> = {
  ml: ["vol", 1],
  毫升: ["vol", 1],
  cc: ["vol", 1],
  l: ["vol", 1000],
  升: ["vol", 1000],
  公升: ["vol", 1000],
  mg: ["mass", 1],
  毫克: ["mass", 1],
  g: ["mass", 1000],
  克: ["mass", 1000],
  kg: ["mass", 1_000_000],
  千克: ["mass", 1_000_000],
  公斤: ["mass", 1_000_000],
  mm: ["len", 1],
  毫米: ["len", 1],
  cm: ["len", 10],
  厘米: ["len", 10],
  公分: ["len", 10],
  m: ["len", 1000],
  米: ["len", 1000],
};
const packagingUnits: Readonly<Record<string, string>> = {
  瓶: "bottle",
  bottle: "bottle",
  bottles: "bottle",
  罐: "can",
  听: "can",
  can: "can",
  cans: "can",
  jar: "can",
  jars: "can",
  桶: "jug",
  盒: "box",
  box: "box",
  boxes: "box",
  包: "pack",
  袋: "pack",
  pack: "pack",
  packs: "pack",
  bag: "pack",
  bags: "pack",
  支: "tube",
  管: "tube",
  tube: "tube",
  tubes: "tube",
  卷: "roll",
  roll: "roll",
  rolls: "roll",
  块: "bar",
  条: "stick",
};
const unitAlt =
  "bottles|bottle|packs|pack|boxes|box|tubes|tube|rolls|roll|units|unit|count|cans|can|jars|jar|bags|bag|pcs|pc|ct|瓶|罐|听|桶|盒|包|袋|支|管|卷|块|条|箱|提|件|套|组|打|个|只|把|份|批";
const pkgAlt =
  "bottles|bottle|packs|pack|boxes|box|tubes|tube|rolls|roll|cans|can|jars|jar|bags|bag|瓶|罐|听|桶|盒|包|袋|支|管|卷|块|条";
const countNum = "(?:\\d+|[一二两双单三四五六七八九十])";
const delimL = "(?:^|[\\s()\\[\\]【】/,，;；|·\\u0000])";
const delimR = "(?=$|[\\s()\\[\\]【】/,，;；|·×*\\u0000])";

// Exclude uppercase "M" from meters so brand tokens like "3M" remain intact.
const physicalRe =
  /(?<![A-Za-z0-9.])(\d+(?:\.\d+)?)\s*(ml|mg|mm|cm|kg|cc|毫升|公升|毫克|千克|公斤|毫米|厘米|公分|升|克|米|l|g|m)(?![a-wy-zA-WY-Z]|x(?!\s*\d))(?:\s*装(?![\p{Script=Han}a-z0-9]))?/giu;
const opaqueUnits: Readonly<Record<string, string>> = {
  floz: "floz",
  oz: "oz",
  盎司: "oz",
  lb: "lb",
  lbs: "lb",
  磅: "lb",
  gal: "gal",
  加仑: "gal",
  pt: "pt",
  qt: "qt",
  inch: "in",
  inches: "in",
  英寸: "in",
  ft: "ft",
  英尺: "ft",
  斤: "斤",
  两: "两",
  ppm: "ppm",
};
const opaqueRe =
  /(?<![a-z0-9.])(\d+(?:\.\d+)?)\s*(fl\.?\s*oz|floz|inches|inch|lbs|oz|lb|gal|pt|qt|ft|ppm|盎司|加仑|英寸|英尺|磅|斤|两)(?![a-wy-z]|x(?!\s*\d))(?:\s*装(?![\p{Script=Han}a-z0-9]))?/gu;
const percentRe = /(?<![a-z0-9.])(\d+(?:\.\d+)?)\s*%/g;
const contentRe =
  /(?<![a-z0-9.])(\d+)\s*(层|抽|张|节|片|粒|颗|枚|贴|根)(?:\s*装(?![\p{Script=Han}a-z0-9]))?/gu;
const refillRe = /(?:补充装|替换装)(?![\p{Script=Han}a-z0-9])|\brefills?\b/gu;
const asciiWord = /[a-z0-9]/;
const suffixMulRe = new RegExp(
  `(?:[×*]|(?<![a-z])x)\\s*(\\d+)\\s*(${unitAlt})?(?:装)?(?![a-z])`,
  "g",
);
const prefixMulRe = new RegExp(
  `(?<![a-z0-9.])(${countNum})\\s*(${unitAlt})?\\s*(?:[×*]|(?<![a-z])x)\\s*(?=\\u0000)`,
  "g",
);
const slashUnitRe = new RegExp(`/\\s*(${unitAlt})(?![a-z])`, "g");
const countPackRe = new RegExp(
  `(?<![a-z0-9.])(${countNum})\\s*(${unitAlt})装(?![\\p{Script=Han}a-z0-9])`,
  "gu",
);
const barePackRe = new RegExp(
  `(${delimL})(${pkgAlt})装(?![\\p{Script=Han}a-z0-9])`,
  "gu",
);
const countUnitRe = new RegExp(
  `(${delimL})(${countNum})\\s*(${unitAlt})${delimR}`,
  "g",
);
const standaloneCountRe = new RegExp(`^${countNum}$`);
const kvPrefixRe =
  /(?:^|[\s,，;；|·/])(?:规格|净含量|含量|容量|重量|包装)\s*[:：]?/g;
const brandStoreRe =
  /^(?:(?:品牌|brand)\s*[:：]?\s*(.+)|(.+?)(?:(?:官方|自营|品牌)*(?:旗舰店|专卖店|官方店|品牌店|直营店)|\s*(?:official|flagship|brand)\s+(?:store|shop)))$/;

function scaleDecimal(raw: string, factor: number): string | null {
  const [whole, frac = ""] = raw.split(".");
  const scaled = BigInt(whole + frac) * BigInt(factor);
  if (scaled === 0n) return null;
  const digits = scaled.toString();
  if (!frac.length) return digits;
  const padded = digits.padStart(frac.length + 1, "0");
  const head = padded.slice(0, -frac.length);
  const tail = padded.slice(-frac.length).replace(/0+$/, "");
  return tail ? `${head}.${tail}` : head;
}
function cleanIdentity(raw: string) {
  return raw
    .replace(/\u0000\s*\+\s*(?=\u0000)/g, " ")
    .replace(/\u0000/g, " ")
    .replace(/[\s()[\]【】{}<>《》「」『』/\\|·•,，;；:：、~～—–\-_*×]+/g, " ")
    .trim()
    .replace(/(?<=[\p{Script=Han}])\s+|\s+(?=[\p{Script=Han}])/gu, "");
}
function parseField(
  raw: string | undefined,
  mode: "name" | "spec" | "quantity",
  measures: Set<string>,
  packagings: Set<string>,
  flags: { refill: boolean },
) {
  if (!raw) return "";
  const recordPkg = (unit?: string) => {
    const family = unit && packagingUnits[unit];
    if (family) packagings.add(family);
  };
  let text = raw.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (mode === "spec") text = text.replace(kvPrefixRe, " ");
  text = text.replace(physicalRe, (match, num: string, unit: string) => {
    if (unit === "M") return match;
    const [dim, factor] = physicalUnits[unit.toLowerCase()];
    const value = scaleDecimal(num, factor);
    if (!value) return match;
    measures.add(`${dim}:${value}`);
    return " \u0000 ";
  });
  text = text.toLowerCase();
  text = text
    .replace(opaqueRe, (match, num: string, unit: string) => {
      const value = scaleDecimal(num, 1);
      if (!value) return match;
      measures.add(`raw:${opaqueUnits[unit.replace(/[.\s]+/g, "")]}:${value}`);
      return " \u0000 ";
    })
    .replace(percentRe, (match, num: string) => {
      const value = scaleDecimal(num, 1);
      if (!value) return match;
      measures.add(`pct:${value}`);
      return " \u0000 ";
    })
    .replace(contentRe, (match, num: string, unit: string) => {
      const value = scaleDecimal(num, 1);
      if (!value) return match;
      measures.add(`cnt:${unit}:${value}`);
      return " \u0000 ";
    })
    .replace(refillRe, () => {
      flags.refill = true;
      return " ";
    });
  text = text
    .replace(suffixMulRe, (_, _n, unit?: string) => {
      recordPkg(unit);
      return " ";
    })
    .replace(prefixMulRe, (_, _n, unit?: string) => {
      recordPkg(unit);
      return " ";
    })
    .replace(slashUnitRe, (_, unit: string) => {
      recordPkg(unit);
      return " ";
    })
    .replace(countPackRe, (_, _n, unit: string) => {
      recordPkg(unit);
      return " ";
    })
    .replace(barePackRe, (_, left: string, unit: string) => {
      recordPkg(unit);
      return `${left} `;
    })
    .replace(countUnitRe, (_, left: string, _n, unit: string) => {
      recordPkg(unit);
      return `${left} `;
    });
  const cleaned = cleanIdentity(text);
  if (mode === "quantity" && standaloneCountRe.test(cleaned)) return "";
  return cleaned;
}
function extractBrandHint(storeName: string | undefined, identity: string) {
  if (!storeName) return null;
  const normalized = storeName.normalize("NFKC").toLowerCase().trim();
  const match = brandStoreRe.exec(normalized);
  if (!match) return null;
  const stem = cleanIdentity(match[1] ?? match[2]);
  if (!stem || identity.includes(stem)) return null;
  return stem;
}
function profileOf(item: ItemRecord): ConsumableProfile {
  const measures = new Set<string>();
  const packagings = new Set<string>();
  const flags = { refill: false };
  // Keep title and residual SKU information separated so explicit reorders
  // check conflicts uniformly across both fields.
  const title = parseField(item.name, "name", measures, packagings, flags);
  const residualSpec = parseField(
    item.skuSpec,
    "spec",
    measures,
    packagings,
    flags,
  );
  const residualQty = parseField(
    item.quantity,
    "quantity",
    measures,
    packagings,
    flags,
  );
  const parts = [title, residualSpec, residualQty].filter(Boolean);
  const identity = cleanIdentity(parts.join(" "));
  const brandHint = extractBrandHint(item.storeName, identity);
  const objectClass = item.objectClass
    ? cleanIdentity(item.objectClass.normalize("NFKC").toLowerCase())
    : null;
  const sortedMeasures = [...measures].sort();
  return {
    ownerId: item.ownerId,
    categoryId: item.categoryId,
    title,
    identity,
    residualSpec,
    residualQty,
    measures: sortedMeasures,
    packaging: packagings.size === 1 ? [...packagings][0] : null,
    packagingConflict: packagings.size > 1,
    refill: flags.refill,
    brandHint,
    genericOnly:
      !identity ||
      (!!objectClass &&
        identity === objectClass &&
        !brandHint &&
        !sortedMeasures.length),
  };
}
function groupKey(p: ConsumableProfile) {
  return JSON.stringify([
    p.ownerId,
    p.categoryId,
    p.identity,
    p.residualSpec,
    p.residualQty,
    p.refill,
    p.brandHint,
  ]);
}
function sameMeasures(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
// Allow additive/reductive title refinements on explicit reorders, but reject
// token substitutions or unrelated title overwrites.
function compatibleTitle(a: string, b: string) {
  if (a === b) return true;
  if (!a || !b) return false;
  const min = Math.min(a.length, b.length);
  let prefix = 0;
  while (prefix < min && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < min - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  )
    suffix++;
  const diffA = a.slice(prefix, a.length - suffix);
  const diffB = b.slice(prefix, b.length - suffix);
  if (diffA && diffB) return false;
  const inserted = diffA || diffB;
  const full = diffA ? a : b;
  const left = prefix > 0 ? full[prefix - 1] : "";
  const right = suffix > 0 ? full[full.length - suffix] : "";
  if (asciiWord.test(left) && asciiWord.test(inserted[0])) return false;
  if (asciiWord.test(right) && asciiWord.test(inserted[inserted.length - 1]))
    return false;
  return true;
}

export function consumableUsage(
  rows: PurchaseFact[],
  to: string,
  opened: Readonly<Record<string, string | null>>,
  gaps: CostGap[],
  inactive: InactiveSource[],
) {
  const byId = new Map(rows.map((r) => [r.item.id, r]));
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    const p = parent.get(id);
    if (!p) return id;
    const root = find(p);
    parent.set(id, root);
    return root;
  };
  const union = (a: string, b: string) => {
    const ra = find(a),
      rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const { item } of rows) {
    if (!item.reorderedFrom) continue;
    const prior = byId.get(item.reorderedFrom);
    if (prior && prior.item.ownerId === item.ownerId)
      union(item.id, prior.item.id);
  }

  const explicitGroups = new Map<string, Sample[]>();
  const identityGroups = new Map<string, Sample[]>();
  const hasSpecByGroup = new Map<string, boolean>();
  const active: {
    row: PurchaseFact;
    from: string;
    profile: ConsumableProfile;
  }[] = [];

  for (const row of rows) {
    const { item, minor, refundIds } = row;
    const from = Object.hasOwn(opened, item.id)
      ? opened[item.id]
      : item.purchaseDate;
    if (from === null || from > to) {
      inactive.push({ kind: "item", id: item.id, ownerId: item.ownerId });
      continue;
    }
    if (
      from < item.purchaseDate ||
      (item.status === "finished" && from > item.finishedDate)
    ) {
      gaps.push({ id: item.id, reason: "invalid_opening" });
      continue;
    }
    const profile = profileOf(item);
    const gKey = groupKey(profile);
    if (profile.measures.length) hasSpecByGroup.set(gKey, true);
    if (item.status === "finished" && item.finishedDate <= to) {
      inactive.push({ kind: "item", id: item.id, ownerId: item.ownerId });
      const sample: Sample = {
        id: item.id,
        minor,
        refundIds,
        days: daysBetween(from, item.finishedDate) + 1,
        profile,
      };
      const root = find(item.id);
      const explicit = explicitGroups.get(root) ?? [];
      explicit.push(sample);
      explicitGroups.set(root, explicit);
      if (!profile.genericOnly && !profile.packagingConflict) {
        const list = identityGroups.get(gKey) ?? [];
        list.push(sample);
        identityGroups.set(gKey, list);
      }
    } else active.push({ row, from, profile });
  }

  return active.map(({ row, from, profile }): UsageSource => {
    const matched = new Map<string, Sample>();
    // A reorder can survive additive title refinements, but not contradict
    // specifications, refill form, brand or substituted title terms.
    for (const s of explicitGroups.get(find(row.item.id)) ?? []) {
      const prior = s.profile;
      if (
        profile.packagingConflict ||
        prior.packagingConflict ||
        profile.refill !== prior.refill ||
        profile.residualSpec !== prior.residualSpec ||
        profile.residualQty !== prior.residualQty ||
        !sameMeasures(profile.measures, prior.measures) ||
        !compatibleTitle(profile.title, prior.title) ||
        profile.brandHint !== prior.brandHint ||
        (profile.packaging &&
          prior.packaging &&
          profile.packaging !== prior.packaging)
      )
        continue;
      matched.set(s.id, s);
    }

    const gKey = groupKey(profile);
    const canMatchByIdentity =
      !profile.genericOnly &&
      !profile.packagingConflict &&
      (profile.measures.length > 0 || !hasSpecByGroup.get(gKey));
    if (canMatchByIdentity) {
      const candidates = (identityGroups.get(gKey) ?? []).filter(
        (s) =>
          sameMeasures(s.profile.measures, profile.measures) &&
          (!profile.packaging ||
            !s.profile.packaging ||
            profile.packaging === s.profile.packaging),
      );
      const distinctPkg = new Set(
        candidates
          .map((s) => s.profile.packaging)
          .filter((p): p is string => p !== null),
      );
      if (profile.packaging || distinctPkg.size <= 1)
        for (const s of candidates) matched.set(s.id, s);
    }

    const samples = [...matched.values()].sort((a, b) =>
      a.id < b.id ? -1 : 1,
    );
    const days = samples.reduce((n, s) => n + s.days, 0) || 30;
    const basisMinor = samples.length
      ? samples.reduce((n, s) => n + s.minor, 0)
      : row.minor;
    if (!samples.length) gaps.push({ id: row.item.id, reason: "no_cycle" });
    return {
      id: row.item.id,
      ownerId: row.item.ownerId,
      interval: { from, to },
      reason: samples.length ? "completed_cycles" : "estimated_30d",
      basisMinor,
      days,
      openingBasis: Object.hasOwn(opened, row.item.id)
        ? "explicit"
        : "purchase",
      sampleIds: samples.map((s) => s.id),
      refundIds: samples.length
        ? samples.flatMap((s) => s.refundIds)
        : row.refundIds,
      rawMinor: basisMinor / days,
    };
  });
}

// Projection of analyzePool on a snapshot truncated to asOfDate.
// Pass the unrounded overall numerator, never primaryDaily.
export type PoolObservation = {
  id: string;
  ownerId: string;
  startDate: string;
  status: "active" | "archived";
  baseCurrency: StartupQuery["baseCurrency"];
  asOfDate: string;
  through: string;
  mode: "pending" | "checkpoint" | "closed";
  needsReview: boolean;
  overall: { primaryConsumed: number; days: number } | null;
};
export function poolUsage(
  pools: PoolObservation[],
  query: StartupQuery,
  gaps: CostGap[],
  inactive: InactiveSource[],
) {
  const sources: UsageSource[] = [];
  for (const p of pools) {
    if (p.status === "archived") {
      if (
        p.baseCurrency === query.baseCurrency &&
        p.asOfDate === query.asOfDate
      )
        inactive.push({ kind: "pool", id: p.id, ownerId: p.ownerId });
      continue;
    }
    if (
      p.asOfDate !== query.asOfDate ||
      p.through > query.asOfDate ||
      p.baseCurrency !== query.baseCurrency ||
      p.needsReview ||
      !p.overall ||
      p.overall.days <= 0
    ) {
      gaps.push({
        id: p.id,
        reason: p.mode === "pending" ? "pending_pool" : "review_pool",
      });
      continue;
    }
    const { days, primaryConsumed: basisMinor } = p.overall;
    sources.push({
      id: "pool:" + p.id,
      ownerId: p.ownerId,
      reason: p.mode,
      interval: { from: p.startDate, to: p.through },
      basisMinor,
      days,
      openingBasis: "pool",
      sampleIds: [],
      refundIds: [],
      rawMinor: basisMinor / days,
    });
  }
  return sources;
}

// A refill closes previous days only. If the latest date contains several
// refills, keep one boundary event so today's other funding cannot look
// like consumption. Explicit checkpoints always retain the full sequence.
export function observePool(pool: BurnPool, asOfDate: string): PoolObservation {
  const checkpoints = pool.checkpoints.filter((r) => r.date <= asOfDate);
  const topUps = pool.topUps
    .filter((r) => r.date <= asOfDate)
    .sort((a, b) => a.date.localeCompare(b.date) || a.sequence - b.sequence);
  const last = topUps.at(-1);
  const through = checkpoints.length
    ? checkpoints
        .map((r) => r.date)
        .sort()
        .at(-1)!
    : (last?.date ?? pool.startDate);
  const firstOnLastDay = topUps.findIndex((r) => r.date === through);
  const input =
    checkpoints.length || firstOnLastDay <= 0
      ? pool
      : { ...pool, topUps: topUps.slice(0, firstOnLastDay + 1) };
  const { mode, overall, needsReview } = analyzePool(input, asOfDate);
  return {
    id: pool.id,
    ownerId: pool.ownerId,
    status: pool.status,
    baseCurrency: pool.baseCurrency,
    startDate: mode === "closed" ? topUps[0].date : pool.startDate,
    asOfDate,
    through,
    mode,
    overall,
    needsReview,
  };
}
