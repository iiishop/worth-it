import type { Library } from "../data/library";
import { day, type ItemRecord } from "../domain/model";
import { formatMoney } from "../domain/cost";
import {
  extractShare,
  type LinkResult,
  type ShareHints,
} from "../services/linkParser";
import { publicUrl, toFen } from "../services/shareText";

export const statuses = {
  active: "服役中",
  sold: "已出闲置",
  retired: "已退役",
};
export function endDate(item: ItemRecord) {
  return item.status === "active"
    ? undefined
    : item.status === "sold"
      ? item.soldDate
      : item.retiredDate;
}
const amount = (n?: number) => (n === undefined ? "" : formatMoney(n));
export function startDraft(
  today: string,
  base?: ItemRecord,
  category = "other",
) {
  return {
    base,
    id: base?.id ?? crypto.randomUUID(),
    name: base?.name ?? "",
    category: base?.categoryId ?? category,
    channel: base?.channel ?? "其他",
    paid: amount(base?.purchasePrice),
    date: base?.purchaseDate ?? today,
    current: amount(base?.currentPrice),
    stamp: base?.currentPriceUpdatedAt,
    url: base?.sourceUrl ?? "",
    image: base?.imageDataUrl ?? "",
    note: base?.note ?? "",
    status: base?.status ?? "active",
    end: (base && endDate(base)) || today,
    refund: amount(base?.status === "sold" ? base.resalePrice : undefined),
    unknown: base?.status === "sold" && base.resalePrice === undefined,
    manual: new Set<string>(),
    share: "",
    request: 0,
    hints: undefined as ShareHints | LinkResult | undefined,
  };
}
export type Draft = ReturnType<typeof startDraft>;
export function edit(d: Draft, patch: Partial<Draft>): Draft {
  const changed =
    patch.url !== undefined && d.url !== patch.url && (!!d.url || !!d.base);
  return {
    ...d,
    ...(changed && !d.manual.has("current")
      ? { current: "", stamp: undefined }
      : {}),
    ...(changed && !d.manual.has("image") && !d.image.startsWith("data:")
      ? { image: "" }
      : {}),
    ...patch,
    manual: new Set([...d.manual, ...Object.keys(patch)]),
  };
}
export function recognize(
  d: Draft,
  request: number,
  share: string,
  result?: LinkResult,
): Draft {
  if (result && request !== d.request) return d;
  const local = extractShare(share);
  const source = local.sourceUrl ?? "";
  const retry = !!source && source === d.hints?.sourceUrl;
  const hints = result ?? local;
  const next = { ...d, share, request, hints: share ? hints : undefined };
  // An edit can preview another product, but no field may cross sources.
  if (needsSourceChoice(next)) return next;
  if (!result && retry) return next;
  const auto = {
    name: hints.title ?? "",
    channel: hints.channel,
    url: source,
    image: result?.imageUrl ?? "",
    current: amount(result?.currentPrice),
  };
  for (const key of Object.keys(auto) as (keyof typeof auto)[]) {
    if (d.manual.has(key)) continue;
    if (d.base) {
      if (key === "name" || key === "channel") continue;
      if (
        key === "current" &&
        d.base.currentPrice !== undefined &&
        source === d.base.sourceUrl
      )
        continue;
      if (
        key === "image" &&
        d.base.imageDataUrl &&
        (source === d.base.sourceUrl || d.image.startsWith("data:"))
      )
        continue;
    }
    if ((result || retry) && !auto[key]) continue;
    if (retry && result?.status !== "success" && d[key]) continue;
    next[key] = auto[key];
    if (key === "current") next.stamp = auto.current ? Date.now() : undefined;
  }
  return next;
}

export function needsSourceChoice(d: Draft) {
  const candidate = d.hints?.sourceUrl ?? "";
  return (
    candidate !== d.url &&
    (d.manual.has("url") ||
      !!d.base?.sourceUrl ||
      !!(
        d.base &&
        !d.base.sourceUrl &&
        (d.base.currentPrice !== undefined || d.base.imageDataUrl)
      ))
  );
}

export function adoptSource(d: Draft) {
  const hints = d.hints;
  if (!hints?.sourceUrl) return d;
  const linked = edit(d, { url: hints.sourceUrl });
  return recognize(
    linked,
    d.request,
    d.share,
    "status" in hints ? hints : undefined,
  );
}
export function validate(d: Draft, today: string) {
  const errors: Record<string, string> = {};
  const moneyError = "请填写非负金额，最多两位小数且不超出范围";
  const price = toFen(d.paid),
    current = toFen(d.current),
    refund = toFen(d.refund);
  if (!d.name.trim()) errors.name = "请填写物品名称";
  if (price === undefined) errors.paid = moneyError;
  if (!day.safeParse(d.date).success) errors.date = "请填写有效购买日期";
  if (d.status !== "active") {
    if (d.status === "sold" && !d.unknown && refund === undefined)
      errors.refund = moneyError;
    if (!day.safeParse(d.end).success || d.end < d.date || d.end > today)
      errors.end = "结束日须在购入日至今天之间";
  }
  if (d.current && current === undefined) errors.current = moneyError;
  if (d.url && !publicUrl(d.url)) errors.url = "请填写有效的公开商品链接";
  const now = Math.max(Date.now(), (d.base?.updatedAt ?? 0) + 1);
  const item: ItemRecord = {
    id: d.id,
    name: d.name.trim(),
    categoryId: d.category,
    channel: d.channel,
    purchaseDate: d.date,
    purchasePrice: price ?? 0,
    sourceUrl: d.url || undefined,
    imageDataUrl: d.image || undefined,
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
        }
      : d.status === "retired"
        ? { status: "retired", retiredDate: d.end }
        : { status: "active" }),
  };
  return {
    item,
    errors,
    preview: !errors.paid && !errors.date && !errors.end && !errors.refund,
  };
}

export class Conflict extends Error {}
// Compare inside the write transaction so a delayed refresh or stale editor cannot resurrect a row.
export function commit(
  db: Library,
  before: ItemRecord | undefined,
  after: ItemRecord | undefined,
) {
  return db.transaction("rw", db.categories, db.items, async () => {
    const id = (before ?? after)!.id;
    const stored = await db.items.get(id);
    if (!sameItem(stored, before)) throw new Conflict();
    if (after) await db.saveItem(after);
    else await db.removeItem(id);
  });
}
function sameItem(a?: ItemRecord, b?: ItemRecord) {
  if (!a || !b) return a === b;
  return Object.keys({ ...a, ...b }).every(
    (key) => Reflect.get(a, key) === Reflect.get(b, key),
  );
}
