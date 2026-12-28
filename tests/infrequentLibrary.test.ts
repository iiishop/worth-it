import "fake-indexeddb/auto";
import Dexie from "dexie";
import { it, expect, afterEach, beforeEach } from "vitest";
import { Library } from "../src/data/library";
import { openingCost } from "../src/data/posting";
import { cost, summary, addDaily } from "../src/domain/cost";
import { milestone } from "../src/domain/milestone";
import {
  previewPeriod,
  weightedUsage,
  resumeUsage,
} from "../src/domain/infrequentWeight";
import { commit, Conflict, startDraft, validate } from "../src/pages/workflow";
import { item } from "./item";

let db: Library;
beforeEach(() => {
  db = new Library("usage-test");
});
afterEach(() => db.delete());
const today = "2026-01-31";
const base = { ...item, purchaseDate: "2026-01-01", purchasePrice: 29000 };
const open = {
  id: "orig",
  startDate: base.purchaseDate,
  endDate: null,
  mode: "log" as const,
};
const pause = {
  id: "edit",
  startDate: "2026-01-10",
  endDate: "2026-01-12",
  mode: "pause" as const,
};

it("round trips split history through Dexie, v9 and conflict-checked undo without changing opening cost", async () => {
  await db.initialize();
  const original = await db.saveItem(base);
  const opening = await openingCost(db, today);
  expect(opening).toBe(967);
  const periods = previewPeriod([open], pause).periods;
  const changed = await commit(db, original, {
    ...base,
    infrequentPeriods: periods,
  });
  db.close();
  await db.open();
  expect(await db.items.get(base.id)).toEqual(changed);
  expect(await openingCost(db, today)).toBe(opening);
  expect(await db.cashFlows.count()).toBe(0);
  await expect(commit(db, original, base)).rejects.toThrow(Conflict);
  for (const json of [
    await db.exportBackup(),
    await (await db.prepareFullBackup()).export(true),
  ]) {
    const data = JSON.parse(json);
    expect(data.version).toBe(9);
    expect(data.items[0].infrequentPeriods).toEqual(periods);
    await db.importBackup(json);
    expect((await db.items.get(base.id))?.infrequentPeriods).toEqual(periods);
    data.items[0].infrequentPeriods[2].curveStartDate = "2026-01-20";
    await expect(db.importBackup(JSON.stringify(data))).rejects.toThrow();
    expect((await db.items.get(base.id))?.infrequentPeriods).toEqual(periods);
  }
  await commit(db, changed, original);
  expect(await db.items.get(base.id)).toEqual(original);
});

it("upgrades v8 without inventing a day and clips terminal histories", async () => {
  await db.initialize();
  await db.saveItem(base);
  const json = JSON.parse(await db.exportBackup());
  await db.importBackup(JSON.stringify({ ...json, version: 8 }));
  expect(cost((await db.items.get(base.id))!, "2026-01-30")).toEqual({
    days: 29,
    daily: 1000,
    net: 29000,
  });
  expect(db.verno).toBe(9);
  await expect(
    db.saveItem({ ...base, itemKind: "instant", infrequentPeriods: [open] }),
  ).rejects.toThrow();
  const retired = await db.saveItem({
    ...base,
    status: "retired",
    retiredDate: today,
    infrequentPeriods: [open, pause],
  });
  expect(retired.infrequentPeriods?.at(-1)).toMatchObject({
    endDate: today,
    curveStartDate: open.startDate,
  });
  expect(cost(retired, "2026-02-10")).toEqual(cost(retired, today));
});

it("uses the effective denominator in daily costs, ranking and the next real milestone", () => {
  const row = { ...base, infrequentPeriods: [open] };
  const r = weightedUsage(
    {
      purchaseDate: base.purchaseDate,
      today,
      netCents: 29000,
      targetCents: 1000,
    },
    [open],
  );
  expect(cost(row, today)).toMatchObject({
    days: 30,
    effectiveDays: r.effectiveDays,
    daily: Math.round(r.dailyCents!),
  });
  expect(milestone(row, today)).toMatchObject({
    daily: r.dailyCents,
    nextTargetCents: 1000,
    ...r.milestone,
  });
  const other = { ...base, id: "normal", purchasePrice: 33000 };
  expect(summary([other, row], today).cheapestDaily).toEqual([
    "normal",
    base.id,
  ]);
  expect(summary([row, other], today)).toMatchObject({
    daily: Math.round(r.dailyCents! + 1100),
    cheapestDaily: ["normal", base.id],
  });
  const stopped = {
    ...base,
    infrequentPeriods: [{ ...open, mode: "pause" as const }],
  };
  expect(cost(stopped, today).daily).toBeNull();
  expect(milestone(stopped, today)).toMatchObject({
    status: "resume_required",
    daysAfterResume: 3,
  });
  expect(summary([stopped, other], today).cheapestDaily).toEqual(["normal"]);
});

