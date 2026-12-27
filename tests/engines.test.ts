import "fake-indexeddb/auto";
import { periods, currentDue } from "../src/domain/recurring";
import { openingCost } from "../src/data/posting";
import { cashFlowSummary } from "../src/domain/cashflow";
import { planBase } from "../src/services/exchange";
import { item } from "./item";
import { profileSchema, projectMonth } from "../src/domain/payroll";
import Dexie from "dexie";
import { it, expect } from "vitest";
import { Library } from "../src/data/library";
import { withFixedCosts, scanDue } from "../src/data/posting";
import {
  dailyLivingCost,
  reminders,
  dueDate,
  chargeSchema,
} from "../src/domain/recurring";
const rent = {
  id: "rent",
  name: "租金",
  firstDue: "2024-01-31",
  unit: "month" as const,
  amountMinor: 2000,
  currency: "USD" as const,
  shareBps: 5000,
  ownerId: "self",
  autoPost: true,
  active: true,
  skip: ["2024-03-31"],
};
const fx = () => ({
  baseCurrency: "CNY" as const,
  fxRateToBase: "7.24",
  source: "fixture",
  date: "2024-01-31",
  manual: false,
});
it("backfills once across connections, restart and v6 restore, preserving skipped and locked periods", async () => {
  const a = new Library("posting"),
    b = new Library("posting");
  await a.initialize();
  await a.charges.add(rent);
  await a.payRuns.add({
    id: "secret",
    date: "2024-02-01",
    net: 500000,
    fund: 30000,
    confirmed: true,
  });
  await scanDue(a, "2024-03-31");
  expect(await a.postings.count()).toBe(3);
  await Promise.all([a, b].map((db) => scanDue(db, "2024-04-29", fx)));
  b.close();
  expect(await a.postings.count()).toBe(5);
  const full = await a.exportBackup(true);
  const redacted = await a.exportBackup();
  expect(redacted).not.toContain("secret");
  expect(JSON.parse(full).version).toBe(6);
  await a.importBackup(redacted);
  expect(await a.postings.count()).toBe(3);
  await a.importBackup(full);
  a.close();
  await a.open();
  expect((await scanDue(a, "2024-04-29", fx)).added).toBe(0);
  await a.charges.update("rent", {
    amountMinor: 5000,
    skip: [],
    active: false,
  });
  await scanDue(a, "2024-04-29", () => {
    throw Error("reprice");
  });
  const rows = await a.postings.toArray();
  expect(rows).toHaveLength(5);
  expect(rows.map((r) => r.amount).sort((a, b) => a - b)).toEqual([
    0, 7240, 7240, 30000, 500000,
  ]);
  expect(
    Array.from({ length: 29 }, (_, i) =>
      dailyLivingCost(
        0,
        rows,
        new Date(Date.UTC(2024, 0, 31 + i)).toISOString().slice(0, 10),
      ),
    ).reduce((a, b) => a + b),
  ).toBe(7240);
  const invalid = JSON.parse(full);
  invalid.engine.postings.push(invalid.engine.postings[0]);
  await expect(a.importBackup(JSON.stringify(invalid))).rejects.toThrow();
  expect(await a.postings.count()).toBe(5);
  await a.delete();
});
it("retains anchor and excludes skipped reminders", () => {
  expect(dueDate(rent, 1)).toBe("2024-02-29");
  expect(dueDate({ ...rent, unit: "year", firstDue: "2024-02-29" }, 4)).toBe(
    "2028-02-29",
  );
  expect(reminders([rent], "2024-03-28")).toEqual([]);
  expect(reminders([rent], "2024-02-28")).toHaveLength(1);
  expect(() =>
    chargeSchema.parse({ ...rent, unit: "days", step: 0 }),
  ).toThrow();
});
it("supports every cadence, price revisions, inclusive end dates and precise refunds", async () => {
  for (const [unit, date] of Object.entries({
    week: "2024-02-07",
    days: "2024-02-02",
    quarter: "2024-04-30",
    halfYear: "2024-07-31",
  })) {
    expect(dueDate(chargeSchema.parse({ ...rent, unit, step: 2 }), 1)).toBe(
      date,
    );
  }
  expect(dueDate(rent, 0)).toBe(rent.firstDue);
  expect(() => dueDate(rent, -1)).toThrow();
  expect(dueDate({ ...rent, firstDue: "2025-01-31" }, 1)).toBe("2025-02-28");
  const rule = {
    ...rent,
    anchorDay: 31,
    currency: "CNY" as const,
    prices: [
      { from: "2024-02-01", amountMinor: 3000 },
      { from: "2024-03-01", amountMinor: 4000 },
    ],
    endInclusive: "2024-02-29",
  };
  expect([...periods(rule, "2024-12-31")].map((p) => p.amountMinor)).toEqual([
    2000, 3000,
  ]);
  expect(reminders([rule, { ...rule, id: "b" }], "2024-02-27")).toHaveLength(2);
  const db = new Library("prices");
  await db.charges.bulkAdd([rule, { ...rule, id: "manual", autoPost: false }]);
  await db.payRuns.add({
    id: "p",
    date: "2024-01-01",
    net: 1,
    confirmed: false,
  });
  await db.initialize();
  expect((await scanDue(db, "2024-03-01")).pending).toHaveLength(2);
  const rows = await db.postings.toArray();
  expect(rows.map((p) => p.amount)).toEqual([1000, 1500]);
  expect(
    dailyLivingCost(
      1,
      rows.map((p) => ({ ...p, refund: 130 })),
      "2024-01-31",
    ),
  ).toBe(31);
  await db.delete();
});
it("withholds break-even estimates for unpriced active periods, and rolls back failed inserts", async () => {
  const db = new Library("opening");
  await db.initialize();
  await db.charges.add({ ...rent, endInclusive: "2024-02-29" });
  expect(await openingCost(db, "2024-02-01")).toBeNull();
  const fail = (_key: unknown, row: { date: string }) => {
    if (row.date === "2024-02-29") throw Error("abort");
  };
  db.postings.hook("creating", fail);
  await expect(scanDue(db, "2024-02-29", fx)).rejects.toThrow("abort");
  expect(await db.postings.count()).toBe(0);
  expect(await db.cashFlows.count()).toBe(0);
  db.postings.hook("creating").unsubscribe(fail);
  expect(await openingCost(db, "2024-02-01", fx)).toBe(250);
  expect(await openingCost(db, "2024-03-31")).toBe(0);
  await db.delete();
});
it("keeps plan references consistent with category and owner changes", async () => {
  const db = new Library("references");
  await db.initialize();
  const custom = {
    ...(await db.categories.get("other"))!,
    id: "c",
    name: "订阅",
    builtin: false,
    order: 20,
  };
  await db.saveCategory(custom);
  await db.charges.add({ ...rent, ownerId: "partner", categoryId: "c" });
  await expect(db.removeCategory("c")).rejects.toThrow();
  await db.moveToOtherAndRemove("c");
  await db.moveToSelfAndRemoveOwner("partner");
  expect(await db.charges.get("rent")).toMatchObject({
    ownerId: "self",
    categoryId: "other",
  });
  const invalid = JSON.parse(await db.exportBackup());
  invalid.engine.charges[0].ownerId = "missing";
  await expect(db.importBackup(JSON.stringify(invalid))).rejects.toThrow();
  await db.delete();
});
it("posts locked cash and salary once, preserves receipts across v6 and base changes", async () => {
  const db = new Library("cash"),
    other = new Library("cash");
  await db.initialize();
  const date = "2026-01-31";
  await db.charges.add({
    ...rent,
    firstDue: date,
    endInclusive: date,
    tags: ["房租"],
  });
  await db.fxCache.put({
    currency: "USD",
    baseCurrency: "CNY",
    date,
    checkedOn: date,
    rateToBase: "7.24",
  });
  await db.payRuns.add({
    id: "pay1",
    date,
    net: 123456,
    confirmed: true,
    fund: 20000,
  });
  await Promise.all([db.initialize(), other.initialize()]);
  other.close();
  const flows = await db.cashFlows.toArray();
  expect(flows).toHaveLength(2);
  const receipts = await db.postings.toArray();
  expect(withFixedCosts(0, receipts, flows, date, "partner")).toBe(0);
  expect(withFixedCosts(0, receipts, flows, date, "self", "其他")).toBe(0);
  expect(withFixedCosts(0, receipts, flows, date, "self", "房租")).toBe(259);
  expect(cashFlowSummary([], flows, date, date)).toEqual({
    livingCents: 7240,
    incomeCents: 123456,
    nonLivingCents: 0,
    netCents: 116216,
  });
  expect(await openingCost(db, date)).toBe(259);
  await db.captureNetWorth(date);
  const redacted = JSON.parse(await db.exportBackup());
  expect(redacted.cashFlows).toHaveLength(1);
  expect(redacted.netWorthSnapshots).toHaveLength(0);
  const full = await db.exportBackup(true);
  for (const patch of [
    [],
    [flows[0]],
    flows.map((f) => ({ ...f, amountCents: 1 })),
  ]) {
    await expect(
      db.importBackup(
        JSON.stringify({ ...JSON.parse(full), cashFlows: patch }),
      ),
    ).rejects.toThrow();
  }
  await db.importBackup(full);
  await db.initialize();
  expect(await db.cashFlows.toArray()).toEqual(flows);
  await (
    await planBase(db, "USD", async () => ({ rate: "0.14", source: "fixture" }))
  ).apply();
  expect(await openingCost(db, date)).toBe(36);
  await db.importBackup(await db.exportBackup(true));
  await (await planBase(db, "CNY")).apply();
  expect(await openingCost(db, date)).toBe(259);
  await db.delete();
});
it("defers CNY pay until a historical lock exists, validates links and keeps restricted funds separate", async () => {
  const db = new Library("fx-pay");
  await db.initialize();
  await db.saveSettings({ baseCurrency: "JPY" });
  const date = "2026-02-03";
  await db.payRuns.add({
    id: "p",
    date,
    net: 5000,
    fund: 100,
    confirmed: true,
  });
  await db.fxCache.put({
    currency: "CNY",
    baseCurrency: "JPY",
    date: "2026-02-04",
    checkedOn: "2026-02-04",
    rateToBase: "20",
  });
  expect((await scanDue(db, date)).pending).toHaveLength(1);
  expect(await db.cashFlows.count()).toBe(0);
  expect(
    (
      await scanDue(db, date, () => ({
        date,
        source: "manual",
        manual: true,
        baseCurrency: "JPY",
        fxRateToBase: "21",
      }))
    ).added,
  ).toBe(1);
  const [flow] = await db.cashFlows.toArray();
  expect(cashFlowSummary([], [flow], date, date).incomeCents).toBe(1050);
  await expect(db.saveCashFlow(flow)).rejects.toThrow();
  await db.charges.add({ ...rent, ownerId: "missing" });
  await expect(scanDue(db, date)).rejects.toThrow();
  await db.delete();
});
it("uses all three daily cost components, including instant spend, and detects missing flows", async () => {
  const db = new Library("cost");
  await db.initialize();
  const date = "2026-01-31";
  await db.charges.add({
    ...rent,
    firstDue: date,
    currency: "CNY",
    categoryId: "other",
    amountMinor: 5600,
  });
  await db.saveItem({
    ...item,
    itemKind: "instant",
    purchaseDate: date,
    purchasePrice: 550,
  });
  expect(await openingCost(db, date)).toBe(650);
  await db.cashFlows.clear();
  const [receipt] = await db.postings.toArray();
  expect((await scanDue(db, date)).pending).toEqual([receipt.periodKey]);
  expect(await openingCost(db, date)).toBeNull();
  expect(await db.postings.toArray()).toEqual([receipt]);
  expect(await db.cashFlows.count()).toBe(0);
  expect(withFixedCosts(0, [receipt], [], date)).toBeNull();
  await db.delete();
});
it("restores sensitive schedules only on opt-in and separates service and tax year", async () => {
  const profile = profileSchema.parse({
    id: "job",
    revision: 1,
    pay: { employer: "private", base: 1000000 },
    cutoff: 25,
    payDay: 3,
    monthOffset: 1,
    move: "before",
    shifts: [
      [34200, 43200],
      [48600, 66600],
    ],
    calendar: { weekdays: [1, 2, 3, 4, 5, 6] },
    autoPost: true,
  });
  expect(() =>
    profileSchema.parse({ ...profile, calendar: { longWeek: "2026-01-04" } }),
  ).toThrow();
  expect(
    profileSchema.parse({
      ...profile,
      shifts: [[79200, 7200]],
      calendar: { longWeek: "2026-01-05" },
    }).shifts,
  ).toHaveLength(1);
  const r = projectMonth(profile, "2025-12-01");
  expect(r).toMatchObject({
    date: "2025-12-31",
    nominal: "2026-01-03",
    start: "2025-11-26",
    end: "2025-12-26",
    net: 985000,
  });
  expect(() =>
    profileSchema.parse({
      ...profile,
      shifts: [
        [1, 5],
        [3, 6],
      ],
    }),
  ).toThrow();
  const db = new Library("profiles");
  await db.initialize();
  await db.profiles.add(profile);
  const full = await db.exportBackup(true);
  expect(db.previewBackup(full).containsSalary).toBe(true);
  const masked = await db.exportBackup();
  expect(masked).not.toContain("private");
  await db.importBackup(masked);
  expect(await db.profiles.count()).toBe(0);
  await db.importBackup(full);
  expect(await db.profiles.get("job")).toEqual(profile);
  expect(await db.cashFlows.count()).toBe(0);
  await db.delete();
});
it("restores a populated v5 IndexedDB ledger without losing prior manual salary or duplicating new periods", async () => {
  const old = new Dexie("upgrade5");
  old
    .version(5)
    .stores({
      cashFlows: "id,date,ownerId,linkedItemId",
      owners: "id,&name,order",
      settings: "",
      items:
        "id,categoryId,purchaseDate,status,updatedAt,ownerId,*tags,itemKind,&reorderedFrom",
      tagAffinity: "[key+tag],key",
      categoryAffinity: "[key+categoryId],key",
      holdings: "id,[market+symbol]",
      netWorthSnapshots: "date",
      marketChecks: "key",
      fxCache: "[currency+baseCurrency]",
      categories: "id,&name,order",
    });
  const db = new Library("upgrade5");
  const prior = {
    id: "manual",
    direction: "income",
    category: "salary",
    date: "2026-01-30",
    currency: "CNY",
    baseCurrency: "CNY",
    fxRateToBase: "1",
    amountCents: 1000,
    tags: [],
    ownerId: "self",
  };
  await old.table("cashFlows").add(prior);
  await old
    .table("owners")
    .add({
      id: "self",
      name: "我的",
      icon: "user",
      colorToken: "warm",
      isBuiltIn: true,
      order: 0,
    });
  old.close();
  await db.initialize();
  expect(await db.cashFlows.toArray()).toEqual([prior]);
  expect(JSON.parse(await db.exportBackup()).cashFlows).toEqual([]);
  expect(JSON.parse(await db.exportBackup(true)).cashFlows).toEqual([prior]);
  expect(
    db.cashFlows.schema.indexes.find((i) => i.name === "periodKey")?.unique,
  ).toBe(true);
  await db.delete();
});

