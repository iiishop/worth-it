import { it, expect } from "vitest";
import {
  projectPay,
  compareBonus,
  tax,
  medical,
  contribution,
  childDeduction,
  type PayInput,
} from "../src/domain/salary";
const base = { date: "2026-01-10", employer: "A", base: 2000000 };
const fund = {
  kind: "fund" as const,
  base: 2000000,
  employee: 1000,
  employer: 1000,
  deductible: true,
};
it("matches all twelve cutoffs and resumes YTD from a serialized prior payslip", () => {
  let state,
    cash = 0;
  for (let i = 1; i <= 12; i++) {
    const r = projectPay(
      {
        ...base,
        date: "2026-" + String(i).padStart(2, "0") + "-10",
        contributions: [fund, { ...fund, kind: "pension", employee: 500 }],
        special: { rent: 150000 },
      },
      state,
    );
    expect([r.taxable, r.withheld, r.net, r.fund, r.ytd.paid]).toEqual([
      1050000 * i,
      (i < 4 ? 315 : i === 4 ? 735 : 1050) * 100,
      (i < 4 ? 16685 : i === 4 ? 16265 : 15950) * 100,
      400000,
      [315, 630, 945, 1680, 2730, 3780, 4830, 5880, 6930, 7980, 9030, 10080][
        i - 1
      ] * 100,
    ]);
    state = JSON.parse(JSON.stringify(r.ytd));
    cash += r.net;
  }
  expect(cash).toBe(19392000);
});
it("uses exact thresholds and compares annual totals before clipping", () => {
  for (const [i, limit] of [
    36000, 144000, 300000, 420000, 660000, 960000,
  ].entries()) {
    const expected = [1080, 11880, 43080, 73080, 145080, 250080][i] * 100;
    expect(tax(limit * 100)).toBe(expected);
    expect(tax(limit * 100 + 1)).toBe(expected);
  }
  expect(compareBonus(12600000, 3600000)).toEqual({
    merged: 1548000,
    separate: 1116000,
  });
  expect(compareBonus(-3600000, 3600001)).toEqual({
    merged: 0,
    separate: 339000,
  });
  expect(() => tax(Number.MAX_SAFE_INTEGER + 1)).toThrow();
});
it("shares annual allowance, handles net performance, same month, expiry and new year", () => {
  const p = { ...base, performance: 100000, bonus: 50000, eligible: true };
  expect(projectPay(p).taxable).toBe(1650000);
  expect(
    projectPay({ ...p, performanceTaxMode: "post_tax_net" }),
  ).toMatchObject({ taxable: 1550000, net: 2103500 });
  const separate: PayInput = {
    ...p,
    performanceTaxMode: "annual_bonus",
    separateBonus: true,
  };
  const a = projectPay(separate);
  expect(a).toMatchObject({ taxable: 1500000, bonusTax: 4500, net: 2100500 });
  expect(projectPay(separate, a.ytd)).toMatchObject({
    fallback: true,
    taxable: 3650000,
  });
  expect(projectPay({ ...separate, date: "2027-01-01" }, a.ytd).net).toBe(
    a.net,
  );
  expect(projectPay({ ...separate, date: "2028-01-01" }).fallback).toBe(true);
  expect(projectPay({ ...separate, eligible: false }).fallback).toBe(true);
  expect(projectPay({ ...separate, employer: "B" }, a.ytd).fallback).toBe(true);
  expect(() => projectPay({ ...base, date: "2026-01-01" }, a.ytd)).toThrow();
});
it("uses actuals and separate rounding per side and excludes merged maternity", () => {
  expect(
    contribution({ ...fund, min: 2000001, employeeFixed: 300 }),
  ).toMatchObject({ base: 2000001, employee: 200300 });
  expect(
    contribution({ ...fund, max: 1999999, rounding: "floorYuan" }),
  ).toMatchObject({ employee: 199900 });
  expect(
    contribution({
      ...fund,
      max: 1999999,
      actualEmployee: 123,
      actualEmployer: 456,
    }),
  ).toMatchObject({ employee: 123, employer: 456 });
  expect(contribution({ ...fund, base: 1050, rounding: "yuan" }).employee).toBe(
    100,
  );
  expect(() => contribution({ ...fund, max: 1, min: 2 })).toThrow();
  const r = projectPay({
    ...base,
    contributions: [
      { ...fund, kind: "medical", includesMaternity: true, deductible: false },
      { ...fund, kind: "maternity" },
    ],
  });
  expect(r.personal).toBe(200000);
  expect(r.taxable).toBe(1500000);
});
it("limits special deductions, tracks nonrefundable overpayment, first employment and adjustments", () => {
  expect(childDeduction("2023-02-01", "2026-01-01", true)).toEqual({
    infant: 100000,
  });
  expect(childDeduction("2023-02-01", "2026-02-01", false)).toEqual({
    education: 200000,
  });
  expect(medical(1500000)).toBe(0);
  expect(medical(10000000)).toBe(8000000);
  expect(() =>
    projectPay({ ...base, special: { rent: 80000, mortgage: 100000 } }),
  ).toThrow();
  expect(() =>
    projectPay({ ...base, special: { elder: 150001, shared: true } }),
  ).toThrow();
  const may = { ...base, date: "2026-05-01", base: 1000000 };
  expect(projectPay(may).withheld).toBe(15000);
  expect(projectPay({ ...may, firstEmployment: true }).withheld).toBe(0);
  const a = projectPay({
    ...base,
    actualTax: 50000,
    allowance: 10000,
    overtime: 20000,
    absence: 30000,
    postTax: 10000,
    exempt: 10000,
    otherDeduction: 10000,
    relief: 1000,
    special: {
      elder: 300000,
      education: 200000,
      infant: 100000,
      continuing: 40000,
      mortgage: 100000,
    },
  });
  expect(a).toMatchObject({ taxable: 740000, net: 1940000 });
  expect(
    projectPay({ ...base, base: 0, date: "2026-02-01" }, a.ytd),
  ).toMatchObject({ withheld: 0, overpaid: 43800 });
});
it("rejects incompatible YTD housing claims and handles leap-year child eligibility by month", () => {
  expect(() => childDeduction("2027-01-01", "2026-01-01", false)).toThrow();
  const { ytd } = projectPay({ ...base, special: { rent: 80000 } });
  expect(() =>
    projectPay(
      { ...base, date: "2026-02-01", special: { mortgage: 100000 } },
      ytd,
    ),
  ).toThrow();
  expect(projectPay({ ...base, date: "2026-02-01" }, ytd).ytd.housing).toBe(
    "rent",
  );
});
it("retains each employer's balance across serialized A/B/A runs and shares only annual elections", () => {
  const pay = { date: "2026-01-01", employer: "A", base: 1000000 };
  const a = projectPay(pay);
  const b = projectPay(
    {
      ...pay,
      date: "2026-01-02",
      employer: "B",
      bonus: 50000,
      eligible: true,
      separateBonus: true,
    },
    a.ytd,
  );
  const again = projectPay(
    { ...pay, date: "2026-01-03" },
    JSON.parse(JSON.stringify(b.ytd)),
  );
  expect(again).toMatchObject({
    taxable: 1500000,
    withheld: 30000,
    paid: 45000,
    ytd: { bonusUsed: true },
  });
  const next = projectPay(
    {
      ...pay,
      employer: "B",
      date: "2026-02-01",
      bonus: 100000,
      eligible: true,
      separateBonus: true,
    },
    again.ytd,
  );
  expect(next).toMatchObject({
    fallback: true,
    taxable: 1100000,
    withheld: 18000,
  });
  expect(projectPay({ ...pay, date: "2027-01-01" }, next.ytd)).toMatchObject({
    withheld: 15000,
    ytd: { bonusUsed: false },
  });
});
