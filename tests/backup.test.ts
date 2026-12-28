import "fake-indexeddb/auto";
import { prepareBackup } from "../src/services/backup";
import { test, expect } from "vitest";
import { Library } from "../src/data/library";
import { describeFile } from "../src/services/backup";

test("Preview uses the validated original, never the file modification time", async () => {
  const db = new Library("preview");
  await db.initialize();
  const raw = await db.exportBackup();
  const {
    exportedAt,
    owners,
    tagAffinity,
    categoryAffinity,
    cashFlows,
    holdings,
    netWorthSnapshots,
    fxCache,
    accounts,
    pots,
    potBalances,
    transfers,
    adjustments,
    pools,
    engine,
    ...v1
  } = JSON.parse(raw);
  const filename = "WorthIt-20220102T030405Z.json";
  const preview = describeFile(filename, raw);
  expect(preview.json).toBe(raw);
  expect(preview.time).toBe(new Date(exportedAt).toLocaleString());
  expect(preview.categoryCount).toBe(7);
  const legacy = JSON.stringify({ ...v1, version: 1 });
  expect(describeFile(filename, legacy).time).toContain("来自文件名");
  for (const name of ["renamed.json", "WorthIt-20220230T030405Z.json"])
    expect(describeFile(name, legacy).time).toBe("导出时间未提供");
  expect(() => describeFile(filename, '{"version":2}')).toThrow();
  await db.delete();
});

test("restore requests durable IndexedDB commits before reporting success", async () => {
  const db = new Library("durability");
  await db.initialize();
  const json = await db.exportBackup();
  let durability;
  db.items.hook("creating", (_key, _obj, tx) => {
    durability = tx.idbtrans.durability;
  });
  const snapshot = JSON.parse(json);
  snapshot.items = [
    {
      name: "Lamp",
      currency: "CNY",
      fxRateToBase: "1",
      baseCurrency: "CNY",
      ownerId: "self",
      tags: [],
      id: "1",
      categoryId: "other",
      purchaseDate: "2026-01-01",
      purchasePrice: 100,
      channel: "官网",
      status: "active",
      createdAt: 1,
      updatedAt: 1,
    },
  ];
  await db.importBackup(JSON.stringify(snapshot));
  expect(durability).toBe("strict");
  await db.delete();
});

test("requires explicit consent before exporting unmasked pay and cancels without creating a file", async () => {
  const db = new Library("sensitive");
  await db.initialize();
  await db.payRuns.add({
    id: "confidential",
    date: "2026-02-01",
    net: 1000,
    confirmed: true,
  });
  const ask =
    (...answers: boolean[]) =>
    () =>
      answers.shift()!;
  expect(await prepareBackup(db, ask(true))).not.toContain("confidential");
  expect(await prepareBackup(db, ask(false, false))).toBeNull();
  expect(await prepareBackup(db, ask(false, true))).toContain("confidential");
  await db.delete();
});

test("v6 preview counts plans and cash flows even without inventory", async () => {
  const db = new Library("preview-plans");
  await db.initialize();
  const { scanDue } = await import("../src/data/posting");
  const plan = {
    id: "rent",
    name: "房租",
    firstDue: "2026-01-01",
    unit: "month" as const,
    amountMinor: 2000,
    currency: "CNY" as const,
    shareBps: 10000,
    ownerId: "self",
    autoPost: true,
    active: true,
    skip: [],
  };
  await db.charges.bulkAdd([
    plan,
    { ...plan, id: "member", name: "会员", autoPost: false },
  ]);
  await scanDue(db, "2026-03-02");
  const preview = describeFile("plans.json", await db.exportBackup());
  expect(preview).toMatchObject({
    itemCount: 0,
    chargeCount: 2,
    cashFlowCount: 3,
    holdingCount: 0,
  });
  expect(preview.kinds).toContain("周期计划 2 · 流水 3");
  await db.delete();
});
