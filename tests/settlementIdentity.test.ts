import "fake-indexeddb/auto";
import { expect, it } from "vitest";
import { Library } from "../src/data/library";
import { scanDue, withFixedCosts } from "../src/data/posting";
import type { CashFlowRecord } from "../src/domain/cashflow";
import {
  periodKey,
  type Posting,
  type PayRun,
  type RecurringChargeRecord,
} from "../src/domain/recurring";

const date = "2026-01-01";
const pay = { id: "jan", date, net: 10000, confirmed: true };
const salary = periodKey("salary", pay.id);
const fee = periodKey("charge", "fee", date);
const manual = (id: string) => ({
  id,
  date,
  ownerId: "self",
  tags: [],
  direction: "income" as const,
  category: "other_in" as const,
  currency: "CNY" as const,
  baseCurrency: "CNY" as const,
  fxRateToBase: "1",
  amountCents: 10,
});

const charge = {
  id: "fee",
  ownerId: "self",
  name: "fee",
  currency: "USD" as const,
  amountMinor: 100,
  shareBps: 10000,
  firstDue: date,
  endInclusive: date,
  unit: "month" as const,
  autoPost: true,
  active: true,
  skip: [],
};

for (const key of [salary, fee]) {
  it(
    "rejects a primary-key collision before an occurrence is payable " + key,
    async () => {
      const db = new Library("default-pre-" + key);
      await db.initialize();
      const snapshot = JSON.parse(await db.exportBackup());
      snapshot.cashFlows = [manual("auto:" + key)];
      if (key === salary) {
        snapshot.engine.containsSalary = true;
        snapshot.engine.payRuns = [{ ...pay, date: "2099-01-01" }];
      } else {
        snapshot.engine.charges = [charge];
      }
      const raw = JSON.stringify(snapshot);
      await db.saveCashFlow(manual("keep"));
      expect(() => db.previewBackup(raw)).toThrow();
      await expect(db.importBackup(raw)).rejects.toThrow();
      expect(await db.cashFlows.get("keep")).toBeDefined();
      await db.delete();
    },
  );
}

for (const index of ["id", "periodKey"]) {
  it(
    "preserves old conflict and posts an unrelated run once " + index,
    async () => {
      const db = new Library("default-conflict-" + index);
      await db.initialize();
      await db.payRuns.bulkAdd([pay, { ...pay, id: "other" }]);
      const existing =
        index === "id"
          ? manual("auto:" + salary)
          : { ...manual("occupied"), periodKey: salary };
      await db.cashFlows.add(existing);
      db.close();
      await db.open();
      await expect(db.initialize()).resolves.toBeUndefined();
      expect((await scanDue(db, date)).pending).toEqual([salary]);
      expect(await db.cashFlows.get(existing.id)).toEqual(existing);
      expect(await db.postings.toCollection().primaryKeys()).toEqual([
        periodKey("salary", "other"),
      ]);
      expect(await db.cashFlows.count()).toBe(2);
      await db.delete();
    },
  );
}

it("keeps manual entries out of the automatic ID space", async () => {
  const db = new Library("default-manual");
  await db.initialize();
  await expect(db.saveCashFlow(manual("auto:" + salary))).rejects.toThrow();
  await db.saveCashFlow(manual("normal"));
  expect(await db.cashFlows.count()).toBe(1);
  await db.delete();
});

