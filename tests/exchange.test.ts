import { planBase } from "../src/services/exchange";
import "fake-indexeddb/auto";
import { expect, it } from "vitest";
import { Library } from "../src/data/library";
import { item } from "./item";
import { edit, startDraft, validate } from "../src/pages/workflow";
import { cost } from "../src/domain/cost";

it("keeps the manual purchase lock when a later quote arrives", () => {
  const d = edit(startDraft("2026-06-10"), {
    name: "样品",
    paid: "12.50",
    currency: "USD",
    manualRate: "7.20",
  });
  const result = validate(d, "2026-06-10", { purchase: "7.30" });
  expect(result.item.fxRateToBase).toBe("7.20");
  expect(cost(result.item, "2026-06-10").net).toBe(9000);
});
it("round trips an independent sale and its ledger through another base", async () => {
  const db = new Library(crypto.randomUUID());
  try {
    await db.initialize();
    await db.saveItem({
      ...item,
      currency: "JPY",
      purchasePrice: 10000,
      fxRateToBase: "0.048",
      purchaseDate: "2026-06-01",
      status: "sold",
      soldDate: "2026-06-11",
      resaleCurrency: "CNY",
      resalePrice: 32050,
      resaleFxRateToBase: 1,
    });
    await (
      await planBase(db, "USD", async () => ({ rate: "0.14", source: "test" }))
    ).apply();
    expect((await db.preferences()).baseCurrency).toBe("USD");
    expect((await db.cashFlows.toArray())[0].fxRateToBase).toBe("0.14");
    await db.importBackup(await db.exportBackup());
    await (
      await planBase(db, "CNY", async () => {
        throw Error("unexpected lookup");
      })
    ).apply();
    expect(cost((await db.items.toArray())[0], "2026-06-12")).toMatchObject({
      net: 15950,
      daily: 1595,
    });
    expect(await db.cashFlows.toArray()).toMatchObject([
      { currency: "CNY", amountCents: 32050, fxRateToBase: "1" },
    ]);
  } finally {
    await db.delete();
  }
});
it("aborts a stale plan without mixing the two units", async () => {
  const db = new Library(crypto.randomUUID());
  try {
    await db.initialize();
    await db.saveItem(item);
    const plan = await planBase(db, "GBP", async () => ({
      rate: "0.1",
      source: "test",
    }));
    await db.saveItem({ ...item, name: "已改" });
    await expect(plan.apply()).rejects.toThrow("记录已变化");
    expect(await db.preferences()).toMatchObject({ baseCurrency: "CNY" });
    expect(await db.items.get(item.id)).toMatchObject({
      baseCurrency: "CNY",
      name: "已改",
    });
  } finally {
    await db.delete();
  }
});
it("retains the expression on switching to yen and clears manual rates when changing pairs", () => {
  const today = "2026-06-10";
  const usd = edit(startDraft(today), {
    currency: "USD",
    manualRate: "7.2",
    paid: "12.50",
  });
  const yen = edit(usd, { currency: "JPY" });
  expect(yen.manualRate).toBeUndefined();
  expect(yen.paid).toBe("12.50");
  expect(validate(yen, today, { purchase: "0.048" }).errors.paid).toContain(
    "整数",
  );
});
it("preserves the unit of old snapshots and intervening non-sale flows", async () => {
  const db = new Library(crypto.randomUUID());
  try {
    await db.initialize();
    const date = "2026-06-11";
    await db.saveSnapshot({
      date,
      cashFlowNetCents: 55,
      durableMarketCents: 0,
      holdingsMarketCents: 0,
      totalNetWorthCents: 55,
    });
    const ref = async () => ({ rate: "0.14", source: "test" });
    await (await planBase(db, "USD", ref)).apply();
    await db.saveCashFlow({
      id: "gift",
      ownerId: "self",
      direction: "income",
      category: "gift_in",
      tags: [],
      date,
      amountCents: 100,
    });
    await (
      await planBase(db, "CNY", async () => ({ rate: "7.2", source: "test" }))
    ).apply();
    expect(await db.netWorthSnapshots.get(date)).toMatchObject({
      baseCurrency: "CNY",
      totalNetWorthCents: 55,
    });
    expect(await db.cashFlows.get("gift")).toMatchObject({
      currency: "USD",
      baseCurrency: "CNY",
      fxRateToBase: "7.2",
    });
    await (await planBase(db, "USD", ref)).apply();
    expect(await db.cashFlows.get("gift")).toMatchObject({
      currency: "USD",
      fxRateToBase: "1",
    });
  } finally {
    await db.delete();
  }
});
