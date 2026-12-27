import type { RecurringChargeRecord } from "./recurring";
import { z } from "zod";
import { daysBetween, monthDay, plusDays } from "./civil";
function interval(rule: RecurringChargeRecord) {
  if (rule.unit === "days")
    return { days: z.int().positive().parse(rule.step) };
  if (rule.unit === "week") return { days: 7 };
  return {
    months: { month: rule.step ?? 1, quarter: 3, halfYear: 6, year: 12 }[
      rule.unit
    ],
  };
}
export function dueDate(rule: RecurringChargeRecord, index: number) {
  if (!Number.isSafeInteger(index) || index < 0) throw RangeError("无效期数");
  if (index === 0) return rule.firstDue;
  const { days, months } = interval(rule);
  if (days !== undefined) return plusDays(rule.firstDue, index * days);
  return monthDay(
    rule.firstDue,
    index * months,
    rule.anchorDay ?? Number(rule.firstDue.slice(-2)),
  );
}
// Look up one service period in constant time for the live dashboard.
export function nominalIndex(rule: RecurringChargeRecord, today: string) {
  if (today < rule.firstDue) return;
  const { days, months } = interval(rule);
  const month = (d: string) =>
    Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7));
  const index = Math.floor(
    days !== undefined
      ? daysBetween(rule.firstDue, today) / days
      : (month(today) - month(rule.firstDue)) / months,
  );
  const candidate = dueDate(rule, index);
  return candidate > today ? index - 1 : index;
}