it("rejects lost, swapped and orphan identities in both directions before replacement", async () => {
  const db = new Library("broken-pairs");
  await db.initialize();
  await db.payRuns.add({ ...pay, fund: 200 });
  await db.charges.bulkAdd([
    { ...charge, currency: "CNY" },
    { ...charge, id: "skipped", skip: [date] },
  ]);
  await scanDue(db, date);
  const receipts = await db.postings.toArray();
  const broken = (await db.cashFlows.toArray()).map((f) => ({
    ...f,
    amountCents: f.amountCents + 1,
  }));
  expect(withFixedCosts(0, receipts, broken, date)).toBeNull();
  expect(
    withFixedCosts(0, receipts, broken, date, "", "", [charge]),
  ).toBeNull();
  const good = await db.exportBackup(true);
  const fund = periodKey("fund", pay.id);
  const skipped = periodKey("charge", "skipped", date);
  type Snapshot = {
    cashFlows: CashFlowRecord[];
    engine: {
      postings: Posting[];
      payRuns: PayRun[];
      charges: RecurringChargeRecord[];
    };
  };
  for (const damage of [
    (v: Snapshot) => {
      v.engine.postings = v.engine.postings.filter(
        (p) => p.periodKey !== salary,
      );
      delete v.cashFlows.find((f) => f.periodKey === salary)!.periodKey;
    },
    (v: Snapshot) => {
      v.cashFlows.pop();
    },
    (v: Snapshot) => {
      v.engine.postings = [];
    },
    (v: Snapshot) => {
      v.cashFlows[0].id = "auto:" + salary + "-other";
    },
    (v: Snapshot) => {
      v.cashFlows[0].periodKey = salary;
    },
    (v: Snapshot) => {
      v.engine.payRuns[0].net++;
    },
    (v: Snapshot) => {
      v.engine.charges[0].ownerId = "partner";
    },
    (v: Snapshot) => {
      const receipt = v.engine.postings.find((p) => p.periodKey === fee)!;
      if (receipt.kind === "charge") receipt.end = "2026-02-02";
    },
    ...[fund, skipped].map(
      (key) => (v: Snapshot) =>
        v.cashFlows.push({ ...manual("auto:" + key), periodKey: key }),
    ),
  ]) {
    const snapshot = JSON.parse(good);
    damage(snapshot);
    const raw = JSON.stringify(snapshot);
    expect(() => db.previewBackup(raw)).toThrow();
    await expect(db.importBackup(raw)).rejects.toThrow();
    expect(await db.postings.count()).toBe(4);
    expect(await db.cashFlows.count()).toBe(2);
  }
  await db.delete();
});
it("reconciles both keys before late FX and future payroll across two connections and redaction", async () => {
  const db = new Library("pair-retry"),
    second = new Library(db.name);
  await db.initialize();
  await db.payRuns.bulkAdd([pay, { ...pay, id: "future", date: "2099-01-01" }]);
  await db.charges.add(charge);
  await db.saveCashFlow(manual("ordinary"));
  await scanDue(db, date);
  await db.importBackup(await db.exportBackup(true));
  const scan = (day: string) =>
    Promise.all([db, second].map((d) => scanDue(d, day)));
  expect((await scan(date)).map((r) => r.pending)).toEqual([[fee], [fee]]);
  await db.fxCache.put({
    currency: "USD",
    baseCurrency: "CNY",
    date,
    checkedOn: date,
    rateToBase: "7",
  });
  await scan(date);
  await scan("2099-01-01");
  await db.importBackup(await db.exportBackup(true));
  expect((await scan("2099-01-01")).map((r) => r.added)).toEqual([0, 0]);
  expect(await db.cashFlows.count()).toBe(4);
  expect(await db.postings.count()).toBe(3);
  await db.importBackup(await db.exportBackup());
  expect(await db.cashFlows.toCollection().primaryKeys()).toEqual([
    "auto:" + fee,
    "ordinary",
  ]);
  expect(await db.postings.count()).toBe(1);
  second.close();
  await db.delete();
});
it("quarantines both keys of a crossed flow and keeps the recovery route available", async () => {
  const db = new Library("crossed");
  await db.initialize();
  const good = await db.exportBackup();
  await db.payRuns.add({ ...pay, fund: 100 });
  await db.charges.add({ ...charge, currency: "CNY" });
  const crossed = { ...manual("auto:" + salary), periodKey: fee };
  await db.cashFlows.add(crossed);
  await db.initialize();
  const report = await scanDue(db, date);
  expect(report.pending.sort()).toEqual([fee, salary].sort());
  expect(report.missingToday).toBe(true);
  expect(await db.cashFlows.toArray()).toEqual([crossed]);
  expect(await db.postings.toCollection().primaryKeys()).toEqual([
    periodKey("fund", pay.id),
  ]);
  await db.importBackup(good);
  expect(await db.cashFlows.count()).toBe(0);
  await db.delete();
});
it("keeps v5 manual salaries and rejects a reserved ID even for a disabled rule", async () => {
  const db = new Library("legacy-manual");
  await db.initialize();
  const snapshot = JSON.parse(await db.exportBackup());
  const row = { ...manual("salary-note"), category: "salary" };
  const { accounts, pots, potBalances, transfers, adjustments, pools, ...old } =
    snapshot;
  const legacy = { ...old, version: 5, cashFlows: [row] };
  delete legacy.engine;
  await db.importBackup(JSON.stringify(legacy));
  await db.importBackup(await db.exportBackup(true));
  expect(await db.cashFlows.toArray()).toEqual([row]);
  snapshot.engine.charges = [{ ...charge, active: false }];
  snapshot.cashFlows = [manual("auto:" + fee)];
  await expect(db.importBackup(JSON.stringify(snapshot))).rejects.toThrow();
  expect(await db.cashFlows.toArray()).toEqual([row]);
  await db.delete();
});
it("isolates an old receipt with an impossible service interval without blocking payroll", async () => {
  const db = new Library("broken-service");
  await db.initialize();
  await db.charges.add({ ...charge, currency: "CNY" });
  await scanDue(db, date);
  const receipt = await db.postings.get(fee);
  await db.charges.update(charge.id, { unit: "days", step: 9999999 });
  await db.payRuns.add(pay);
  await db.initialize();
  expect((await scanDue(db, date)).pending).toEqual([fee]);
  expect(await db.postings.get(fee)).toEqual(receipt);
  expect(await db.postings.get(salary)).toBeDefined();
  await db.delete();
});

it("does not swallow a real transaction failure when a different period is already occupied", async () => {
  const db = new Library("conflict-rollback");
  await db.initialize();
  await db.payRuns.add(pay);
  await db.charges.add(charge);
  const existing = manual("auto:" + fee);
  await db.cashFlows.add(existing);
  const fail = () => {
    throw Error("receipt write failed");
  };
  db.postings.hook("creating", fail);
  await expect(scanDue(db, date)).rejects.toThrow("receipt write failed");
  expect(await db.cashFlows.toArray()).toEqual([existing]);
  expect(await db.postings.count()).toBe(0);
  db.postings.hook("creating").unsubscribe(fail);
  await db.fxCache.put({
    currency: "USD",
    baseCurrency: "CNY",
    date,
    checkedOn: date,
    rateToBase: "7",
  });
  expect((await scanDue(db, date)).pending).toEqual([fee]);
  expect(await db.cashFlows.get(existing.id)).toEqual(existing);
  expect(await db.postings.toCollection().primaryKeys()).toEqual([salary]);
  await db.delete();
});
