import { z } from "zod";
import { day } from "./model";
import { pay, projectPay, type Ytd } from "./salary";
import { monthDay } from "./civil";
import {
  periodFor,
  payDate,
  resolveDay,
  type Calendar,
  type Shift,
} from "./cnCalendar";

const anchor = z.int().min(1).max(31);
const shifts = z
  .array(z.tuple([z.int().min(0).max(86399), z.int().min(0).max(86400)]))
  .refine((parts) => {
    const intervals = parts
      .flatMap(([s, e]): Shift[] =>
        e < s
          ? [
              [s, 86400],
              [0, e],
            ]
          : [[s, e]],
      )
      .filter(([s, e]) => s !== e)
      .sort((a, b) => a[0] - b[0]);
    return (
      parts.every(([s, e]) => s !== e) &&
      intervals.every(([s], i) => !i || s >= intervals[i - 1][1])
    );
  });
export const profileSchema = z.strictObject({
  potBalanceId: z.string().trim().min(1).optional(),
  id: z.string().min(1),
  revision: z.int().positive(),
  pay: pay.omit({ date: true, actualTax: true, bonus: true }),
  contributionSource: z.enum(["Beijing", "Shanghai"]).optional(),
  manualNet: z.int().nonnegative().optional(),
  annual: z
    .strictObject({
      month: z.int().min(1).max(12),
      bonus: z.int().nonnegative(),
    })
    .optional(),
  cutoff: anchor,
  payDay: anchor,
  monthOffset: z.union([z.literal(0), z.literal(1)]),
  move: z.enum(["before", "after", "none"]),
  shifts,
  calendar: z.strictObject({
    weekdays: z.array(z.int().min(0).max(6)).optional(),
    longWeek: day.refine((d) => new Date(d).getUTCDay() === 1).optional(),
    overrides: z
      .record(day, z.enum(["work", "rest", "paidLeave", "leave", "overtime"]))
      .optional(),
  }),
  autoPost: z.boolean(),
});
export type PayrollProfile = z.infer<typeof profileSchema>;

// A forecast has no ledger identity. Only a separately confirmed pay run can post.
export function projectMonth(
  profile: PayrollProfile,
  month: string,
  previous?: Ytd,
  years?: Calendar["years"],
) {
  const cal = { ...profile.calendar, years };
  const period = periodFor(monthDay(month, 0, profile.cutoff), profile.cutoff);
  const nominal = monthDay(month, profile.monthOffset, profile.payDay);
  const date = payDate(nominal, profile.move, cal);
  const annualMonth = profile.annual?.month === Number(nominal.slice(5, 7));
  const input =
    profile.manualNet !== undefined
      ? { employer: profile.pay.employer, base: 0, date }
      : {
          ...profile.pay,
          date,
          bonus: annualMonth ? profile.annual!.bonus : 0,
          performance:
            profile.annual &&
            !annualMonth &&
            profile.pay.performanceTaxMode === "annual_bonus"
              ? 0
              : profile.pay.performance,
        };
  const result = projectPay(input, previous);
  return {
    ...period,
    nominal,
    date,
    known: resolveDay(nominal, cal).known && resolveDay(date, cal).known,
    ...result,
    net: profile.manualNet ?? result.net,
  };
}