it("freezes a sold record and computes the actual locked net before weighting", async () => {
  await db.initialize();
  const sold = await db.saveItem({
    ...base,
    status: "sold",
    soldDate: today,
    resalePrice: 9000,
    infrequentPeriods: [open],
  });
  expect(cost(sold, "2026-02-10")).toMatchObject({
    days: 30,
    net: 20000,
    daily: 962,
  });
  expect(milestone(sold, "2026-02-10")).toEqual(milestone(sold, today));
  expect(
    summary([sold, { ...base, id: "another" }], today).cheapestDaily,
  ).toEqual([base.id, "another"]);
  expect((await db.cashFlows.toArray()).map((f) => f.amountCents)).toEqual([
    9000,
  ]);
});

it("keeps usage through ordinary edits and treats legacy ties deterministically", () => {
  const row = { ...base, infrequentPeriods: [open] };
  expect(
    validate(startDraft(today, row), today).item.infrequentPeriods,
  ).toEqual([open]);
  expect(cost({ ...row, purchasePrice: 0 }, today).daily).toBe(0);
  expect(summary([base, { ...base, id: "b" }], today).cheapestDaily).toEqual([
    "a",
    "b",
  ]);
  expect(() => addDaily(new Map(), Number.MIN_VALUE, 1n)).toThrow(RangeError);
});

it("clips future dates on save and leaves no hidden future effect", async () => {
  await db.initialize();
  const row = await db.saveItem({
    ...base,
    infrequentPeriods: [{ ...open, startDate: "9999-01-01" }],
  });
  expect(row.infrequentPeriods).toEqual([]);
});

it.each(["log", "decay", "pause"] as const)(
  "preserves ledger and opening cost through %s, resume, backfill and undo",
  async (mode) => {
    await db.initialize();
    const before = await db.saveItem(base);
    const opening = await openingCost(db, today);
    const periods = [{ ...open, mode }];
    let current = before;
    for (const history of [
      periods,
      resumeUsage(periods, today),
      previewPeriod(periods, pause).periods,
      [],
    ]) {
      current = (await commit(db, current, {
        ...before,
        infrequentPeriods: history,
      }))!;
      expect(await openingCost(db, today)).toBe(opening);
      expect(await db.cashFlows.toArray()).toEqual([]);
      expect(cost(current, today).daily === opening).toBe(!history.length);
    }
  },
);

it("upgrades a populated v8 IndexedDB without rewriting items or pool records", async () => {
  const legacy = new Dexie(db.name);
  const stores = Object.fromEntries(
    db.tables.map(({ name, schema }) => [
      name,
      [schema.primKey, ...schema.indexes].map((k) => k.src).join(","),
    ]),
  );
  legacy.version(8).stores(stores);
  const pool = {
    id: "pool",
    categoryId: "other",
    ownerId: "self",
    name: "储值",
    status: "active",
    currency: "CNY",
    baseCurrency: "CNY",
    startDate: "2026-01-01",
    opening: { balance: 2000, primaryAmountCents: 2000 },
    topUps: [],
    checkpoints: [],
  };
  await legacy.table("items").add(base);
  await legacy.table("pools").add(pool);
  legacy.close();
  await db.open();
  expect(db.verno).toBe(9);
  expect(await db.items.get(base.id)).toStrictEqual(base);
  expect(await db.pools.get(pool.id)).toStrictEqual(pool);
});

it("keeps the same balance when stale and concurrent period edits race", async () => {
  await db.initialize();
  const slot = await db.createAccount(
    {
      id: "card",
      name: "测试",
      type: "debit",
      last4: "1234",
      themeToken: "metal",
      isDefault: true,
      archived: false,
      order: 0,
    },
    "CNY",
    50000,
  );
  const before = await db.saveItem({ ...base, potBalanceId: slot.id });
  const second = new Library(db.name);
  try {
    const results = await Promise.allSettled(
      [db, second].map((store, index) =>
        commit(store, before, {
          ...before,
          infrequentPeriods: [index ? open : pause],
        }),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")?.reason).toBeInstanceOf(
      Conflict,
    );
    expect((await db.potBalances.get(slot.id))?.balanceCents).toBe(21000);
    expect(await openingCost(db, today)).toBe(967);
  } finally {
    second.close();
  }
});

it("accepts the preview snapshot as an undo guard across schema field reordering", async () => {
  await db.initialize();
  const prior = await db.saveItem({ ...base, infrequentPeriods: [open] });
  const preview = {
    ...prior,
    infrequentPeriods: previewPeriod([open], pause).periods,
  };
  await commit(db, prior, preview);
  await commit(db, preview, prior);
  expect(await db.items.get(base.id)).toEqual(prior);
});
