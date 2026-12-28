import { defaultSelection } from "./flowDraft";
import { screenshotPrice } from "../services/screenshotPrice";
import { recommendItemKind } from "../domain/itemKind";
import { objectClass } from "../data/categoryStats";
import type { Library } from "../data/library";
import { initializePrice, priceFields } from "../services/priceTracker";
import { historyForItem } from "../domain/priceHistory";
import { day, isDurable, sameItem, type ItemRecord } from "../domain/model";
import {
  convert,
  decimal,
  resaleLock,
  formatCurrency,
  type Currency,
} from "../domain/currency";
import {
  extractShare,
  type LinkResult,
  type ShareHints,
} from "../services/linkParser";
import { publicUrl, parseAmount } from "../services/shareText";

export const statuses = {
  active: "服役中",
  sold: "已出闲置",
  retired: "已退役",
  finished: "已用完",
};
export function endDate(item: ItemRecord) {
  return item.status === "active"
    ? undefined
    : item.status === "sold"
      ? item.soldDate
      : item.status === "finished"
        ? item.finishedDate
        : item.retiredDate;
}
const amount = (n?: number, currency: Currency = "CNY") =>
  n === undefined ? "" : formatCurrency(n, currency);
export function startDraft(
  today: string,
  base?: ItemRecord,
  category = "other",
  initialKind: ItemRecord["itemKind"] = "durable",
  baseCurrency: ItemRecord["baseCurrency"] = base?.baseCurrency ?? "CNY",
) {
  const currency = base?.currency ?? baseCurrency;
  return {
    base,
    potBalanceId: base?.isReceivedGift ? undefined : base?.potBalanceId,
    resalePotId: base?.status === "sold" ? base.resalePotId : undefined,
    paymentChoices: {} as Record<string, string | null>,
    baseCurrency,
    currency,
    manualRate: undefined as string | undefined,
    resaleCurrency:
      base?.status === "sold"
        ? (base.resaleCurrency ?? base.currency)
        : undefined,
    manualSale: undefined as string | undefined,
    selection: defaultSelection,
    initialKind,
    kind: base?.itemKind ?? initialKind,
    gift: base?.isReceivedGift ?? false,
    from: base?.giftFrom ?? "",
    quantity: base?.quantity ?? "",
    scene: base?.quickPreset,
    time: base?.occurredTime ?? "",
    settlements: {} as Partial<
      Record<
        ItemRecord["itemKind"],
        { status: ItemRecord["status"]; end: string }
      >
    >,
    ownerId: base?.ownerId ?? "self",
    tags: base?.tags ?? [],
    scan: undefined as Scan | undefined,
    initial: {
      date: today,
      category,
      channel: "其他",
      paid: "",
      name: "",
      storeName: "",
      image: "",
    },
    id: base?.id ?? crypto.randomUUID(),
    name: base?.name ?? "",
    storeName: base?.storeName ?? "",
    category: base?.categoryId ?? category,
    channel: base?.channel ?? "其他",
    paid: amount(base?.purchasePrice, currency),
    date: base?.purchaseDate ?? today,
    current: amount(base?.currentPrice, currency),
    stamp: base?.currentPriceUpdatedAt,
    url: base?.sourceUrl ?? "",
    // The input can be incomplete. Only this source owns the current metadata.
    source: {
      url: base?.sourceUrl ?? "",
      confirmed: !!(
        base?.sourceUrl ||
        base?.currentPrice != null ||
        base?.imageDataUrl
      ),
    },
    image: base?.imageDataUrl ?? "",
    note: base?.note ?? "",
    status: base?.status ?? "active",
    end: (base && endDate(base)) || today,
    refundRate: "",
    refund: amount(
      base?.status === "sold" ? base.resalePrice : undefined,
      base?.status === "sold" ? (base.resaleCurrency ?? currency) : currency,
    ),
    unknown: base?.status === "sold" && base.resalePrice === undefined,
    manual: new Set<string>(),
    share: "",
    request: 0,
    hints: undefined as ShareHints | LinkResult | undefined,
  };
}
export type Draft = ReturnType<typeof startDraft>;
// Cash entries carry only the shared fields. A kind switch caches settlements
// separately, so inspect inactive kinds as well as the visible one.
export function hasItemContent(d: Draft) {
  return Boolean(
    d.name ||
    d.storeName ||
    d.share ||
    d.scan ||
    d.image ||
    d.url ||
    d.current ||
    d.scene ||
    d.time ||
    d.gift ||
    d.from ||
    d.quantity ||
    d.status !== "active" ||
    d.refund ||
    d.refundRate ||
    d.unknown ||
    d.end !== d.initial.date ||
    Object.entries(d.settlements).some(
      ([kind, s]) =>
        kind !== d.kind && (s.status !== "active" || s.end !== d.initial.date),
    ) ||
    d.category !== d.initial.category ||
    d.channel !== d.initial.channel,
  );
}
export function edit(d: Draft, patch: Partial<Draft>): Draft {
  if (patch.gift)
    patch = { ...patch, potBalanceId: undefined, paymentChoices: {} };
  if (patch.currency && patch.currency !== d.currency) {
    patch = {
      manualRate: undefined,
      ...(!d.resaleCurrency
        ? { manualSale: undefined, resalePotId: undefined }
        : {}),
      potBalanceId: undefined,
      ...patch,
    };
  }
  if (
    patch.resaleCurrency &&
    patch.resaleCurrency !== (d.resaleCurrency ?? d.currency)
  )
    patch = { manualSale: undefined, resalePotId: undefined, ...patch };
  if (patch.kind && patch.kind !== d.kind) {
    patch = {
      status: "active",
      end: d.initial.date,
      ...d.settlements[patch.kind],
      ...patch,
      settlements: {
        ...d.settlements,
        [d.kind]: { status: d.status, end: d.end },
      },
    };
  }
  return {
    ...d,
    ...(patch.current !== undefined ? { stamp: undefined } : {}),
    ...(patch.url !== undefined ? { share: "", hints: undefined } : {}),
    ...patch,
    ...(d.scan && patch.storeName !== undefined
      ? { scan: { ...d.scan, storeName: patch.storeName.trim() || undefined } }
      : {}),
    manual: new Set([...d.manual, ...Object.keys(patch)]),
  };
}

