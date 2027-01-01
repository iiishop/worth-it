import { infrequentPeriods, boundedPeriods } from "./infrequentWeight";
import { day } from "./civil";
import { cardFinishSchema, sameFinish } from "../graphics/cardMaterialPreset";
import {
  resaleLock,
  decimal,
  lockedFields,
  validLock,
  currency,
} from "./currency";
import { z } from "zod";
const text = z.string().refine((value) => value.trim().length > 0);
const money = z.int().nonnegative();
const url = z.url({ protocol: /^https?$/ }).refine((value) => {
  const u = new URL(value);
  return !u.username && !u.password;
});
export { day };
export function normalizeTags(tags: readonly string[]) {
  const clean = tags.map((tag) => tag.replace(/^[\s#＃]+/u, "").trim());
  return [...new Set(clean.filter(Boolean))].slice(0, 10);
}
export const pricePointSchema = z.strictObject({
  recordedAt: z.iso.datetime({ offset: true }),
  priceCents: z.int().nonnegative(),
  source: z.enum(["purchase", "auto_fetch", "manual", "screenshot_ocr"]),
});
export const ownerSchema = z
  .strictObject({
    id: text,
    name: z.string().trim().min(1),
    icon: text,
    colorToken: text,
    isBuiltIn: z.boolean(),
    isPreset: z.boolean().optional(),
    order: z.int().nonnegative(),
  })
  .refine(
    (o) =>
      o.isBuiltIn === (o.id === "self") &&
      (o.order === 0) === (o.id === "self") &&
      !!o.isPreset === (o.id === "partner"),
  );
export type OwnerRecord = z.infer<typeof ownerSchema>;
const preset = z.enum([
  "breakfast",
  "lunch",
  "dinner",
  "coffee",
  "snack",
  "daily",
  "transport",
  "other",
]);
export type QuickPreset = z.infer<typeof preset>;
const common = {
  potBalanceId: z.string().trim().min(1).optional(),
  ...lockedFields,
  itemKind: z.enum(["durable", "consumable", "instant"]).default("durable"),
  isReceivedGift: z.boolean().default(false).optional(),
  giftFrom: text.optional(),
  giftOccasion: text.optional(),
  quantity: text.optional(),
  reorderedFrom: text.optional(),
  occurredTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .optional(),
  quickPreset: preset.optional(),
  ownerId: text,
  tags: z.array(z.string()).transform(normalizeTags),
  storeName: z.string().optional(),
  objectClass: z.string().max(24).optional(),
  skuSpec: z.string().optional(),
  id: text,
  name: text,
  categoryId: text,
  channel: text,
  purchaseDate: day,
  purchasePrice: money,
  sourceUrl: url.optional(),
  currentPrice: money.optional(),
  currentPriceUpdatedAt: z.int().nonnegative().optional(),
  priceHistory: z.array(pricePointSchema).max(123).optional(),
  lastPriceAutoCheckAt: z.iso.datetime({ offset: true }).optional(),
  infrequentPeriods: infrequentPeriods.optional(),
  cardFinish: cardFinishSchema.optional(),
  imageDataUrl: z
    .union([
      url,
      z
        .string()
        .regex(/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/)
        .refine(
          (value) => value.slice(value.indexOf(",") + 1).length % 4 === 0,
        ),
    ])
    .optional(),
  note: z.string().optional(),
  createdAt: z.int().nonnegative(),
  updatedAt: z.int().nonnegative(),
};
function validResale(item: Parameters<typeof resaleLock>[0]) {
  const lock = resaleLock(item);
  return !!lock && validLock(lock);
}
export const itemSchema = z
  .discriminatedUnion("status", [
    z.strictObject({ ...common, status: z.literal("active") }),
    z.strictObject({
      ...common,
      status: z.literal("finished"),
      finishedDate: day,
    }),
    z.strictObject({
      ...common,
      status: z.literal("sold"),
      soldDate: day,
      resalePrice: money.optional(),
      resalePotId: z.string().trim().min(1).optional(),
      resaleCurrency: currency.optional(),
      priorResaleRates: z.partialRecord(currency, decimal).optional(),
      resaleFxRateToBase: z
        .number()
        .positive()
        .refine((n) => decimal.safeParse(String(n)).success)
        .optional(),
    }),
    z.strictObject({
      ...common,
      status: z.literal("retired"),
      retiredDate: day,
    }),
  ])
  .refine(
    (i) =>
      (i.itemKind === "durable" || (!i.cardFinish && !i.infrequentPeriods)) &&
      validLock(i) &&
      (i.status !== "sold" ||
        (i.resalePrice === undefined
          ? i.resaleFxRateToBase === undefined
          : validResale(i))) &&
      i.updatedAt >= i.createdAt &&
      (i.isReceivedGift
        ? i.purchasePrice === 0
        : i.giftFrom === undefined && i.giftOccasion === undefined) &&
      (i.itemKind === "durable" ||
        i.status === "active" ||
        (i.itemKind === "consumable" && i.status === "finished")) &&
      (i.status !== "finished" ||
        (i.itemKind === "consumable" && i.finishedDate >= i.purchaseDate)) &&
      (i.itemKind === "consumable" ||
        (i.quantity === undefined && i.reorderedFrom === undefined)) &&
      i.reorderedFrom !== i.id &&
      (i.itemKind === "instant" ||
        (i.quickPreset === undefined && i.occurredTime === undefined)) &&
      (i.currentPriceUpdatedAt === undefined || i.currentPrice !== undefined) &&
      (i.status !== "sold" || i.soldDate >= i.purchaseDate) &&
      (i.status !== "retired" || i.retiredDate >= i.purchaseDate),
  )
  .transform((i) => {
    if (i.infrequentPeriods) {
      const end =
        i.status === "sold"
          ? i.soldDate
          : i.status === "retired"
            ? i.retiredDate
            : undefined;
      i.infrequentPeriods = boundedPeriods(
        i.infrequentPeriods,
        i.purchaseDate,
        end ?? "9999-12-31",
        !!end,
      );
    }
    return i;
  });
export const categorySchema = z.strictObject({
  id: text,
  name: text,
  icon: text,
  color: text,
  order: z.int(),
  builtin: z.boolean(),
});
export const downloadLanes = [1, 4, 8, 16] as const;
export const stableVersion =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
export const settingsSchema = z.strictObject({
  themeMode: z.enum(["dark", "light", "system"]).catch("dark").default("dark"),
  baseCurrency: currency.default("CNY"),
  investmentsEnabled: z.boolean().default(true),
  cardMaterialEnabled: z.boolean().default(true),
  hapticsEnabled: z.boolean(),
  currencySymbol: text,
  downloadLanes: z.literal(downloadLanes).default(16),
  ignoredUpdateVersion: z.string().regex(stableVersion).optional(),
  lastUpdateCheckAt: z.int().nonnegative().optional(),
});
export type ItemRecord = z.infer<typeof itemSchema>;
export type CategoryRecord = z.infer<typeof categorySchema>;
export type AppSettings = z.infer<typeof settingsSchema>;

// Missing kind denotes a legacy durable. Other kinds own their own cost flows.
export function isDurable(item: ItemRecord & { itemKind?: string }) {
  return !item.itemKind || item.itemKind === "durable";
}

export function sameItem(a?: ItemRecord, b?: ItemRecord) {
  if (!a || !b) return a === b;
  // Preview fragments may have a different insertion order than Dexie rows.
  const history = a.infrequentPeriods;
  if (
    history?.length !== b.infrequentPeriods?.length ||
    history?.some((p, index) => {
      const other = b.infrequentPeriods![index];
      return (
        p.id !== other.id ||
        p.startDate !== other.startDate ||
        p.endDate !== other.endDate ||
        p.curveStartDate !== other.curveStartDate ||
        p.mode !== other.mode ||
        p.scaleDays !== other.scaleDays
      );
    })
  )
    return false;
  const left = a.priceHistory,
    right = b.priceHistory;
  if (
    left?.length !== right?.length ||
    left?.some((p, i) => {
      const other = right?.[i];
      return (
        !other ||
        p.recordedAt !== other.recordedAt ||
        p.priceCents !== other.priceCents ||
        p.source !== other.source
      );
    })
  )
    return false;
  return Object.keys({ ...a, ...b }).every((key) =>
    key === "cardFinish"
      ? sameFinish(a.cardFinish, b.cardFinish)
      : key === "priceHistory" || key === "infrequentPeriods"
        ? true
        : key === "tags" || key === "priorRates" || key === "priorResaleRates"
          ? JSON.stringify(Reflect.get(a, key)) ===
            JSON.stringify(Reflect.get(b, key))
          : Reflect.get(a, key) === Reflect.get(b, key),
  );
}
