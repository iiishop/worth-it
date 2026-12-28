import "fake-indexeddb/auto";
import { expect, it } from "vitest";
import { Library } from "../src/data/library";
import { cost } from "../src/domain/cost";
import { durableCost } from "../src/domain/durableCost";
import { previewPeriod } from "../src/domain/infrequentWeight";
import { planBase } from "../src/services/exchange";
import { item } from "./item";

it("replays v9 periods, refunds and a sale through the ledger, base change and restore", async () => {
  const db = new Library(crypto.randomUUID());
  const today = "2024-05-01";
  async function read(asOfDate = today) {
    return durableCost(
      {
        ownerScope: { ownerId: "self" },
        asOfDate,
        baseCurrency: (await db.preferences()).baseCurrency,
      },
      await db.items.toArray(),
      await db.cashFlows.toArray(),
    );
  }
  try {
    await db.initialize();
    const original = await db.saveItem({ ...item, purchasePrice: 1000000 });
    const initial = await read();
    const infrequentPeriods = previewPeriod(
      [{ id: "log", mode: "log", startDate: item.purchaseDate, endDate: null }],
      {
        id: "pause",
        mode: "pause",
        startDate: "2024-03-01",
        endDate: "2024-03-10",
      },
    ).periods;
    expect(infrequentPeriods).toHaveLength(3);
    const changed = await db.saveItem({ ...original, infrequentPeriods });
    expect(cost(original, today).daily).toBe(15873);
    expect(cost(changed, today).daily).toBeGreaterThan(15873);
    expect(await read()).toEqual(initial);
    const before = await read("2024-03-31");
    const partial = {
      id: "partial",
      linkedItemId: item.id,
      ownerId: item.ownerId,
      direction: "income",
      category: "refund",
      date: "2024-04-01",
      amountCents: 400000,
      currency: "CNY",
      baseCurrency: "CNY",
      fxRateToBase: "1",
    } as const;
    await db.saveCashFlow({ ...partial, tags: [] });
    expect(await read("2024-03-31")).toEqual(before);
    expect((await read()).rawMinor).toBeCloseTo(initial.rawMinor * 0.6, 9);
    await db.saveCashFlow({
      ...partial,
      tags: [],
      id: "rest",
      amountCents: 600000,
    });
    expect((await read()).state).toBe("known_zero");
    await db.removeCashFlow("rest");
    await db.saveItem({
      ...changed,
      status: "sold",
      soldDate: today,
      resalePrice: 20000,
      resaleCurrency: "USD",
      resaleFxRateToBase: 7,
    });
    const sold = await read();
    expect(sold).toMatchObject({
      state: "ready",
      sources: [{ principalMinor: 600000 }, { principalMinor: -140000 }],
    });
    expect(await db.cashFlows.count()).toBe(2);
    await (
      await planBase(db, "USD", async () => ({ rate: "0.14", source: "test" }))
    ).apply();
    expect(await read()).toMatchObject({
      state: "ready",
      sources: [{ principalMinor: 84000 }, { principalMinor: -20000 }],
    });
    const json = await db.exportBackup();
    expect(JSON.parse(json).version).toBe(9);
    await db.importBackup(json);
    db.close();
    await db.open();
    await (
      await planBase(db, "CNY", async () => {
        throw Error("unexpected rate lookup");
      })
    ).apply();
    expect(await read()).toEqual(sold);
    await db.saveItem(changed);
    await db.removeCashFlow(partial.id);
    expect(await read()).toEqual(initial);
    expect(await db.cashFlows.count()).toBe(0);
    await db.removeItem(item.id);
    expect((await read()).state).toBe("no_records");
  } finally {
    await db.delete();
  }
});