// Keep manual input, but never relabel an imported price as another currency.
export function selectCurrency(d: Draft, currency: Currency): Draft {
  if (d.base || d.currency === currency) return d;
  const next = edit(d, { currency });
  next.hints = d.share ? extractShare(d.share) : undefined;
  if (!d.manual.has("current")) {
    next.current = "";
    next.stamp = undefined;
  }
  if (d.scan) {
    const { paid, ...fields } = d.scan.fields;
    if (!d.manual.has("paid") && paid === d.paid) next.paid = "";
    next.scan = {
      ...d.scan,
      fields,
      orderTotalCents: undefined,
      applied: d.scan.applied.filter((key) => key !== "paid"),
    };
  }
  return next;
}

// Intermediate typing never switches the source or makes a pending result valid.
export function previewShare(d: Draft, request: number, share: string): Draft {
  return {
    ...d,
    request,
    share,
    hints: share ? extractShare(share) : undefined,
  };
}

export function needsSourceChoice(d: Draft) {
  const candidate = d.hints?.sourceUrl;
  return (
    !!candidate &&
    (candidate !== d.source.url || d.url !== d.source.url) &&
    (d.source.confirmed || d.manual.has("url"))
  );
}

// Called only on adoption, automatic replacement of an unconfirmed suggestion,
// or projection of a valid final URL for submission. Never mutates the input.
function switchSource(
  d: Draft,
  url: string,
  mode: "auto" | "adopt" | "submit",
): Draft {
  const confirmed = mode !== "auto";
  if (url === d.source.url) return { ...d, url, source: { url, confirmed } };
  const next = { ...d, url, source: { url, confirmed } };
  if (!d.manual.has("current")) {
    next.current = "";
    next.stamp = undefined;
  }
  if (!d.manual.has("image") && !d.image.startsWith("data:")) next.image = "";
  if (
    mode !== "submit" &&
    !d.base &&
    !d.scan?.fields.name &&
    !d.manual.has("name")
  )
    next.name = "";
  if (
    mode !== "submit" &&
    !d.base &&
    !d.scan?.fields.channel &&
    !d.manual.has("channel")
  )
    next.channel = "其他";
  return next;
}

