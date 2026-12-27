import { z } from "zod";
import { day } from "./model";
import { add } from "./cost";

// All money is in fen. Compare the undivided bonus against 12 × monthly thresholds.
const money = z.int().nonnegative();
const brackets = [
  [36000, 3, 0, 0],
  [144000, 10, 2520, 210],
  [300000, 20, 16920, 1410],
  [420000, 25, 31920, 2660],
  [660000, 30, 52920, 4410],
  [960000, 35, 85920, 7160],
  [Infinity, 45, 181920, 15160],
];
export function bracket(amount: number) {
  const index = brackets.findIndex(([limit]) => amount <= limit * 100);
  return {
    rate: brackets[index][1],
    threshold: (brackets[index - 1]?.[0] ?? 0) * 100,
  };
}
export function tax(amount: number, bonus = false) {
  money.parse(amount);
  const [, rate, quick, monthly] = brackets.find(
    ([limit]) => amount <= limit * 100,
  )!;
  return (
    Number((BigInt(amount) * BigInt(rate) + 50n) / 100n) -
    (bonus ? monthly : quick) * 100
  );
}
export function compareBonus(balance: number, bonus: number) {
  return {
    merged: tax(Math.max(0, add(balance, bonus))),
    separate: add(tax(Math.max(0, balance)), tax(bonus, true)),
  };
}
export function medical(outOfPocket: number) {
  return Math.min(8000000, Math.max(0, money.parse(outOfPocket) - 1500000));
}
export function childDeduction(born: string, date: string, half: boolean) {
  const month = (d: string) =>
    Number(day.parse(d).slice(0, 4)) * 12 + Number(d.slice(5, 7));
  const age = month(date) - month(born);
  if (age < 0) throw RangeError("出生月份晚于申报月份");
  const amount = half ? 100000 : 200000;
  return age < 36 ? { infant: amount } : { education: amount };
}
// Historical reference cards only. Missing rates require explicit input.
export const cityReferences = {
  Beijing: {
    fund: {
      from: "2026-07-01",
      to: "2027-06-30",
      min: 254000,
      max: 3634800,
      rateRange: [500, 1200],
    },
    source: "https://banshi.beijing.gov.cn/ftzcjd/202608/t20260831_428686.html",
  },
  Shanghai: {
    employee: {
      asOf: "2022-11",
      pension: 800,
      medical: 200,
      unemployment: 50,
      injury: 0,
    },
    employer: {
      asOf: "2024-03",
      pension: 1600,
      medical: 900,
      unemployment: 50,
      injury: null,
      includesMaternity: true,
    },
  },
  Guangzhou: null,
  Shenzhen: null,
  Hangzhou: null,
} as const;
const rate = money.max(10000);
const insurance = z.strictObject({
  kind: z.enum([
    "fund",
    "supplementaryFund",
    "pension",
    "medical",
    "unemployment",
    "injury",
    "maternity",
  ]),
  base: money,
  min: money.optional(),
  max: money.optional(),
  employee: rate,
  employer: rate,
  employeeFixed: money.default(0),
  employerFixed: money.default(0),
  actualEmployee: money.optional(),
  actualEmployer: money.optional(),
  rounding: z.enum(["fen", "yuan", "floorYuan", "floorFen"]).default("fen"),
  deductible: z.boolean().default(false),
  includesMaternity: z.boolean().default(false),
});
export function contribution(value: z.input<typeof insurance>) {
  const r = insurance.parse(value);
  const lower = r.min ?? 0,
    upper = r.max ?? Number.MAX_SAFE_INTEGER;
  if (lower > upper) throw RangeError("无效缴费范围");
  const base = Math.min(upper, Math.max(lower, r.base));
  const unit = r.rounding === "yuan" || r.rounding === "floorYuan" ? 100n : 1n;
  const divisor = unit * 10000n;
  const round = r.rounding.startsWith("floor") ? 0n : divisor / 2n;
  const side = (bps: number, fixed: number) =>
    add(Number(((BigInt(base) * BigInt(bps) + round) / divisor) * unit), fixed);
  return {
    base,
    employee: r.actualEmployee ?? side(r.employee, r.employeeFixed),
    employer: r.actualEmployer ?? side(r.employer, r.employerFixed),
  };
}
const special = z
  .strictObject({
    rent: money.max(150000).default(0),
    mortgage: money.max(100000).default(0),
    shared: z.boolean().default(false),
    elder: money.max(300000).default(0),
    education: money.default(0),
    infant: money.default(0),
    continuing: money.default(0),
  })
  .refine((s) => !(s.rent && s.mortgage) && (!s.shared || s.elder <= 150000));
