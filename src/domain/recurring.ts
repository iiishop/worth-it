import { profileSchema } from "./payroll";
import { currency, decimal, convert } from "./currency";
import { z } from "zod";
import { day } from "./model";
import { daysBetween, monthDay, plusDays } from "./civil";
const id = z.string().min(1),
  money = z.int().nonnegative();
export const chargeSchema = z
  .strictObject({
    id,
    name: id,
    ownerId: id,
    categoryId: id.optional(),
    tags: z.array(id).optional(),
    amountMinor: money.positive(),
    currency,
    shareBps: money.max(10000),
    firstDue: day,
    anchorDay: z.int().min(1).max(31).optional(),
    endInclusive: day.optional(),
    unit: z.enum(["days", "week", "month", "quarter", "halfYear", "year"]),
    step: z.int().positive().optional(),
    autoPost: z.boolean(),
    active: z.boolean(),
    skip: z.array(day),
    remindDays: z.int().min(1).max(3).optional(),
    prices: z
      .array(z.strictObject({ from: day, amountMinor: money.positive() }))
      .optional(),
  })
  .refine(
    (r) =>
      (r.unit !== "days" || !!r.step) &&
      (!r.endInclusive || r.endInclusive >= r.firstDue) &&
      (!r.prices ||
        r.prices.every((p, i, a) => p.from > (i ? a[i - 1].from : r.firstDue))),
  );
export type RecurringChargeRecord = z.infer<typeof chargeSchema>;
export const paySchema = z.strictObject({
  id,
  date: day,
  net: money,
  fund: money.optional(),
  confirmed: z.boolean(),
});
export type PayRun = z.infer<typeof paySchema>;
const quote = z.strictObject({
  baseCurrency: currency,
  fxRateToBase: decimal,
  source: id,
  date: day,
  manual: z.boolean(),
});
export type Quote = z.infer<typeof quote>;
export function dueDate(rule: RecurringChargeRecord, index: number) {
  if (!Number.isSafeInteger(index) || index < 0) throw RangeError("无效期数");
  if (index === 0) return rule.firstDue;
  if (rule.unit === "days" || rule.unit === "week")
    return plusDays(
      rule.firstDue,
      index * (rule.unit === "week" ? 7 : z.int().positive().parse(rule.step)),
    );
  return monthDay(
    rule.firstDue,
    index * { month: 1, quarter: 3, halfYear: 6, year: 12 }[rule.unit],
    rule.anchorDay ?? Number(rule.firstDue.slice(-2)),
  );
}
export function* periods(input: RecurringChargeRecord, through: string) {
  const rule = chargeSchema.parse(input);
  if (!rule.active) return;
  const skip = new Set(rule.skip);
  let date = rule.firstDue;
  for (
    let i = 1;
    date <= through && (!rule.endInclusive || date <= rule.endInclusive);
    i++
  ) {
    const end = dueDate(rule, i);
    const amountMinor =
      rule.prices?.filter((p) => p.from <= date).at(-1)?.amountMinor ??
      rule.amountMinor;
    yield { date, end, skipped: skip.has(date), amountMinor };
    date = end;
  }
}
export function reminders(rules: RecurringChargeRecord[], today: string) {
  return rules
    .flatMap((r) =>
      Array.from(periods(r, plusDays(today, r.remindDays ?? 3)))
        .filter((p) => p.date > today && !p.skipped)
        .map((p) => ({ ...p, id: r.id, name: r.name })),
    )
    .sort((a, b) => a.date.localeCompare(b.date));
}
export function share(amount: number, bps: number) {
  return Number((BigInt(money.parse(amount)) * BigInt(bps) + 5000n) / 10000n);
}
const common = { periodKey: id, sourceId: id, date: day, amount: money };
export function periodKey(kind: string, id: string, date?: string) {
  return JSON.stringify(date ? [kind, id, date] : [kind, id]);
}
export const postingSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({ ...common, kind: z.enum(["salary", "fund"]) }),
    z.strictObject({
      ...common,
      kind: z.literal("charge"),
      end: day,
      skipped: z.boolean(),
      currency,
      amountMinor: money,
      shareBps: money.max(10000),
      fx: quote.optional(),
      refund: money.optional(),
    }),
  ])
  .refine((p) =>
    p.kind === "charge"
      ? p.periodKey === periodKey(p.kind, p.sourceId, p.date) &&
        p.end > p.date &&
        (p.refund ?? 0) <= p.amount &&
        (p.skipped
          ? p.amount === 0
          : !!p.fx &&
            p.fx.date <= p.date &&
            p.amount ===
              share(
                convert(p.amountMinor, { ...p.fx, currency: p.currency }),
                p.shareBps,
              ))
      : p.periodKey === periodKey(p.kind, p.sourceId),
  );
export type Posting = z.infer<typeof postingSchema>;
export const engineSchema = z
  .strictObject({
    redacted: z.boolean(),
    containsSalary: z.boolean(),
    charges: z.array(chargeSchema),
    payRuns: z.array(paySchema),
    profiles: z.array(profileSchema),
    postings: z.array(postingSchema),
  })
  .refine((e) => {
    const charges = new Set(e.charges.map((r) => r.id)),
      runs = new Set(e.payRuns.map((r) => r.id));
    return (
      new Set(e.profiles.map((p) => p.id)).size === e.profiles.length &&
      charges.size === e.charges.length &&
      runs.size === e.payRuns.length &&
      new Set(e.postings.map((p) => p.periodKey)).size === e.postings.length &&
      e.postings.every((p) =>
        (p.kind === "charge" ? charges : runs).has(p.sourceId),
      ) &&
      !(e.redacted && e.containsSalary)
    );
  });
export function dailyLivingCost(items: number, rows: Posting[], today: string) {
  let total = money.parse(items);
  for (const p of rows) {
    if (p.kind !== "charge" || today < p.date || today >= p.end) continue;
    const days = daysBetween(p.date, p.end),
      amount = p.amount - (p.refund ?? 0);
    total +=
      Math.floor(amount / days) +
      Number(daysBetween(p.date, today) < amount % days);
  }
  return money.parse(total);
}