function fillEmpty(d: Draft): Draft {
  const hints = d.hints;
  if (!hints?.sourceUrl || hints.sourceUrl !== d.source.url) return d;
  const next = { ...d };
  if (!d.manual.has("name") && !d.name) next.name = hints.title ?? "";
  if (!d.manual.has("channel") && !d.base && d.channel === "其他")
    next.channel = hints.channel;
  if ("status" in hints && hints.status === "success") {
    if (
      !d.manual.has("current") &&
      !d.current &&
      hints.currentPrice !== undefined
    ) {
      next.current = amount(hints.currentPrice, d.currency);
      next.stamp = Date.now();
    }
    if (!d.manual.has("image") && !d.image && hints.imageUrl)
      next.image = hints.imageUrl;
  }
  return next;
}

export function recognize(
  d: Draft,
  request: number,
  share: string,
  result?: LinkResult,
): Draft {
  if (result && (request !== d.request || share !== d.share)) return d;
  const preview = previewShare(d, request, share);
  const url = preview.hints?.sourceUrl;
  if (!url) return preview;
  if (result?.sourceUrl && result.sourceUrl !== url) return d;
  if (result && result.priceCurrency !== d.currency)
    result = { ...result, currentPrice: undefined };
  const next = result
    ? { ...preview, hints: { ...result, sourceUrl: url } }
    : preview;
  if (needsSourceChoice(next)) return next;
  return fillEmpty(
    url === d.source.url ? next : switchSource(next, url, "auto"),
  );
}

export function adoptSource(d: Draft) {
  const url = d.hints?.sourceUrl;
  if (!url) return d;
  return fillEmpty(switchSource(d, url, "adopt"));
}

export function changesSource(d: Draft) {
  return d.url !== d.source.url && (!d.url || !!publicUrl(d.url));
}

export function locks(d: Draft) {
  const old = d.base;
  const purchase =
    old?.currency === d.currency && old.purchaseDate === d.date
      ? old
      : undefined;
  const sale =
    old?.status === "sold" &&
    old.resalePrice !== undefined &&
    old.soldDate === d.end &&
    (old.resaleCurrency ?? old.currency) === (d.resaleCurrency ?? d.currency)
      ? old
      : undefined;
  return { purchase, sale };
}
export function converted(
  value: number | undefined,
  currency: Currency,
  baseCurrency: Currency,
  rate?: string,
) {
  if (value === undefined || !rate) return;
  try {
    return convert(value, { currency, baseCurrency, fxRateToBase: rate });
  } catch {
    return;
  }
}
// A v5 row without a resale amount cannot retain its independent FX rate.
export function needsRefundRate(d: Draft) {
  return (
    d.status === "sold" &&
    !d.unknown &&
    d.base?.status === "sold" &&
    (d.resaleCurrency ?? d.currency) === d.base.resaleCurrency &&
    !resaleLock(d.base)
  );
}

// The v5 resale field is numeric. Don't silently round a manually entered rate.
function parseRefundRate(text: string) {
  const input = text.trim();
  if (!decimal.safeParse(input).success) return;
  const rate = Number(input);
  const normalized = input.includes(".")
    ? input.replace(/0+$/, "").replace(/\.$/, "")
    : input;
  return String(rate) === normalized ? rate : undefined;
}