export const pay = z.strictObject({
  date: day,
  employer: z.string().min(1),
  base: money,
  allowance: money.default(0),
  overtime: money.default(0),
  absence: money.default(0),
  performance: money.default(0),
  performanceTaxMode: z
    .enum(["pre_tax_monthly", "post_tax_net", "annual_bonus"])
    .default("pre_tax_monthly"),
  bonus: money.default(0),
  eligible: z.boolean().default(false),
  separateBonus: z.boolean().default(false),
  postTax: money.default(0),
  exempt: money.default(0),
  otherDeduction: money.default(0),
  relief: money.default(0),
  actualTax: money.optional(),
  firstEmployment: z.boolean().default(false),
  contributions: z.array(insurance).default([]),
  special: special.prefault({}),
});
export type PayInput = z.input<typeof pay>;
interface EmployerTotals {
  date: string;
  employer: string;
  balance: number;
  paid: number;
  relief: number;
}
export interface Ytd extends EmployerTotals {
  // Keep the current employer at the top level for older saved payslips.
  others?: EmployerTotals[];
  bonusUsed: boolean;
  housing?: "rent" | "mortgage";
}
export function projectPay(value: PayInput, previous?: Ytd) {
  const p = pay.parse(value);
  if (previous && previous.date > p.date)
    throw RangeError("请按实发日期顺序计算");
  const year = p.date.slice(0, 4);
  const annual = previous?.date.startsWith(year) ? previous : undefined;
  const accounts = new Map(annual?.others?.map((row) => [row.employer, row]));
  if (annual) {
    const { employer, date, balance, relief, paid } = annual;
    accounts.set(employer, { employer, date, balance, relief, paid });
  }
  const prior = accounts.get(p.employer);
  accounts.delete(p.employer);
  const months =
    Number(p.date.slice(5, 7)) -
    (prior
      ? Number(prior.date.slice(5, 7))
      : p.firstEmployment
        ? 0
        : Number(p.date.slice(5, 7)) - 1);
  const candidate = add(
    p.separateBonus ? p.bonus : 0,
    p.performanceTaxMode === "annual_bonus" ? p.performance : 0,
  );
  const separate =
    p.eligible && !annual?.bonusUsed && year <= "2027" ? candidate : 0;
  const bonusTax = tax(separate, true);
  let personal = 0,
    company = 0,
    fund = 0,
    deductible = 0;
  const merged = p.contributions.some(
    (c) => c.kind === "medical" && c.includesMaternity,
  );
  for (const rule of p.contributions) {
    if (merged && rule.kind === "maternity") continue;
    const { employee, employer } = contribution(rule);
    personal = add(personal, employee);
    company = add(company, employer);
    if (rule.deductible) deductible = add(deductible, employee);
    if (rule.kind === "fund" || rule.kind === "supplementaryFund")
      fund = add(fund, add(employee, employer));
  }
  const gross = [
    p.base,
    p.allowance,
    p.overtime,
    p.performance,
    p.bonus,
    -p.absence,
  ].reduce(add);
  const s = p.special;
  const housing = s.rent ? "rent" : s.mortgage ? "mortgage" : annual?.housing;
  if (annual?.housing && housing !== annual.housing)
    throw RangeError("租房和房贷不可同年申报");
  // Deduction inputs represent new claims on this payment, not repeated YTD totals.
  const balance = [
    prior?.balance ?? 0,
    gross,
    -separate,
    p.performanceTaxMode === "post_tax_net" ? -p.performance : 0,
    -p.exempt,
    -months * 500000,
    -deductible,
    -s.rent,
    -s.mortgage,
    -s.elder,
    -s.education,
    -s.infant,
    -s.continuing,
    -p.otherDeduction,
  ].reduce(add);
  const taxable = Math.max(0, balance),
    relief = add(prior?.relief ?? 0, p.relief);
  const liability = Math.max(0, tax(taxable) - relief),
    already = prior?.paid ?? 0;
  const withheld = p.actualTax ?? Math.max(0, liability - already);
  const paid = add(already, withheld);
  const net = [gross, -personal, -p.postTax, -withheld, -bonusTax].reduce(add);
  const ytd: Ytd = {
    date: p.date,
    employer: p.employer,
    balance,
    relief,
    paid,
    housing,
    others: Array.from(accounts.values()),
    bonusUsed: !!(annual?.bonusUsed || separate),
  };
  return {
    gross,
    taxable,
    withheld,
    paid,
    bonusTax,
    net,
    personal,
    company,
    fund,
    ytd,
    fallback: candidate > separate,
    overpaid: Math.max(0, paid - liability),
    needsReview: net < 0,
  };
}