const monthly = {
  ...rent,
  firstDue: "2026-01-01",
  currency: "CNY" as const,
  shareBps: 10000,
  amountMinor: 31000,
  skip: [],
};
it("rejects unrepresentable next dates before replacing data and isolates an already stored bad rule", async () => {
  const db = new Library("bad-interval");
  await db.initialize();
  await db.saveItem(item);
  const valid = await db.exportBackup();
  const broken = { ...monthly, unit: "days" as const, step: 9999999 };
  for (const rule of [
    broken,
    { ...monthly, step: Number.MAX_SAFE_INTEGER },
    { ...monthly, firstDue: "9999-12-31" },
  ]) {
    const v = JSON.parse(valid);
    v.items = [];
    v.engine.charges.push(rule);
    const raw = JSON.stringify(v);
    expect(() => db.previewBackup(raw)).toThrow();
    await expect(db.importBackup(raw)).rejects.toThrow();
    expect(await db.items.count()).toBe(1);
  }
  await db.charges.add(broken);
  await db.initialize();
  expect(await openingCost(db, monthly.firstDue)).toBeNull();
  expect(await db.charges.get(broken.id)).toEqual(broken);
  await db.importBackup(valid);
  expect(await db.charges.count()).toBe(0);
  await db.delete();
});
it("persists a pause across a backup while keeping the paid service and bimonthly anchors", async () => {
  const db = new Library("pause-and-step");
  await db.initialize();
  await db.charges.add(monthly);
  await scanDue(db, monthly.firstDue);
  await db.charges.update(monthly.id, { active: false });
  expect(await openingCost(db, "2026-01-15")).toBe(1000);
  await scanDue(db, "2026-02-01");
  await db.importBackup(await db.exportBackup());
  await db.charges.update(monthly.id, { active: true });
  await scanDue(db, "2026-03-01");
  expect((await db.cashFlows.toArray()).map((f) => f.date)).toEqual([
    "2026-01-01",
    "2026-03-01",
  ]);
  expect(await openingCost(db, "2026-02-10")).toBe(0);
  const bimonthly = {
    ...monthly,
    id: "double",
    firstDue: "2026-01-31",
    step: 2,
  };
  await db.charges.add(bimonthly);
  await scanDue(db, "2026-03-31");
  expect((await db.cashFlows.toArray()).map((f) => f.date).sort()).toEqual([
    "2026-01-01",
    "2026-01-31",
    "2026-03-01",
    "2026-03-31",
  ]);
  expect(dueDate(bimonthly, 4)).toBe("2026-09-30");
  await db.delete();
});
it("keeps a partial refund proportional to its original locked share across base switches and restore", async () => {
  const db = new Library("refund-lock"),
    date = monthly.firstDue;
  await db.initialize();
  await db.charges.add(monthly);
  await scanDue(db, date);
  const v = JSON.parse(await db.exportBackup());
  v.engine.postings[0].refund = 15500;
  await db.importBackup(JSON.stringify(v));
  expect(await openingCost(db, date)).toBe(500);
  await (
    await planBase(db, "USD", async () => ({ rate: "0.14", source: "fixture" }))
  ).apply();
  expect(await openingCost(db, date)).toBe(70);
  await db.importBackup(await db.exportBackup());
  expect(await openingCost(db, date)).toBe(70);
  await (await planBase(db, "CNY")).apply();
  expect(await openingCost(db, date)).toBe(500);
  await db.delete();
});
it("reports unpriced active charges to the filtered ledger and recomputes after a cache fill", async () => {
  const db = new Library("pending-ledger"),
    date = monthly.firstDue;
  await db.initialize();
  await db.charges.add({ ...monthly, currency: "USD", tags: ["home"] });
  const cost = async (owner = "", tag = "") =>
    withFixedCosts(
      0,
      await db.postings.toArray(),
      await db.cashFlows.toArray(),
      date,
      owner,
      tag,
      await db.charges.toArray(),
    );
  await scanDue(db, date);
  expect(await cost()).toBeNull();
  expect(await cost("partner")).toBe(0);
  expect(await cost("self", "other")).toBe(0);
  await db.fxCache.add({
    date,
    checkedOn: date,
    rateToBase: "7",
    currency: "USD",
    baseCurrency: "CNY",
  });
  await scanDue(db, date);
  expect(await cost("self", "home")).toBe(7000);
  expect(await cost()).toBe(await openingCost(db, date));
  await db.delete();
});
it("finds the same open service period at month ends, skipped dates and custom intervals", () => {
  expect(currentDue(rent, "2024-01-30")).toBeUndefined();
  expect(currentDue({ ...rent, active: false }, "2024-01-31")).toBeUndefined();
  expect(currentDue(rent, "2024-03-01")).toBe("2024-02-29");
  expect(currentDue(rent, "2024-04-10")).toBeUndefined();
  expect(currentDue({ ...monthly, unit: "days", step: 10 }, "2026-01-24")).toBe(
    "2026-01-21",
  );
  expect(
    currentDue({ ...monthly, endInclusive: monthly.firstDue }, "2026-02-01"),
  ).toBeUndefined();
  expect(
    withFixedCosts(0, [], [], "2026-01-24", "", "", [
      { ...monthly, unit: "days", step: 9999999 },
    ]),
  ).toBeNull();
  expect(
    withFixedCosts(0, [], [], "2026-01-24", "", "", [
      { ...monthly, active: false },
    ]),
  ).toBe(0);
});