export function validate(
  draft: Draft,
  today: string,
  quotes: { purchase?: string; sale?: string } = {},
) {
  const durable = draft.kind === "durable",
    instant = draft.kind === "instant";
  const d =
    durable && changesSource(draft)
      ? switchSource(draft, draft.url, "submit")
      : draft;
  const errors: Record<string, string> = {};
  const moneyError = (unit: Currency) =>
    unit === "JPY"
      ? "请填写范围内的非负整数日元"
      : "请填写非负金额，最多两位小数且不超出范围";
  const currency = d.currency;
  const resaleCurrency = d.resaleCurrency ?? currency;
  const existing = locks(d);
  const rate =
    currency === d.baseCurrency
      ? "1"
      : (d.manualRate ?? existing.purchase?.fxRateToBase ?? quotes.purchase);
  if (!rate) errors.currency = "请等待汇率更新";
  const restoring = needsRefundRate(d);
  const restored = restoring ? parseRefundRate(d.refundRate) : undefined;
  if (restoring && !restored) errors.refundRate = "请填写有效的售出汇率";
  const saleRate = restoring
    ? restored?.toString()
    : resaleCurrency === d.baseCurrency
      ? "1"
      : (d.manualSale ??
        (existing.sale && resaleLock(existing.sale)?.fxRateToBase) ??
        quotes.sale);

  const price = durable && d.gift ? 0 : parseAmount(d.paid, currency),
    current = durable ? parseAmount(d.current, currency) : undefined,
    refund = parseAmount(d.refund, resaleCurrency);
  if (
    price !== undefined &&
    converted(price, currency, d.baseCurrency, rate) === undefined
  )
    errors.paid = "请检查本笔汇率与折算金额";
  if (
    d.status === "sold" &&
    !d.unknown &&
    !errors.refundRate &&
    refund !== undefined &&
    (!saleRate ||
      !decimal.safeParse(String(Number(saleRate))).success ||
      converted(
        refund,
        resaleCurrency,
        d.baseCurrency,
        String(Number(saleRate)),
      ) === undefined)
  )
    errors.refund = saleRate ? "折算金额超出范围" : "请检查回血汇率与折算金额";
  if (instant && d.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(d.time))
    errors.time = "请填写有效时间";
  if (instant && d.date > today) errors.date = "不能晚于今天";
  if (!d.name.trim()) errors.name = "请填写物品名称";
  if (
    price === undefined ||
    (currency === "JPY" && d.paid.includes(".") && !(durable && d.gift))
  )
    errors.paid = moneyError(currency);
  if (!day.safeParse(d.date).success) errors.date = "请填写有效购买日期";
  if (d.status !== "active") {
    if (
      d.status === "sold" &&
      !d.unknown &&
      (refund === undefined ||
        (resaleCurrency === "JPY" && d.refund.includes(".")))
    )
      errors.refund = moneyError(resaleCurrency);
    if (!day.safeParse(d.end).success || d.end < d.date || d.end > today)
      errors.end = "结束日须在购入日至今天之间";
  }
  if (
    durable &&
    d.current &&
    (current === undefined ||
      (currency === "JPY" && d.current.includes(".")) ||
      converted(current, currency, d.baseCurrency, rate) === undefined)
  )
    errors.current = moneyError(currency);
  if (durable && d.url && !publicUrl(d.url))
    errors.url = "请填写有效的公开商品链接";
  const now = Math.max(Date.now(), (d.base?.updatedAt ?? 0) + 1);
  const item: ItemRecord = {
    currency,
    fxRateToBase: rate ?? "",
    priorRates: existing.purchase?.priorRates,
    baseCurrency: d.base?.baseCurrency ?? d.baseCurrency,
    itemKind: d.kind,
    potBalanceId: durable && d.gift ? undefined : d.potBalanceId,
    isReceivedGift: durable && d.gift,
    giftFrom: durable && d.gift ? d.from.trim() || undefined : undefined,
    quantity:
      d.kind === "consumable" ? d.quantity.trim() || undefined : undefined,
    reorderedFrom: d.kind === "consumable" ? d.base?.reorderedFrom : undefined,
    quickPreset: instant ? (d.scene ?? "other") : undefined,
    occurredTime: instant ? d.time || undefined : undefined,
    id: d.id,
    ownerId: d.ownerId,
    tags: d.tags,
    objectClass: d.base ? d.base.objectClass : d.scan && objectClass(d.scan),
    storeName: d.storeName.trim() || undefined,
    skuSpec: d.base ? d.base.skuSpec : d.scan?.skuSpec,
    name: d.name.trim(),
    categoryId: d.category,
    channel: d.channel,
    purchaseDate: d.date,
    purchasePrice: price ?? 0,
    sourceUrl: durable ? d.url || undefined : undefined,
    imageDataUrl: instant ? undefined : d.image || undefined,
    note: d.note || undefined,
    currentPrice: current,
    currentPriceUpdatedAt:
      current === undefined
        ? undefined
        : d.manual.has("current")
          ? now
          : d.stamp,
    createdAt: d.base?.createdAt ?? now,
    updatedAt: now,
    ...(d.status === "sold"
      ? {
          status: "sold",
          soldDate: d.end,
          resalePrice: d.unknown ? undefined : refund,
          resaleCurrency: d.resaleCurrency,
          resalePotId: d.unknown ? undefined : d.resalePotId,
          priorResaleRates: d.unknown
            ? undefined
            : existing.sale?.priorResaleRates,
          resaleFxRateToBase: d.unknown
            ? undefined
            : existing.sale &&
                !d.manualSale &&
                existing.sale.currency === currency &&
                existing.sale.fxRateToBase === rate
              ? existing.sale.resaleFxRateToBase
              : Number(saleRate),
        }
      : d.status === "retired"
        ? { status: "retired", retiredDate: d.end }
        : d.status === "finished"
          ? { status: "finished", finishedDate: d.end }
          : { status: "active" }),
  };
  if (isDurable(item) && !errors.date && !errors.current && !errors.paid) {
    const base = d.base;
    if (base && base.currency === currency) {
      if (item.sourceUrl === base.sourceUrl)
        item.lastPriceAutoCheckAt = base.lastPriceAutoCheckAt;
      // A backup may have been recorded in another time zone. A name or
      // status edit must not rebucket its days under the current zone.
      if (base.priceHistory?.length || base.currentPrice !== undefined) {
        item.priceHistory = base.priceHistory?.length
          ? base.priceHistory
          : historyForItem(base);
        if (
          base.purchaseDate !== item.purchaseDate ||
          base.purchasePrice !== item.purchasePrice
        )
          item.priceHistory = historyForItem(item);
      }
    }
    if (
      current !== undefined &&
      (!base ||
        d.manual.has("current") ||
        current !== base.currentPrice ||
        d.stamp !== base.currentPriceUpdatedAt)
    ) {
      if (!d.manual.has("current") && d.stamp !== undefined && item.sourceUrl)
        Object.assign(item, initializePrice(item, d.stamp));
      else
        Object.assign(
          item,
          priceFields(
            { ...item, currentPrice: undefined },
            current,
            "manual",
            now,
          ),
        );
    }
  }
  return {
    item,
    errors,
    preview:
      !errors.currency &&
      !errors.refundRate &&
      !errors.paid &&
      !errors.date &&
      !errors.end &&
      !errors.refund,
  };
}

