import { planBase } from "../src/services/exchange";
import "fake-indexeddb/auto";
import { expect, it } from "vitest";
import { Library } from "../src/data/library";
import {
  cancelChargeShare,
  reverseCharge,
  scanDue,
  openingCost,
} from "../src/data/posting";
import { periodKey } from "../src/domain/recurring";
import { cashFlowSummary } from "../src/domain/cashflow";

const first = "2024-01-31",
  second = "2024-02-29",
  last = "2024-03-31";
const rule = {
  id: "shared",
  name: "合租",
  ownerId: "self",
  tags: ["home"],
  unit: "month" as const,
  firstDue: first,
  endInclusive: last,
  autoPost: true,
  active: true,
  skip: [last],
  currency: "USD" as const,
  amountMinor: 2000,
  shareBps: 5000,
};
const fx = () => ({
  baseCurrency: "CNY" as const,
  fxRateToBase: "7.24",
  source: "fixture",
  date: first,
  manual: false,
});
const key = (date: string) => periodKey("charge", rule.id, date);
async function setup(name: string) {
  const db = new Library(name);
  await db.initialize();
  await db.charges.add(rule);
  return db;
}
it("returns only newly booked charges to the winning scan across connections", async () => {
  const db = await setup("charge-reports");
  const peer = new Library(db.name);
  await db.payRuns.add({
    id: "pay",
    date: first,
    net: 100,
    fund: 50,
    confirmed: true,
  });
  const pending = await scanDue(db, last);
  expect(pending.added).toBe(3);
  expect(pending.chargeKeys).toEqual([]);
  const scans = await Promise.all([db, peer].map((d) => scanDue(d, last, fx)));
  expect(scans.flatMap((s) => s.chargeKeys)).toEqual([key(first), key(second)]);
  expect(scans.map((s) => s.chargeKeys.length).sort()).toEqual([0, 2]);
  peer.close();
  await db.delete();
});

it("reverses a single period once, keeps service, and round-trips v6 on cold start", async () => {
  const db = await setup("charge-undo");
  const peer = new Library(db.name);
  expect((await db.initializeWithReport(fx)).chargeKeys).toEqual([
    key(first),
    key(second),
  ]);
  const cost = await openingCost(db, second);
  expect(cost).toBe(234);
  const results = await Promise.all(
    [db, peer].map((d) => reverseCharge(d, key(second))),
  );
  expect(results.sort()).toEqual([false, true]);
  await expect(reverseCharge(db, key(last))).rejects.toThrow();
  expect(await openingCost(db, second)).toBe(cost);
  const rows = await db.cashFlows.toArray();
  expect(rows).toHaveLength(3);
  expect(cashFlowSummary([], rows, first, last)).toMatchObject({
    livingCents: 7240,
    incomeCents: 0,
  });
  expect(cashFlowSummary([], rows, second, last).netCents).toBe(0);
  const json = await db.exportBackup();
  const bad = JSON.parse(json);
  expect(bad.version).toBe(6);
  const mirror = bad.cashFlows.find(
    (f: { reversalOf?: string }) => f.reversalOf === key(second),
  );
  mirror.shareBps++;
  await expect(db.importBackup(JSON.stringify(bad))).rejects.toThrow();
  bad.cashFlows = bad.cashFlows.filter((f: unknown) => f !== mirror);
  await expect(db.importBackup(JSON.stringify(bad))).rejects.toThrow();
  peer.close();
  db.close();
  const cold = new Library(db.name);
  expect((await cold.initializeWithReport(fx)).added).toBe(0);
  expect(await cold.cashFlows.toArray()).toEqual(rows);
  await cold.importBackup(json);
  expect((await scanDue(cold, last, fx)).chargeKeys).toEqual([]);
  expect(await reverseCharge(cold, key(second))).toBe(false);
  expect(await reverseCharge(cold, key(first))).toBe(true);
  expect(
    cashFlowSummary([], await cold.cashFlows.toArray(), first, last).netCents,
  ).toBe(0);
  await cold.delete();
});

