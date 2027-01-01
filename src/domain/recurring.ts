import { periodKey } from "./settlement";
import { dueDate, nominalIndex } from "./chargeDates";
import { profileSchema } from "./payroll";
import { currency, decimal, convert } from "./currency";
import { z } from "zod";
import { day } from "./model";
import { daysBetween, plusDays } from "./civil";
export { periodKey, dueDate };
const id = z.string().min(1),
  money = z.int().nonnegative();
const chargeFields = z
  .strictObject({
    id,
    name: id,
    potBalanceId: z.string().trim().min(1).optional(),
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
    // Nominal dates in [from,until) do not renew. An open interval is last.
    pauses: z
      .array(z.strictObject({ from: day, until: day.optional() }))
      .optional(),
    skip: z.array(day),
    remindDays: z.int().min(1).max(3).optional(),
    prices: z
      .array(z.strictObject({ from: day, amountMinor: money.positive() }))
      .optional(),
    deletedAt: day.optional(),
  })
  .refine(
    (r) =>
      (r.unit !== "days" || !!r.step) &&
      (!r.endInclusive || r.endInclusive >= r.firstDue) &&
      (!r.prices ||
        r.prices.every((p, i, a) => p.from > (i ? a[i - 1].from : r.firstDue))),
  );
function validPauses(rule: z.infer<typeof chargeFields>) {
  if (
    rule.deletedAt &&
    (rule.active || rule.autoPost || rule.remindDays !== undefined)
  )
    return false;
  const history = rule.pauses;
  if (!history?.length) return true;
  let last: string | undefined = "";
  for (const pause of history) {
    if (
      last === undefined ||
      pause.from < last ||
      (pause.until !== undefined && pause.until <= pause.from)
    )
      return false;
    last = pause.until;
  }
  return rule.deletedAt ? true : (last !== undefined) === rule.active;
}
export type RecurringChargeRecord = z.infer<typeof chargeFields>;
export const chargeSchema = chargeFields
  .refine(validPauses, "停用区间无效")
  .refine((rule) => {
    // The range is half-open. The first service end must be a valid ISO day too.
    try {
      return dueDate(rule, 1) > rule.firstDue;
    } catch {
      return false;
    }
  }, "下一期日期超出可记录范围");
export function isChargeDeleted(
  rule: Pick<RecurringChargeRecord, "deletedAt">,
) {
  return Boolean(rule.deletedAt);
}
export function isPlanLinkable(
  rule: Pick<RecurringChargeRecord, "active" | "deletedAt">,
) {
  return rule.active && !rule.deletedAt;
}
export function retireCharge(rule: RecurringChargeRecord, deletedAt: string) {
  day.parse(deletedAt);
  if (rule.deletedAt) return rule;
  const next = { ...rule };
  delete next.remindDays;
  delete next.potBalanceId;
  return chargeSchema.parse({
    ...next,
    active: false,
    autoPost: false,
    deletedAt,
  });
}
export function changeRenewal(
  rule: RecurringChargeRecord,
  active: boolean,
  effective: string,
) {
  day.parse(effective);
  if (rule.deletedAt) throw Error("计划已移出，不能更改启停状态");
  const pauses = [...(rule.pauses ?? [])];
  const last = pauses.at(-1);
  if (last && effective < (last.until ?? last.from))
    throw RangeError("停续日期早于上次变更");
  if (active === rule.active) return rule;
  if (!active) pauses.push({ from: effective });
  else if (last) {
    if (last.from === effective) pauses.pop();
    else pauses[pauses.length - 1] = { ...last, until: effective };
  }
  return chargeSchema.parse({ ...rule, active, pauses });
}