export class Conflict extends Error {}
// Compare inside the write transaction so a delayed refresh or stale editor cannot resurrect a row.
export function commit(
  db: Library,
  before: ItemRecord | undefined,
  after: ItemRecord | undefined,
) {
  return db.transaction("rw", db.itemWriteTables, async () => {
    const id = (before ?? after)!.id;
    const stored = await db.items.get(id);
    if (
      !sameItem(stored, before) ||
      (after && after.baseCurrency !== (await db.preferences()).baseCurrency)
    )
      throw new Conflict();
    if (after) return db.saveItem(after);
    await db.removeItem(id);
  });
}
type ScanKey =
  "storeName" | "name" | "paid" | "date" | "category" | "channel" | "image";
type Scan = {
  paymentCandidates?: string[];
  orderTotalCents?: number;
  payment?: boolean;
  suggestedTags?: string[];
  fields: Partial<Record<ScanKey, string>>;
  applied: ScanKey[];
  storeName?: string;
  skuSpec?: string;
  imageLabels: import("../services/orderScreenshotTypes").ImageLabel[];
  modelHints: string[];
  truncated: boolean;
  photo: boolean;
};
export function clearScan(d: Draft): Draft {
  const next = { ...d, scan: undefined };
  for (const key of d.scan?.applied ?? []) {
    if (!d.manual.has(key) && d[key] === d.scan?.fields[key])
      next[key] = d.initial[key];
  }
  if (d.scan && !d.base) {
    if (!d.manual.has("kind") && d.status === "active" && !d.gift)
      next.kind = d.initialKind;
    if (!d.manual.has("time")) next.time = "";
    if (!d.manual.has("scene")) next.scene = undefined;
  }
  return next;
}

