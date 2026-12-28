import { share } from "./recurring";
import { z } from "zod";
import {
  resaleLock,
  lockedFields,
  validLock,
  convert,
  purchase,
} from "./currency";
import { day, normalizeTags, type ItemRecord } from "./model";
import { add } from "./cost";
const id = z
  .string()
  .min(1)
  .refine((s) => !!s.trim());
const fields = {
  potBalanceId: z.string().trim().min(1).optional(),
  ...lockedFields,
  id,
  ownerId: id,
  periodKey: id.optional(),
  linkedItemId: z.string().min(1).optional(),
  amountCents: z.int().nonnegative(),
  date: day,
  note: z.string().optional(),
  tags: z.array(z.string()).transform(normalizeTags),
};
export const cashFlowSchema = z
  .discriminatedUnion("direction", [
    z.strictObject({
      ...fields,
      direction: z.literal("income"),
      category: z.enum([
        "salary",
        "bonus",
        "freelance",
        "gift_in",
        "refund",
        "resale",
        "investment_gain",
        "other_in",
      ]),
    }),
    z.strictObject({
      ...fields,
      direction: z.literal("living"),
      category: z.literal("recurring"),
      periodKey: id,
      reversalOf: id.optional(),
      shareBps: z.int().min(0).max(10000),
    }),
    z.strictObject({
      ...fields,
      direction: z.literal("non_living_outflow"),
      feeForTransferId: id.optional(),
      poolId: id.optional(),
      category: z.enum([
        "investment_loss",
        "transfer_out",
        "loss_damage",
        "other_out",
      ]),
    }),
  ])
  .refine(validLock)
  .refine((r) =>
    r.category === "resale" && r.linkedItemId !== undefined
      ? r.id === saleId(r.linkedItemId)
      : !r.id.startsWith("resale:"),
  );
export type CashFlowRecord = z.infer<typeof cashFlowSchema>;
export function saleId(id: string) {
  return "resale:" + id;
}
export function sale(item: ItemRecord): CashFlowRecord | undefined {
  if (item.status !== "sold" || item.resalePrice === undefined) return;
  const { ownerId, tags, id } = item;
  return cashFlowSchema.parse({
    ...resaleLock(item),
    ownerId,
    tags,
    id: saleId(id),
    linkedItemId: id,
    date: item.soldDate,
    amountCents: item.resalePrice,
    direction: "income",
    category: "resale",
  });
}
export function flowAmount(f: CashFlowRecord) {
  const full = convert(f.amountCents, f);
  if (f.direction !== "living") return full;
  const amount = share(full, f.shareBps);
  return f.reversalOf && amount ? -amount : amount;
}
export function cashFlowSummary(
  items: readonly ItemRecord[],
  flows: readonly CashFlowRecord[],
  from: string,
  to: string,
) {
  if (day.parse(from) > day.parse(to)) throw RangeError("日期范围无效");
  let incomeCents = 0,
    livingCents = 0,
    nonLivingCents = 0;
  const within = (date: string) => date >= from && date <= to;
  for (const i of items)
    if (within(i.purchaseDate)) livingCents = add(livingCents, purchase(i));
  // Linked sales are already materialized in the ledger. Never subtract
  // resale from living purchases or synthesize a second income here.
  for (const f of flows) {
    if (!within(f.date)) continue;
    const amount = flowAmount(f);
    if (f.direction === "income") incomeCents = add(incomeCents, amount);
    else if (f.direction === "living") livingCents = add(livingCents, amount);
    else nonLivingCents = add(nonLivingCents, amount);
  }
  return {
    incomeCents,
    livingCents,
    nonLivingCents,
    netCents: add(incomeCents - livingCents, -nonLivingCents),
  };
}