it("rolls back both sides on receipt failure and permits retry", async () => {
  const db = await setup("charge-abort");
  await scanDue(db, first, fx);
  const fail = () => {
    throw Error("receipt failed");
  };
  db.postings.hook("updating", fail);
  await expect(reverseCharge(db, key(first))).rejects.toThrow("receipt failed");
  db.postings.hook("updating").unsubscribe(fail);
  expect(await db.cashFlows.count()).toBe(1);
  expect(await reverseCharge(db, key(first))).toBe(true);
  await db.delete();
});

it("keeps both sides paired after switching base and restoring a redacted backup", async () => {
  const db = await setup("charge-rebase");
  await db.payRuns.add({ id: "pay", date: first, net: 100, confirmed: true });
  await scanDue(db, first, fx);
  await reverseCharge(db, key(first));
  await (
    await planBase(db, "USD", async () => ({ rate: "0.14", source: "fixture" }))
  ).apply();
  const redacted = await db.exportBackup();
  await db.importBackup(redacted);
  expect(await db.cashFlows.count()).toBe(2);
  expect(
    cashFlowSummary([], await db.cashFlows.toArray(), first, first).livingCents,
  ).toBe(0);
  expect(await openingCost(db, first)).toBe(35);
  await db.delete();
});

it("cancels only the unpaid period after reversal across windows, reload and v6 restore", async () => {
  const db = await setup("unpaid");
  const peer = new Library(db.name);
  await scanDue(db, second, fx);
  const current = key(second);
  const original = await db.postings.get(current);
  if (original?.kind !== "charge") throw Error();
  await expect(cancelChargeShare(db, original)).rejects.toThrow();
  await reverseCharge(db, current);
  const receipt = await db.postings.get(current);
  if (receipt?.kind !== "charge") throw Error();
  await expect(cancelChargeShare(db, original)).rejects.toThrow();
  const flows = await db.cashFlows.toArray();
  const prior = await db.postings.get(key(first));
  const results = await Promise.all(
    [db, peer].map((d) => cancelChargeShare(d, receipt)),
  );
  expect(results.sort()).toEqual([false, true]);
  expect(await db.postings.get(key(first))).toEqual(prior);
  expect(await openingCost(db, second)).toBe(0);
  const backup = await db.exportBackup();
  peer.close();
  db.close();
  const cold = new Library(db.name);
  expect((await cold.initializeWithReport(fx)).chargeKeys).toEqual([]);
  expect(await openingCost(cold, "2024-03-01")).toBe(0);
  await cold.importBackup(backup);
  expect(await openingCost(cold, "2024-03-01")).toBe(0);
  expect(await cold.cashFlows.toArray()).toEqual(flows);
  expect(await reverseCharge(cold, current)).toBe(false);
  await cold.cashFlows.delete(
    flows.find((f) => "reversalOf" in f && f.reversalOf === current)!.id,
  );
  await expect(cancelChargeShare(cold, receipt)).rejects.toThrow();
  await cold.delete();
});

it("removes the January 50% rent share without affecting membership or February", async () => {
  const db = new Library("waiver");
  await db.initialize();
  const date = "2027-01-28",
    tomorrow = "2027-01-29";
  const rent = {
    ...rule,
    firstDue: date,
    endInclusive: "2027-02-28",
    skip: [],
    currency: "CNY" as const,
    amountMinor: 300000,
  };
  await db.charges.add(rent);
  await scanDue(db, date);
  await reverseCharge(db, key(date));
  expect(await openingCost(db, tomorrow)).toBe(4839);
  await db.charges.add({
    ...rent,
    id: "member",
    name: "会员",
    amountMinor: 6696,
    shareBps: 10000,
  });
  await scanDue(db, tomorrow);
  expect(await openingCost(db, tomorrow)).toBe(5055);
  const receipt = await db.postings.get(key(date));
  if (receipt?.kind !== "charge") throw Error();
  await cancelChargeShare(db, receipt);
  expect(await openingCost(db, tomorrow)).toBe(216);
  expect((await scanDue(db, "2027-02-28")).chargeKeys.sort()).toEqual(
    [periodKey("charge", "member", "2027-02-28"), key("2027-02-28")].sort(),
  );
  await db.delete();
});
