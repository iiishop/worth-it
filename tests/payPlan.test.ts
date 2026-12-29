import { it, expect } from "vitest";
import { projectMonth, profileSchema } from "../src/domain/payroll";
import { computeLiveEarnings } from "../src/domain/cnCalendar";
const basic = {
  id: "primary",
  revision: 1,
  cutoff: 31,
  payDay: 15,
  monthOffset: 0,
  move: "none",
  autoPost: false,
  calendar: {},
  pay: { employer: "本单位", base: 0 },
  shifts: [
    [34200, 43200],
    [48600, 66600],
  ],
};
it("projects manual net without withholding and respects saved lunch", () => {
  const profile = profileSchema.parse({ ...basic, manualNet: 1234567 });
  const { net, withheld } = projectMonth(profile, "2026-04-01");
  expect([net, withheld]).toEqual([1234567, 0]);
  const at = (time: string) =>
    computeLiveEarnings(
      { ...profile, net },
      profile.calendar,
      Date.parse("2026-04-08T" + time + ":00+08:00"),
    ).today;
  expect(at("09:30")).toBe(0);
  expect(at("12:00")).toBe(at("13:30"));
  expect(at("18:30")).toBeGreaterThan(at("13:30"));
  expect(at("18:30")).toBe(at("20:00"));
});
import { forecast, schedule } from "../src/pages/pay/plan";
it("splits the annual payout once and shows the April bracket change", () => {
  const p = profileSchema.parse({
    ...basic,
    annual: { month: 12, bonus: 3600000 },
    pay: {
      ...basic.pay,
      base: 2000000,
      special: { rent: 150000 },
      eligible: true,
      separateBonus: true,
      contributions: [
        {
          kind: "fund",
          base: 0,
          employee: 0,
          employer: 0,
          actualEmployee: 300000,
          deductible: true,
        },
      ],
    },
  });
  const rows = forecast(p, 2026);
  expect(rows[2]).toMatchObject({ net: 1668500, rate: 3 });
  expect(rows[3]).toMatchObject({ net: 1626500, rate: 10, withheld: 73500 });
  expect(rows.reduce((a, r) => a + r.withheld + r.bonusTax, 0)).toBe(1116000);
  p.pay.separateBonus = false;
  expect(forecast(p, 2026).at(-1)?.last?.paid).toBe(1548000);
  p.pay.performanceTaxMode = "annual_bonus";
  p.pay.performance = 10000;
  expect(forecast(p, 2026)[0].gross).toBe(2000000);
  expect(schedule("22:00", "06:00", ["01:00", "02:00"])).toEqual([
    [79200, 3600],
    [7200, 21600],
  ]);
  expect(() => schedule("09:00", "18:00", ["12:00", "19:00"])).toThrow();
});
import "fake-indexeddb/auto";
import { Library } from "../src/data/library";
import { initialPlan, savePlan, StalePlan } from "../src/pages/pay/plan";
import { fields, build, template } from "../src/pages/pay/fields";
it("commits only one competing edit and reloads authoritative hours", async () => {
  const db = new Library("pay-plan"),
    other = new Library("pay-plan");
  await db.initialize();
  const plan = build({
    ...fields(),
    net: "12345.67",
    start: "09:30",
    end: "18:30",
  });
  const original = await savePlan(db, undefined, plan);
  const requests = await Promise.allSettled([
    savePlan(db, original, { ...plan, payDay: 27 }),
    savePlan(other, original, { ...plan, payDay: 28 }),
  ]);
  expect(requests.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(requests.find((r) => r.status === "rejected")?.reason).toBeInstanceOf(
    StalePlan,
  );
  other.close();
  db.close();
  await db.open();
  const saved = await db.profiles.get("primary");
  expect(saved).toMatchObject({
    revision: 2,
    manualNet: 1234567,
    shifts: basic.shifts,
  });
  expect(await db.payRuns.count()).toBe(0);
  expect(await db.cashFlows.count()).toBe(0);
  await db.delete();
});
it("keeps user rates, validates time and deduction conflicts", () => {
  const f = {
    ...fields(initialPlan()),
    manual: "",
    base: "20000",
    pensionSelf: "7",
    fundSelf: "8",
    fundUnit: "12",
    common: "40000",
  };
  const sh = template(f, "Shanghai");
  expect(sh.pensionSelf).toBe("7");
  expect(forecast(build(template(f, "Beijing")), 2026)[1].fund).toEqual(726960);
  expect(() => build({ ...f, rent: "500", mortgage: "500" })).toThrow(/房贷/);
  expect(() => build({ ...f, days: "" })).toThrow(/工作日/);
  expect(() => build({ ...f, base: "1.999" })).toThrow(/两位/);
});

import { scanDue } from "../src/data/posting";
it("checks saved authorization inside the scan across restart and competing connections", async () => {
  const a = new Library("pay-authorization"),
    b = new Library("pay-authorization");
  await a.initialize();
  const off = await savePlan(a, undefined, build({ ...fields(), net: "8100" }));
  const date = "2026-04-15";
  const run = { date, net: 810000, confirmed: true, fund: 10000 };
  await a.payRuns.bulkAdd([
    { ...run, id: "due" },
    { ...run, id: "future", date: "2026-04-16" },
    { ...run, id: "draft", confirmed: false },
  ]);
  const scan = () => Promise.all([a, b].map((db) => scanDue(db, date)));
  a.close();
  await a.open();
  await scan();
  expect(await a.cashFlows.count()).toBe(0);
  expect(await a.postings.count()).toBe(0);
  const on = await savePlan(b, off, { ...off, autoPost: true });
  await scan();
  expect(await a.cashFlows.count()).toBe(1);
  expect(await a.postings.count()).toBe(2);
  const again = await savePlan(a, on, { ...on, autoPost: false });
  await a.payRuns.add({ ...run, id: "second" });
  await scan();
  expect(await b.cashFlows.count()).toBe(1);
  await savePlan(b, again, { ...again, autoPost: true });
  await scan();
  expect(await b.cashFlows.count()).toBe(2);
  b.close();
  await a.delete();
});
it("keeps old v6 multi-shift hours on a payday-only edit", () => {
  const p = profileSchema.parse({
    ...basic,
    shifts: [
      [32400, 36000],
      [39600, 43200],
      [48600, 64800],
    ],
    pay: { ...basic.pay, base: 2000000 },
  });
  expect(build({ ...fields(p), payDay: "16" }, p).shifts).toEqual(p.shifts);
});
it("retains the Beijing limit only while using that source", () => {
  const p = build(
    template(
      {
        ...fields(),
        manual: "",
        base: "40000",
        fundSelf: "10",
        fundUnit: "10",
      },
      "Beijing",
    ),
  );
  const f = fields(profileSchema.parse(p));
  expect(f.city).toBe("Beijing");
  const edited = { ...f, fundBase: "50000" };
  expect(forecast(build(edited, p), 2026)[3].fund).toBe(726960);
  expect(forecast(build(template(edited, "custom"), p), 2026)[3].fund).toBe(
    1000000,
  );
});
it("validates overnight break schedules, rejects overlaps, and preserves legacy unordered backups", async () => {
  for (const pause of [
    ["23:30", "00:00"],
    ["23:30", "00:30"],
    ["23:45", "00:15"],
    ["00:00", "00:30"],
    ["01:00", "01:30"],
  ] as [string, string][]) {
    const parsed = profileSchema.parse({
      ...basic,
      shifts: schedule("22:00", "06:00", pause),
    });
    expect(parsed.shifts).toHaveLength(2);
  }
  for (const overlapping of [
    [
      [79200, 3600],
      [5400, 82800],
    ],
    [
      [79200, 3600],
      [1800, 5400],
    ],
  ] as [number, number][][])
    expect(() =>
      profileSchema.parse({ ...basic, shifts: overlapping }),
    ).toThrow();

  const legacyShifts: [number, number][] = [
    [28800, 36000],
    [50400, 64800],
    [39600, 43200],
  ];
  const db = new Library("legacy-unordered-shifts");
  await db.initialize();
  try {
    const saved = await savePlan(db, undefined, {
      ...initialPlan(),
      manualNet: 840000,
      shifts: legacyShifts,
    });
    const backup = await db.exportBackup(true);
    expect(db.previewBackup(backup).containsSalary).toBe(true);
    const restored = new Library("legacy-unordered-restore");
    await restored.initialize();
    try {
      await restored.importBackup(backup);
      const profile = await restored.profiles.get(saved.id);
      expect(profile?.shifts).toEqual(legacyShifts);
      expect(
        JSON.parse(await restored.exportBackup(true)).engine.profiles[0].shifts,
      ).toEqual(legacyShifts);
      const updated = await savePlan(
        restored,
        profile,
        build({ ...fields(profile!), payDay: "16" }, profile!),
      );
      expect(updated.shifts).toEqual(legacyShifts);
    } finally {
      await restored.delete();
    }
  } finally {
    await db.delete();
  }
});
