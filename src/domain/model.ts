import { decimal, lockedFields, validLock, currency } from "./currency";
import { z } from "zod";
const text = z.string().refine((value) => value.trim().length > 0);
const money = z.int().nonnegative();
const url = z.url({ protocol: /^https?$/ }).refine((value) => {
  const u = new URL(value);
  return !u.username && !u.password;
});
export const day = z.iso.date();
export function normalizeTags(tags: readonly string[]) {
  const clean = tags.map((tag) => tag.replace(/^[\s#＃]+/u, "").trim());
  return [...new Set(clean.filter(Boolean))].slice(0, 10);
}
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
  ...lockedFields,
  itemKind: z.enum(["durable", "consumable", "instant"]).default("durable"),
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
      resaleFxRateToBase: decimal.optional(),
    }),
    z.strictObject({
      ...common,
      status: z.literal("retired"),
      retiredDate: day,
    }),
  ])
  .refine(
    (i) =>
      validLock(i) &&
      (i.status !== "sold" ||
        i.resaleFxRateToBase === undefined ||
        (i.resalePrice !== undefined &&
          validLock({ ...i, fxRateToBase: i.resaleFxRateToBase }))) &&
      i.updatedAt >= i.createdAt &&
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
  );
export const categorySchema = z.strictObject({
  id: text,
  name: text,
  icon: text,
  color: text,
  order: z.int(),
  builtin: z.boolean(),
});
export const settingsSchema = z.strictObject({
  baseCurrency: currency.default("CNY"),
  investmentsEnabled: z.boolean().default(true),
  hapticsEnabled: z.boolean(),
  currencySymbol: text,
});
export type ItemRecord = z.infer<typeof itemSchema>;
export type CategoryRecord = z.infer<typeof categorySchema>;
export type AppSettings = z.infer<typeof settingsSchema>;
