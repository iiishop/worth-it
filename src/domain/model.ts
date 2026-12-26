import { z } from "zod";
const text = z.string().refine((value) => value.trim().length > 0);
const money = z.int().nonnegative();
const url = z.url({ protocol: /^https?$/ }).refine((value) => {
  const u = new URL(value);
  return !u.username && !u.password;
});
export const day = z.iso.date();
const common = {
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
      status: z.literal("sold"),
      soldDate: day,
      resalePrice: money.optional(),
    }),
    z.strictObject({
      ...common,
      status: z.literal("retired"),
      retiredDate: day,
    }),
  ])
  .refine(
    (i) =>
      i.updatedAt >= i.createdAt &&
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
export const downloadLanes = [1, 4, 8, 16] as const;
export const stableVersion =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
export const settingsSchema = z.strictObject({
  hapticsEnabled: z.boolean(),
  currencySymbol: text,
  downloadLanes: z.literal(downloadLanes).default(16),
  ignoredUpdateVersion: z.string().regex(stableVersion).optional(),
  lastUpdateCheckAt: z.int().nonnegative().optional(),
});
export type ItemRecord = z.infer<typeof itemSchema>;
export type CategoryRecord = z.infer<typeof categorySchema>;
export type AppSettings = z.infer<typeof settingsSchema>;