// Without a historical effective date, only the observed day and future
// renewals are known to be disabled. Never cancel earlier unsettled periods.
function renewalState(rule: RecurringChargeRecord, date: string, asOf: string) {
  if (rule.skip.includes(date)) return "skipped";
  if (!rule.pauses?.length && !rule.active)
    return date >= asOf ? "skipped" : "held";
  // The interval itself persists a pause. A skip receipt would survive a same-day resume.
  return rule.pauses?.some(
    (p) => date >= p.from && (!p.until || date < p.until),
  )
    ? "held"
    : "due";
}
export const paySchema = z.strictObject({
  potBalanceId: z.string().trim().min(1).optional(),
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
export function currentDue(rule: RecurringChargeRecord, today: string) {
  if (rule.deletedAt) return;
  const index = nominalIndex(rule, today);
  if (index === undefined) return;
  const date = dueDate(rule, index);
  if (
    (rule.endInclusive && date > rule.endInclusive) ||
    renewalState(rule, date, today) !== "due"
  )
    return;
  return date;
}
export function* periods(
  input: RecurringChargeRecord,
  through: string,
  asOf = through,
) {
  const rule = chargeSchema.parse(input);
  if (rule.deletedAt) return;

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
    const state = renewalState(rule, date, asOf);
    if (state !== "held")
      yield { date, end, skipped: state === "skipped", amountMinor };
    date = end;
  }
}
export function reminders(
  rules: RecurringChargeRecord[],
  today: string,
  postings?: readonly Posting[],
) {
  return rules
    .filter((r) => !r.deletedAt)
    .flatMap((r) =>
      Array.from(periods(r, plusDays(today, r.remindDays ?? 3), today))
        .filter(
          (p) =>
            p.date > today &&
            !p.skipped &&
            (!postings || !isPeriodPaid(postings, r.id, p.date)),
        )
        .map((p) => ({ ...p, id: r.id, name: r.name })),
    )
    .sort((a, b) => a.date.localeCompare(b.date));
}
export function share(amount: number, bps: number) {
  return Number((BigInt(money.parse(amount)) * BigInt(bps) + 5000n) / 10000n);
}
const common = { periodKey: id, sourceId: id, date: day, amount: money };
export const postingSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({
      ...common,
      kind: z.literal("salary"),
      manualFlowId: id.refine((value) => !value.startsWith("auto:")).optional(),
    }),
    z.strictObject({ ...common, kind: z.literal("fund") }),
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
      reversed: z.literal(true).optional(),
    }),
  ])
  .refine((p) =>
    p.kind === "charge"
      ? p.periodKey === periodKey(p.kind, p.sourceId, p.date) &&
        p.end > p.date &&
        (p.refund ?? 0) <= p.amount &&
        (p.skipped
          ? !p.reversed && p.amount === 0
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

export function chargePaidDate(
  p: Pick<Extract<Posting, { kind: "charge" }>, "date"> & {
    paidDate?: string;
  },
) {
  return p.paidDate ?? p.date;
}

export function isPaidChargePosting(
  p: Posting,
  ruleId?: string,
): p is Extract<Posting, { kind: "charge" }> {
  return (
    p.kind === "charge" &&
    !p.skipped &&
    (ruleId === undefined || p.sourceId === ruleId)
  );
}

export function chargeRuleIdFromPeriodKey(key?: string): string | undefined {
  if (!key) return undefined;
  try {
    const parsed: unknown = JSON.parse(key);
    if (!Array.isArray(parsed)) return undefined;
    if (parsed[0] === "charge" && typeof parsed[1] === "string")
      return parsed[1];
    if (parsed[0] === "reversal" && typeof parsed[1] === "string")
      return chargeRuleIdFromPeriodKey(parsed[1]);
  } catch {
    return undefined;
  }
  return undefined;
}

export function hasPaidChargeHistory(
  ruleId: string,
  postings: readonly Posting[],
  cashFlows?: readonly {
    id?: string;
    direction: string;
    periodKey?: string;
  }[],
) {
  if (postings.some((p) => isPaidChargePosting(p, ruleId))) return true;
  if (
    cashFlows?.some((f) => {
      if (f.direction !== "living") return false;
      if (chargeRuleIdFromPeriodKey(f.periodKey) === ruleId) return true;
      if (f.id?.startsWith("auto:"))
        return chargeRuleIdFromPeriodKey(f.id.slice(5)) === ruleId;
      return false;
    })
  )
    return true;
  return false;
}

export function isPeriodPaid(
  postings: readonly Posting[],
  ruleId: string,
  nominalDate: string,
) {
  const key = periodKey("charge", ruleId, nominalDate);
  return postings.some(
    (p) => p.kind === "charge" && !p.skipped && p.periodKey === key,
  );
}
