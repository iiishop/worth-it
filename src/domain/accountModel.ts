import { z } from "zod";
export const currency = z.enum(["CNY", "USD", "GBP", "JPY", "EUR", "HKD"]);
export type Currency = z.infer<typeof currency>;
export const decimal = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,15})(?:\.\d{1,18})?$/)
  .regex(/[1-9]/);
const safe = z
  .string()
  .trim()
  .max(256)
  .refine(
    (s) =>
      !/(?:\d[\s.\p{Pd}\p{Cf}]*){11}|密码|验证码|password|\bcvv\b/iu.test(
        s.normalize("NFKC"),
      ),
    "请移除敏感信息",
  );
const key = z.union([z.uuid(), safe.min(1)]);
const natural = z.int().nonnegative();
export const accountSchema = z.strictObject({
  id: key,
  name: safe.min(1),
  type: z.enum(["debit", "credit", "ewallet", "digital_bank", "cash"]),
  last4: z
    .string()
    .regex(/^\d{1,4}$/)
    .optional(),
  themeToken: safe.min(1),
  isDefault: z.boolean(),
  archived: z.boolean(),
  order: natural,
});
export const potSchema = z.strictObject({
  id: key,
  accountId: key,
  name: safe.min(1),
  defaultApyBps: natural,
  interestMode: z.enum(["none", "daily_compound", "monthly_simple"]),
  isPrimary: z.boolean(),
  order: natural,
});
export const balanceSchema = z.strictObject({
  id: key,
  potId: key,
  currency,
  balanceCents: z.int(),
  apyBpsOverride: natural.optional(),
  updatedAt: natural,
});
export const transferInput = z.strictObject({
  id: key,
  fromId: key,
  toId: key,
  amount: z.int().positive(),
  received: z.int().positive(),
  fee: natural.optional(),
  mode: z.enum(["inside", "outside"]).optional(),
  rate: decimal.optional(),
  rateDate: z.iso.date().optional(),
});
const timestamps = { createdAt: natural, reversedAt: natural.optional() };
export const transferSchema = transferInput.extend({
  ...timestamps,
  debit: z.int().positive(),
  financialCost: natural,
});
export const adjustmentSchema = z.strictObject({
  ...timestamps,
  id: key,
  potBalanceId: key,
  actual: z.int(),
  delta: z.int().refine((n) => n !== 0),
  note: safe,
});
export type AccountRecord = z.infer<typeof accountSchema>;
export type PotRecord = z.infer<typeof potSchema>;
export type PotBalanceRecord = z.infer<typeof balanceSchema>;
export type TransferRecord = z.infer<typeof transferSchema>;
export type AdjustmentRecord = z.infer<typeof adjustmentSchema>;