export function applyScan(
  d: Draft,
  result: import("../services/orderScreenshotTypes").OrderScreenshotParseResult,
  image?: string,
  priceMinor = screenshotPrice(result, d.currency),
): Draft {
  const fields: Scan["fields"] = {};
  if (result.name) fields.name = result.name;
  if (result.storeName) fields.storeName = result.storeName;
  const currency = d.currency;
  if (priceMinor !== null && result.priceCurrency === currency)
    fields.paid = amount(priceMinor, currency);
  if (result.purchaseDate) fields.date = result.purchaseDate;
  if (result.channel) fields.channel = result.channel;
  if (result.suggestedCategoryId && result.suggestedCategoryId !== "other")
    fields.category = result.suggestedCategoryId;
  if (image) fields.image = image;
  const next = clearScan(d);
  const applied: ScanKey[] = [];
  for (const key of Object.keys(fields) as ScanKey[]) {
    if (
      (key !== "image" &&
        result.recognitionMode === "product_photo" &&
        result.confidence < 0.8) ||
      d.manual.has(key) ||
      d.base ||
      next[key] !== d.initial[key] ||
      (key === "category" && next.category !== "other")
    )
      continue;
    next[key] = fields[key]!;
    applied.push(key);
  }
  if (!next.base) {
    if (!next.manual.has("kind") && next.status === "active" && !next.gift) {
      next.kind =
        result.itemKind ??
        recommendItemKind({
          ...result,
          categoryId: result.suggestedCategoryId,
        });
    }
    if (!next.manual.has("time")) next.time = result.occurredTime ?? "";
    if (!next.manual.has("scene")) next.scene = result.quickPreset;
  }
  next.scan = {
    orderTotalCents:
      currency === "CNY" && result.priceCurrency === currency
        ? result.orderTotalCents
        : undefined,
    paymentCandidates: result.paymentCandidates,
    payment: !!result.itemKind,
    suggestedTags: result.suggestedTags,
    fields,
    applied,
    storeName: next.storeName.trim() || undefined,
    skuSpec: result.skuSpec ?? undefined,
    imageLabels: result.imageLabels,
    modelHints: result.modelHints,
    truncated: result.titleTruncated,
    photo: result.recognitionMode === "product_photo",
  };
  return next;
}

type ScanResult =
  import("../services/orderScreenshotTypes").OrderScreenshotParseResult;
type ScanCandidate = import("../services/orderScreenshotTypes").OrderCandidate;

// A product can share the order date, but never inherit its total or a
// neighbouring item's price, currency, review or thumbnail.
export function scanChoice(
  result: ScanResult,
  item: ScanCandidate,
): ScanResult {
  return {
    ...result,
    ...item,
    name: item.name,
    priceCurrency: item.priceCurrency,
    purchaseDate: item.purchaseDate ?? result.purchaseDate,
    occurredTime: item.occurredTime ?? result.occurredTime,
    evidence: item.evidence,
    fieldReviews: item.fieldReviews,
    skuSpec: item.skuSpec ?? null,
    reviewReason: item.purchasePriceCents === null ? "payment" : null,
    thumbnailCropBox: null,
    reviewCropBox: undefined,
    orderTotalCents: undefined,
    titleTruncated: false,
    modelHints: [],
    suggestedCategoryId: null,
  };
}

export function confirmScanPrice(d: Draft, result: ScanResult): Draft {
  if (
    d.base ||
    d.manual.has("paid") ||
    !d.scan ||
    result.purchasePriceCents === null ||
    result.fieldReviews?.some((r) => r.field === "purchasePriceCents") ||
    (result.priceCurrency && result.priceCurrency !== d.currency)
  )
    return d;
  const value = screenshotPrice(
    { ...result, priceCurrency: d.currency },
    d.currency,
  );
  if (value === null) return d;
  const paid = amount(value, d.currency);
  return {
    ...d,
    paid,
    scan: {
      ...d.scan,
      fields: { ...d.scan.fields, paid },
      applied: [...new Set<ScanKey>([...d.scan.applied, "paid"])],
    },
  };
}
