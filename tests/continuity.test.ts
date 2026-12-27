import "fake-indexeddb/auto";
import { it, expect } from "vitest";
import { Library } from "../src/data/library";
import { scanDue, openingCost, withFixedCosts } from "../src/data/posting";
import {
  changeRenewal,
  chargeSchema,
  currentDue,
  periodKey,
  reminders,
} from "../src/domain/recurring";
import { item } from "./item";

const date = "2026-01-01";
const rule = {
  id: "fee",
  ownerId: "self",
  name: "fee",
  currency: "USD" as const,
  amountMinor: 31000,
  shareBps: 10000,
  firstDue: date,
  unit: "month" as const,
  autoPost: true,
  active: true,
  skip: [],
};
const fx = {
  currency: "USD" as const,
  baseCurrency: "CNY" as const,
  date,
  checkedOn: date,
  rateToBase: "7",
};
const huge = 2000000000000000;
const key = (d: string) => periodKey("charge", rule.id, d);
it("preserves a pre-pause pending charge on legacy inactive records through restore and two concurrent retries", async () => {
  const db = new Library("old-paused"),
    other = new Library(db.name);
  await db.initialize();
  await db.charges.add(rule);
  expect((await scanDue(db, date)).pending).toEqual([key(date)]);
  await db.charges.update(rule.id, { active: false });
  await scanDue(db, "2026-01-15");
  await db.importBackup(await db.exportBackup());
  expect(await db.postings.count()).toBe(0);
  await db.fxCache.put(fx);
  await db.charges.update(rule.id, { active: true });
  await Promise.all([db, other].map((c) => scanDue(c, "2026-01-16")));
  expect((await db.cashFlows.toArray()).map((f) => f.date)).toEqual([date]);
  expect(await openingCost(db, "2026-01-16")).toBe(7000);
  other.close();
  await db.delete();
});
it("persists effective pauses without a single scan during the pause, including reminders and explicit skips", async () => {
  const db = new Library("pause-boundaries");
  await db.initialize();
  await db.charges.add({ ...rule, skip: ["2026-04-01"] });
  expect((await scanDue(db, date)).pending).toEqual([key(date)]);
  await db.setChargeActive(rule.id, false, "2026-01-15");
  const paused = (await db.charges.get(rule.id))!;
  expect(currentDue(paused, "2026-01-16")).toBe(date);
  expect(reminders([paused], "2026-01-30")).toEqual([]);
  expect(withFixedCosts(0, [], [], "2026-01-16", "", "", [paused])).toBeNull();
  expect(withFixedCosts(0, [], [], "2026-02-16", "", "", [paused])).toBe(0);
  await db.importBackup(await db.exportBackup());
  db.close();
  await db.open();
  await db.setChargeActive(rule.id, true, "2026-03-01");
  await db.setChargeActive(rule.id, false, "2026-05-01");
  await db.setChargeActive(rule.id, true, "2026-06-01");
  await db.importBackup(await db.exportBackup());
  const resumed = (await db.charges.get(rule.id))!;
  expect(reminders([resumed], "2026-01-30")).toEqual([]);
  expect(reminders([resumed], "2026-02-28")).toHaveLength(1);
  expect(reminders([resumed], "2026-03-31")).toHaveLength(0);
  await db.fxCache.put(fx);
  await scanDue(db, "2026-06-01");
  expect((await db.cashFlows.toArray()).map((f) => f.date)).toEqual([
    date,
    "2026-03-01",
    "2026-06-01",
  ]);
  expect(await openingCost(db, "2026-01-16")).toBe(7000);
  expect(await openingCost(db, "2026-02-16")).toBe(0);
  expect(await openingCost(db, "2026-04-01")).toBe(0);
  await db.delete();
});
it("checks backup-owned base and rates for each due price before clearing anything", async () => {
  const db = new Library("preflight");
  await db.initialize();
  const backup = JSON.parse(await db.exportBackup());
  await db.saveSettings({ baseCurrency: "USD" });
  await db.saveItem({ ...item, currency: "USD", baseCurrency: "USD" });
  const before = await db.exportBackup(true);
  backup.engine.charges = [
    {
      ...rule,
      endInclusive: "2026-02-01",
      prices: [{ from: "2026-02-01", amountMinor: huge }],
    },
  ];
  backup.fxCache = [fx];
  const raw = JSON.stringify(backup);
  expect(() => db.previewBackup(raw)).toThrow();
  await expect(db.importBackup(raw)).rejects.toThrow();
  expect(JSON.parse(await db.exportBackup(true))).toEqual({
    ...JSON.parse(before),
    exportedAt: expect.any(String),
  });
  backup.fxCache = [];
  await db.importBackup(JSON.stringify(backup));
  expect((await scanDue(db, "2026-02-01")).pending).toHaveLength(2);
  await db.delete();
});
it("isolates only overflowing periods on late FX and mixed cold start, then retries once after correction", async () => {
  const db = new Library("late-fx"),
    other = new Library(db.name);
  await db.initialize();
  await db.charges.bulkAdd([
    {
      ...rule,
      endInclusive: "2026-03-01",
      prices: [
        { from: "2026-02-01", amountMinor: huge },
        { from: "2026-03-01", amountMinor: 31000 },
      ],
    },
    { ...rule, id: "normal", endInclusive: date },
  ]);
  await db.initialize();
  expect(await db.postings.count()).toBe(0);
  await db.fxCache.put(fx);
  db.close();
  await db.open();
  await db.initialize();
  expect(await db.cashFlows.count()).toBe(3);
  expect((await scanDue(db, "2026-03-01")).invalid).toEqual([
    key("2026-02-01"),
  ]);
  expect(await openingCost(db, "2026-02-01")).toBeNull();
  expect(await openingCost(db, "2026-03-01")).toBe(7000);
  await db.fxCache.put({ ...fx, rateToBase: "1" });
  await Promise.all([db, other].map((c) => scanDue(c, "2026-03-01")));
  expect(await db.cashFlows.count()).toBe(4);
  expect((await db.postings.get(key(date)))?.amount).toBe(217000);
  await db.importBackup(await db.exportBackup());
  other.close();
  await db.delete();
});
it("checks pause order, retries and same-day changes without mutating history", async () => {
  const db = new Library("pause-validation");
  await db.initialize();
  await expect(db.setChargeActive("absent", false)).rejects.toThrow(
    "计划不存在",
  );
  const off = changeRenewal(rule, false, date);
  expect(changeRenewal(off, false, date)).toEqual(off);
  expect(changeRenewal(off, true, date).pauses).toEqual([]);
  expect(changeRenewal({ ...rule, active: false }, true, date).active).toBe(
    true,
  );
  const on = changeRenewal(off, true, "2026-01-02");
  expect(off.pauses).toEqual([{ from: date }]);
  expect(() => changeRenewal(on, false, date)).toThrow();
  for (const pauses of [
    [{ from: date }],
    [{ from: date, until: date }],
    [{ from: date }, { from: "2026-01-02" }],
    [...on.pauses!, { from: date, until: "2026-01-03" }],
  ])
    expect(chargeSchema.safeParse({ ...rule, pauses }).success).toBe(false);
  await db.delete();
});
it("isolates a salary FX overflow while propagating real write errors and rolling back cash", async () => {
  const db = new Library("transaction-failure");
  await db.initialize();
  await db.saveSettings({ baseCurrency: "USD" });
  await db.fxCache.put({ ...fx, currency: "CNY", baseCurrency: "USD" });
  await db.payRuns.add({ id: "pay", net: huge, date, confirmed: true });
  await db.charges.add(rule);
  db.postings.hook("creating", () => {
    throw Error("write failed");
  });
  await expect(scanDue(db, date)).rejects.toThrow("write failed");
  expect(await db.cashFlows.count()).toBe(0);
  expect(await db.postings.count()).toBe(0);
  db.close();
  const retry = new Library(db.name);
  expect((await scanDue(retry, date)).invalid).toEqual([
    periodKey("salary", "pay"),
  ]);
  expect(await retry.cashFlows.count()).toBe(1);
  await retry.delete();
});
it("does not turn a same-day pause into a permanent explicit skip when a scan intervenes", async () => {
  const db = new Library("pause-today");
  await db.initialize();
  await db.charges.add({ ...rule, currency: "CNY" });
  await db.setChargeActive(rule.id, false, date);
  await scanDue(db, date);
  expect(await db.cashFlows.count()).toBe(0);
  await db.setChargeActive(rule.id, true, date);
  await scanDue(db, date);
  expect(await db.cashFlows.count()).toBe(1);
  await db.delete();
});
