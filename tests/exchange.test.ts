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

const sold = {
  ...item,
  status: "sold" as const,
  purchaseDate: "2026-06-01",
  soldDate: "2026-06-11",
  currency: "USD" as const,
  purchasePrice: 10000,
  fxRateToBase: "7.20",
  resaleCurrency: "USD" as const,
  resalePrice: 5000,
  resaleFxRateToBase: 7.4,
};
it.each([
  ["reapply purchase", "0.92", undefined],
  ["reapply sale", undefined, "0.92"],
  ["edit both", "0.95", "0.97"],
] as const)(
  "preserves independent locks on base round trips: %s",
  async (_, manualRate, manualSale) => {
    const db = new Library(crypto.randomUUID());
    const today = sold.soldDate;
    const unexpected = async () => {
      throw Error("Existing lock was lost");
    };
    try {
      await db.initialize();
      await db.saveItem(sold);
      await (
        await planBase(db, "EUR", async () => ({
          rate: "0.92",
          source: "test",
        }))
      ).apply();
      const draft = startDraft(today, await db.items.get(sold.id));
      const result = validate(edit(draft, { manualRate, manualSale }), today);
      expect(result.errors).toEqual({});
      await db.saveItem(result.item);
      const backup = await db.exportBackup();
      await db.importBackup(backup);
      expect(await db.items.get(sold.id)).toMatchObject({
        priorRates: { CNY: "7.20" },
        priorResaleRates: { CNY: "7.4" },
      });
      for (const [base, buy, sale] of [
        ["CNY", "7.20", "7.4"],
        ["EUR", manualRate ?? "0.92", manualSale ?? "0.92"],
      ] as const) {
        await (await planBase(db, base, unexpected)).apply();
        const row = (await db.items.get(sold.id))!;
        expect(row).toMatchObject({
          baseCurrency: base,
          fxRateToBase: buy,
          resaleFxRateToBase: Number(sale),
        });
        if (base === "CNY")
          expect(cost(row, today)).toEqual({
            net: 35000,
            days: 10,
            daily: 3500,
          });
        expect(await db.cashFlows.toArray()).toMatchObject([
          {
            linkedItemId: sold.id,
            amountCents: 5000,
            currency: "USD",
            baseCurrency: base,
            fxRateToBase: sale,
          },
        ]);
      }
    } finally {
      await db.delete();
    }
  },
);
it.each([
  [{ currency: "GBP" as const }, true],
  [{ date: "2026-06-02" }, true],
  [{ resaleCurrency: "HKD" as const }, false],
  [{ end: "2026-06-10" }, false],
] as const)(
  "invalidates only the leg whose source currency or date changed: %j",
  (patch, purchaseChanged) => {
    const today = sold.soldDate;
    const draft = startDraft(today, {
      ...sold,
      priorRates: { EUR: "0.91" },
      priorResaleRates: { EUR: "0.93" },
    });
    const { item: row, errors } = validate(edit(draft, patch), today, {
      purchase: "8",
      sale: "9",
    });
    expect(errors).toEqual({});
    if (row.status !== "sold") throw Error("lost sale");
    expect(row.priorRates).toEqual(
      purchaseChanged ? undefined : { EUR: "0.91" },
    );
    expect(row.priorResaleRates).toEqual(
      purchaseChanged ? { EUR: "0.93" } : undefined,
    );
    expect(row.fxRateToBase).toBe(purchaseChanged ? "8" : "7.20");
    expect(row.resaleFxRateToBase).toBe(purchaseChanged ? 7.4 : 9);
  },
);
