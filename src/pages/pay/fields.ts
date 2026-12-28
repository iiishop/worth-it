import { type PayrollProfile } from "../../domain/payroll";
import { cityReferences, contribution } from "../../domain/salary";
import { clockTime, initialPlan, schedule } from "./plan";
import { formatMoney } from "../../domain/cost";

export const modes = {
  pre_tax_monthly: "税前并入当月",
  post_tax_net: "税后实发",
  annual_bonus: "归入全年一次性奖金",
};
export const kinds = {
  pension: "养老",
  medical: "医疗",
  unemployment: "失业",
  injury: "工伤",
  maternity: "生育",
  fund: "住房公积金",
  supplementaryFund: "补充公积金",
};
export const extras = {
  rent: "租房",
  mortgage: "房贷",
  elder: "赡养老人",
  education: "子女教育",
  infant: "婴幼儿照护",
  continuing: "继续教育",
};
export type Fields = Record<string, string>;
const amount = (n?: number) => (n ? formatMoney(n) : "");
export function fields(p = initialPlan()) {
  const { pay, shifts: s } = p;
  const f: Fields = {
    potBalanceId: p.potBalanceId ?? "",
    manual: p.manualNet !== undefined ? "yes" : "",
    net: amount(p.manualNet),
    base: amount(pay.base),
    allowance: amount(pay.allowance),
    performance: amount(pay.performance),
    mode: pay.performanceTaxMode,
    bonus: amount(p.annual?.bonus),
    month: String(p.annual?.month ?? 12),
    eligible: pay.eligible ? "yes" : "",
    separate: pay.separateBonus ? "yes" : "",
    start: clockTime(s[0]?.[0] ?? 32400),
    end: clockTime(s.at(-1)?.[1] ?? 64800),
    break: s.length === 2 ? "yes" : "",
    from: clockTime(s[0]?.[1] ?? 43200),
    to: clockTime(s[1]?.[0] ?? 48600),
    days: (p.calendar.weekdays ?? [1, 2, 3, 4, 5]).join(""),
    cutoff: String(p.cutoff),
    payDay: String(p.payDay),
    offset: String(p.monthOffset),
    move: p.move,
    auto: p.autoPost ? "yes" : "",
    city:
      p.contributionSource ??
      (pay.contributions.some(
        (c) =>
          c.kind === "fund" &&
          c.min === cityReferences.Beijing.fund.min &&
          c.max === cityReferences.Beijing.fund.max,
      )
        ? "Beijing"
        : "custom"),
  };
  for (const key of Object.keys(extras) as (keyof typeof extras)[])
    f[key] = amount(pay.special[key]);
  for (const r of pay.contributions) {
    f[r.kind + "Base"] = formatMoney(r.base);
    f[r.kind + "Self"] = formatMoney(r.employee);
    f[r.kind + "Unit"] = formatMoney(r.employer);
    f[r.kind + "Actual"] =
      r.actualEmployee === undefined ? "" : formatMoney(r.actualEmployee);
  }
  return f;
}
export function template(f: Fields, city: string) {
  const next: Fields = { ...f, city, verified: "" };
  // Keep a separate set of rate overrides for each source.
  for (const k of Object.keys(kinds)) {
    for (const suffix of ["Self", "Unit", "Base", "Actual"]) {
      const key = k + suffix;
      next[f.city + key] = f[key] ?? "";
      next[key] = f[city + key] ?? f["custom" + key] ?? f[key] ?? "";
    }
  }
  if (city === "Shanghai") {
    const { employee, employer } = cityReferences.Shanghai;
    for (const k of ["pension", "medical", "unemployment"] as const) {
      next[k + "Self"] ||= formatMoney(employee[k]);
      next[k + "Unit"] ||= formatMoney(employer[k]);
    }
  }
  return next;
}
function money(s: string | undefined, label: string) {
  if (!s) return 0;
  if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(s))
    throw Error(label + "请填非负金额，最多两位小数");
  return Math.round(Number(s) * 100);
}
export function build(f: Fields, source = initialPlan()) {
  const p = structuredClone(source);
  // A compact lunch editor cannot reconstruct arbitrary imported intervals.
  const original = fields(source);
  if (["start", "end", "break", "from", "to"].some((k) => f[k] !== original[k]))
    p.shifts = schedule(f.start, f.end, f.break ? [f.from, f.to] : undefined);
  if (!f.days) throw Error("至少选择一个工作日");
  p.calendar.weekdays = f.days.split("").map(Number);
  p.cutoff = Number(f.cutoff);
  p.payDay = Number(f.payDay);
  p.monthOffset = f.offset === "1" ? 1 : 0;
  p.move = f.move as PayrollProfile["move"];
  p.potBalanceId = f.potBalanceId || undefined;
  p.autoPost = !!f.auto;
  if (f.manual) {
    p.manualNet = money(f.net, "到手");
    if (!p.manualNet) throw Error("请填写税后到手金额");
    p.pay = initialPlan().pay;
    delete p.annual;
    delete p.contributionSource;
    return p;
  }
  delete p.manualNet;
  if (f.city === "Beijing" || f.city === "Shanghai")
    p.contributionSource = f.city;
  else delete p.contributionSource;
  const a = p.pay;
  a.base = money(f.base, "税前月薪");
  if (!a.base) throw Error("请填写税前月薪");
  a.allowance = money(f.allowance, "补贴");
  a.performance = money(f.performance, "绩效");
  a.performanceTaxMode = f.mode as keyof typeof modes;
  a.eligible = !!f.eligible;
  a.separateBonus = !!f.separate;
  p.annual = { month: Number(f.month), bonus: money(f.bonus, "年终奖") };
  for (const k of Object.keys(extras) as (keyof typeof extras)[])
    a.special[k] = money(f[k], extras[k]);
  if (a.special.rent && a.special.mortgage)
    throw Error("租房和房贷不能同年申报，请清空一项");
  if (
    a.special.rent > 150000 ||
    a.special.mortgage > 100000 ||
    a.special.elder > (a.special.shared ? 150000 : 300000)
  )
    throw Error("请核对租房、房贷或赡养老人的月扣除上限");
  a.contributions = [];
  for (const kind of Object.keys(kinds) as (keyof typeof kinds)[]) {
    const old = source.pay.contributions.find((c) => c.kind === kind);
    const label = kinds[kind];
    const actual = f[kind + "Actual"];
    const employee = money(f[kind + "Self"], label),
      employer = money(f[kind + "Unit"], label);
    if (employee > 10000 || employer > 10000)
      throw Error(label + "比例不能超过 100%");
    if (!employee && !employer && !actual && !old && !f[kind + "Base"])
      continue;
    const r = {
      employeeFixed: 0,
      employerFixed: 0,
      rounding: "fen" as const,
      deductible: true,
      includesMaternity: false,
      ...old,
      kind,
      base: money(f[kind + "Base"] || f.common || f.base, label),
      employee,
      employer,
      actualEmployee: actual ? money(actual, label) : undefined,
    };
    if (kind === "fund" && f.city === "Beijing") {
      const {
        min,
        max,
        rateRange: [low, high],
      } = cityReferences.Beijing.fund;
      if ([employee, employer].some((v) => v && (v < low || v > high)))
        throw Error("北京公积金参考比例为 5% 至 12%");
      Object.assign(r, { min, max });
    }
    if (
      kind === "fund" &&
      original.city === "Beijing" &&
      f.city !== "Beijing"
    ) {
      delete r.min;
      delete r.max;
    }
    contribution(r);
    a.contributions.push(r);
  }
  return p;
}
