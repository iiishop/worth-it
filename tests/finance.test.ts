import "fake-indexeddb/auto";
import Dexie from "dexie";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { Library } from "../src/data/library";
import { item } from "./item";
import {
  spendingSummary,
  cost,
  computeDailyLivingCost,
  summary,
} from "../src/domain/cost";
import {
  computeItemValuation,
  computePortfolioValuation,
} from "../src/domain/valuation";
import { cashFlowSummary } from "../src/domain/cashflow";
import { convert, formatCurrency, product } from "../src/domain/currency";
import {
  holdingValue,
  holdingProfitCents,
  snapshot,
} from "../src/domain/holdings";
import {
  lastClose,
  refreshClose,
  manualClose,
} from "../src/services/eodQuotes";
import { refreshRate } from "../src/services/fxRates";
const date = "2026-12-25";
const usd = {
  ...item,
  currency: "USD" as const,
  fxRateToBase: "7.5",
  purchaseDate: date,
  currentPrice: 200,
};
const sold = {
  ...usd,
  status: "sold" as const,
  soldDate: date,
  resalePrice: 50,
};
const fund = {
  id: "f",
  market: "CN_FUND" as const,
  symbol: "110011",
  name: "样例",
  shares: "1000.25",
  avgCostCents: 400,
  currency: "CNY" as const,
  updatedAt: 1,
};
let db: Library;
beforeEach(async () => {
  db = new Library("finance");
  await db.initialize();
});
afterEach(() => db.delete());
it("keeps the locked purchase rate for all living costs", () => {
  const rows = [
    usd,
    { ...usd, id: "b", itemKind: "instant" as const },
    { ...usd, id: "c", itemKind: "consumable" as const },
  ];
  expect(spendingSummary(rows, date).totalCents).toBe(2274);
  expect(computeDailyLivingCost(rows, 1, date).totalDailyLivingCents).toBe(
    2274,
  );
  expect(summary([sold], date)).toMatchObject({
    investment: 758,
    resale: 375,
    net: 383,
  });
});
it("materializes exactly one sale, including retry, correction and undo", async () => {
  await Promise.all([db.saveItem(sold), db.saveItem(sold)]);
  expect(await db.cashFlows.toArray()).toMatchObject([
    { linkedItemId: item.id, amountCents: 50 },
  ]);
  await db.saveItem({ ...sold, resalePrice: 33 });
  await db.saveItem({ ...sold, resalePrice: 33 });
  expect(
    cashFlowSummary(
      await db.items.toArray(),
      await db.cashFlows.toArray(),
      date,
      date,
    ),
  ).toEqual({
    incomeCents: 248,
    livingCents: 758,
    nonLivingCents: 0,
    netCents: -510,
  });
  expect(await db.cashFlows.toArray()).toMatchObject([{ amountCents: 33 }]);
  await db.saveItem(usd);
  expect(await db.cashFlows.count()).toBe(0);
  await db.saveItem(sold);
  await db.removeItem(item.id);
  expect(await db.cashFlows.count()).toBe(0);
});
const income = {
  id: "i",
  direction: "income" as const,
  category: "salary" as const,
  amountCents: 1000,
  date,
  currency: "JPY" as const,
  baseCurrency: "CNY" as const,
  fxRateToBase: "0.045",
  tags: [],
  ownerId: "partner",
};
it("converts yen and rounds once", () => {
  expect(formatCurrency(120, "JPY")).toBe("120");
  expect(formatCurrency(-1, "USD")).toBe("-0.01");
  expect(formatCurrency(1, "GBP")).toBe("0.01");
  expect(convert(1000, income)).toBe(4500);
  expect(
    convert(-1, { ...usd, baseCurrency: "JPY", fxRateToBase: "150" }),
  ).toBe(-2);
  expect(() => product(["9999999999999999"])).toThrow();
});
it("separates income and investment losses from living spending", async () => {
  await db.saveItem(sold);
  await db.saveCashFlow(income);
  await db.saveCashFlow({
    ...income,
    id: "o",
    direction: "non_living_outflow",
    category: "investment_loss",
    amountCents: 100,
  });
  const items = await db.items.toArray(),
    flows = await db.cashFlows.toArray();
  expect(cashFlowSummary(items, flows, date, date)).toEqual({
    incomeCents: 4875,
    livingCents: 758,
    nonLivingCents: 450,
    netCents: 3667,
  });
  expect(
    cashFlowSummary(items, flows, "2025-01-01", "2025-12-31").netCents,
  ).toBe(0);
  expect(() => cashFlowSummary([], [], date, "2025-01-01")).toThrow();
  expect(computeDailyLivingCost(items, 1, date).totalDailyLivingCents).toBe(0);
  await db.moveToSelfAndRemoveOwner("partner");
  expect((await db.cashFlows.get("i"))?.ownerId).toBe("self");
  await expect(db.saveCashFlow(income)).rejects.toThrow();
});
it("prices fractional holdings before rounding and stores a daily snapshot", async () => {
  await db.saveHolding(fund);
  const h = await manualClose(db, "f", date, "4.1736", "4.1562");
  expect(holdingValue(h)).toEqual({ marketCents: 417464, changeCents: 1740 });
  const rates = { USD: "8" };
  expect(
    computePortfolioValuation([usd], date, "retention", rates),
  ).toMatchObject({ totalOriginalCents: 758, totalCurrentMarketCents: 1600 });
  const row = snapshot(date, -758, [usd, sold], [h], rates);
  expect(row).toEqual({
    date,
    baseCurrency: "CNY",
    cashFlowNetCents: -758,
    durableMarketCents: 1600,
    holdingsMarketCents: 417464,
    totalNetWorthCents: 418306,
  });
  await db.saveSnapshot(row);
  await db.saveSnapshot(row);
  expect(await db.netWorthSnapshots.count()).toBe(1);
});
const now = new Date("2026-12-25T12:00:00Z");
const quote = {
  status: "ok" as const,
  market: fund.market,
  symbol: fund.symbol,
  tradeDate: date,
  close: "4.1736",
  currency: fund.currency,
  source: "Eastmoney" as const,
};
it.each([
  ["US", "2026-07-06T19:59Z", "2026-07-02"],
  ["US", "2026-07-06T20:00Z", "2026-07-06"],
  ["US", "2026-12-25T17:00Z", "2026-12-24"],
  ["US", "2026-11-27T18:00Z", "2026-11-27"],
  ["CN_A", "2026-10-05T10:00Z", "2026-09-30"],
  ["HK", "2026-12-24T05:00Z", "2026-12-24"],
  ["CN_FUND", "2026-12-26T05:00Z", date],
  ["CN_A", "2026-12-28T06:59Z", date],
] as const)("selects completed %s session at %s", (m, t, d) =>
  expect(lastClose(m, new Date(t))).toBe(d),
);
it("reuses settled quotes, rejects mismatched or stale results and preserves manual changes", async () => {
  await db.saveHolding(fund);
  const fetch = vi.fn(async () => quote);
  const run = (force = false) => refreshClose(db, "f", { now, force, fetch });
  expect((await run()).status).toBe("ok");
  await run();
  expect(fetch).toHaveBeenCalledTimes(1);
  for (const patch of [
    { currency: "USD" },
    { tradeDate: "2026-12-24" },
    { symbol: "999999" },
    { close: "0" },
    { status: "partial", reason: "timeout" },
  ]) {
    fetch.mockResolvedValueOnce({ ...quote, ...patch } as typeof quote);
    expect((await run(true)).status).toBe("partial");
    expect((await db.holdings.get("f"))?.latestClose).toBe("4.1736");
  }
  fetch.mockImplementationOnce(async () => {
    await manualClose(db, "f", date, "5");
    return quote;
  });
  expect((await run(true)).status).toBe("partial");
  expect((await db.holdings.get("f"))?.latestClose).toBe("5");
});
it("caches actual FX dates and rejects stale or inverted responses", async () => {
  const pair = { currency: "USD" as const, baseCurrency: "CNY" as const };
  const value = {
    ...pair,
    status: "ok" as const,
    date: "2026-12-24",
    source: "Frankfurter/ECB" as const,
    rateToBase: "6.6791",
  };
  const fetch = vi.fn(async () => value);
  const run = (force = false) =>
    refreshRate(db, pair, { today: date, fetch, force });
  expect((await run()).rateToBase).toBe("6.6791");
  await run();
  expect(fetch).toHaveBeenCalledTimes(1);
  for (const patch of [
    { date: "2026-12-23" },
    { currency: "EUR" },
    { baseCurrency: "USD" },
    { status: "partial", reason: "network" },
  ]) {
    fetch.mockResolvedValueOnce({
      ...value,
      rateToBase: "8",
      ...patch,
    } as typeof value);
    expect(await run(true)).toMatchObject({
      status: "partial",
      rateToBase: "6.6791",
    });
  }
});
it("round trips v5 and rejects orphan, duplicate, altered or absent sales atomically", async () => {
  await db.saveSettings({
    ...(await db.preferences()),
    investmentsEnabled: false,
  });
  await db.saveItem(sold);
  await db.saveCashFlow(income);
  await db.saveHolding(fund);
  const h = await manualClose(db, "f", date, "4.1736");
  await db.saveSnapshot(snapshot(date, 5, [], [h], {}));
  await db.fxCache.put({
    currency: "USD",
    baseCurrency: "CNY",
    rateToBase: "8",
    date,
    checkedOn: date,
  });
  const json = await db.exportBackup(true),
    data = JSON.parse(json);
  const linked = data.cashFlows.find(
    (f: { linkedItemId?: string }) => f.linkedItemId,
  );
  const {
    accounts,
    pots,
    potBalances,
    transfers,
    adjustments,
    pools,
    engine,
    cashFlows,
    holdings,
    netWorthSnapshots,
    fxCache,
    ...old
  } = data;
  const { currency, baseCurrency, fxRateToBase, ...legacy } = sold;
  const { baseCurrency: base, investmentsEnabled, ...settings } = data.settings;
  await db.importBackup(
    JSON.stringify({ ...old, version: 4, settings, items: [legacy] }),
  );
  expect(await db.cashFlows.toArray()).toMatchObject([
    { category: "resale", currency: "CNY", fxRateToBase: "1" },
  ]);
  expect(await db.holdings.count()).toBe(0);
  expect(await db.fxCache.count()).toBe(0);
  expect(await db.netWorthSnapshots.count()).toBe(0);
  const {
    accounts: cards,
    pots: groups,
    potBalances: slots,
    transfers: moves,
    adjustments: corrections,
    pools: poolRows,
    engine: ignored,
    ...v5
  } = data;
  await db.importBackup(JSON.stringify({ ...v5, version: 5 }));
  expect(JSON.parse(await db.exportBackup(true))).toEqual({
    ...data,
    exportedAt: expect.any(String),
  });
  await db.importBackup(json);
  const current = async () => ({
    ...JSON.parse(await db.exportBackup(true)),
    exportedAt: null,
  });
  expect(await current()).toEqual({ ...data, exportedAt: null });
  for (const patch of [
    { cashFlows: [] },
    { cashFlows: [linked, linked] },
    { cashFlows: [{ ...linked, amountCents: 123 }] },
    { cashFlows: [{ ...linked, ownerId: "missing" }] },
    { cashFlows: [linked, { ...income, category: "investment_loss" }] },
    { cashFlows: [linked, { ...income, linkedItemId: "missing" }] },
    { holdings: [h, h] },
    { holdings: [{ ...h, latestCloseCents: 3 }] },
    { fxCache: [...fxCache, ...fxCache] },
    { netWorthSnapshots: [...netWorthSnapshots, ...netWorthSnapshots] },
    { settings: { ...data.settings, baseCurrency: "EUR" } },
  ]) {
    await expect(
      db.importBackup(JSON.stringify({ ...data, ...patch })),
    ).rejects.toThrow();
    expect(await current()).toEqual({ ...data, exportedAt: null });
  }
  await expect(db.saveCashFlow(linked)).rejects.toThrow();
});
it("defaults new local purchases to the configured base without relabelling history", async () => {
  await db.saveSettings({ ...(await db.preferences()), baseCurrency: "GBP" });
  const { currency, baseCurrency, fxRateToBase, ...local } = item;
  await db.saveItem(local);
  expect(await db.items.get(item.id)).toMatchObject({
    currency: "GBP",
    baseCurrency: "GBP",
    fxRateToBase: "1",
  });
  await expect(
    db.saveSettings({ ...(await db.preferences()), baseCurrency: "USD" }),
  ).rejects.toThrow();
});
it("deduplicates concurrent misses, remembers a lagging NAV and allows forced catch-up", async () => {
  await db.saveHolding(fund);
  const fetch = vi.fn(async () => ({ ...quote, tradeDate: "2026-12-24" }));
  const run = () => refreshClose(db, "f", { now, fetch });
  await Promise.all([run(), run()]);
  expect(await run()).toMatchObject({ status: "partial", reason: "pending" });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(
    await refreshClose(db, "f", { now, force: true, fetch: async () => quote }),
  ).toMatchObject({ status: "ok" });
  await expect(manualClose(db, "f", "2026-12-24", "2")).rejects.toThrow();
});
it("uses offline seed or identity without fabricating a market date", async () => {
  const fetch = vi.fn(async () => ({
    status: "partial" as const,
    reason: "timeout" as const,
  }));
  const pair = { currency: "GBP" as const, baseCurrency: "EUR" as const };
  const run = () => refreshRate(db, pair, { fetch, today: date });
  const [r] = await Promise.all([run(), run()]);
  expect(r.status).toBe("partial");
  expect(Number(r.rateToBase)).toBeCloseTo(8.5 / 7.1);
  expect(
    await refreshRate(db, { ...pair, currency: "EUR" }, { fetch }),
  ).toEqual({ status: "ok", rateToBase: "1" });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(await db.fxCache.count()).toBe(0);
});
it("takes a single consistent net worth reading from both ledgers and the latest FX cache", async () => {
  await db.saveItem(usd);
  await db.saveHolding(fund);
  await manualClose(db, "f", date, "4.1736");
  await db.fxCache.put({
    currency: "USD",
    baseCurrency: "CNY",
    rateToBase: "8",
    date,
    checkedOn: date,
  });
  expect(await db.captureNetWorth(date)).toMatchObject({
    cashFlowNetCents: -758,
    durableMarketCents: 1600,
    holdingsMarketCents: 417464,
    totalNetWorthCents: 418306,
  });
});
it("supports closed and short sessions over the year boundary", () => {
  expect(lastClose("CN_A", new Date("2027-01-01T10:00Z"))).toBe("2026-12-31");
  expect(lastClose("HK", new Date("2027-02-09T05:00Z"))).toBe("2027-02-05");
  expect(lastClose("US", new Date("2027-11-26T18:00Z"))).toBe("2027-11-26");
});
it("does not fabricate a zero price or currency when a valuation is unavailable", async () => {
  expect(holdingValue(fund)).toBeNull();
  expect(snapshot(date, 0, [], [fund], {}).holdingsMarketCents).toBe(0);
  await db.saveHolding({ ...fund, currency: "USD" });
  const h = await manualClose(db, "f", date, "1");
  expect(snapshot(date, 0, [], [h], {})).toMatchObject({
    holdingsMarketCents: 0,
    missingRateCount: 1,
  });
  expect(snapshot(date, 0, [], [h], { USD: "7" }).holdingsMarketCents).toBe(
    700175,
  );
  expect(holdingValue(h)?.changeCents).toBeNull();
  await db.saveItem(usd);
  expect(JSON.parse(await db.exportBackup()).cashFlows).toEqual([]);
});
it("retains a manual price if the feed still reports the previous session", async () => {
  expect((await refreshClose(db, "f")).status).toBe("partial");
  await db.saveHolding(fund);
  await manualClose(db, "f", "2026-12-24", "3");
  const r = await refreshClose(db, "f", {
    now,
    fetch: async () => ({ ...quote, tradeDate: "2026-12-24" }),
  });
  expect(r).toMatchObject({ status: "partial", holding: { latestClose: "3" } });
});
it("discards a superseded response when two refreshes overlap", async () => {
  await db.saveHolding(fund);
  const fetch = async () => {
    await refreshClose(db, "f", {
      now,
      force: true,
      fetch: async () => ({ ...quote, close: "5" }),
    });
    return quote;
  };
  expect((await refreshClose(db, "f", { now, fetch })).status).toBe("partial");
  expect((await db.holdings.get("f"))?.latestClose).toBe("5");
  const pair = { currency: "EUR" as const, baseCurrency: "CNY" as const };
  const value = {
    ...pair,
    date,
    rateToBase: "7",
    source: "Frankfurter/ECB" as const,
    status: "ok" as const,
  };
  const newer = async () => {
    await refreshRate(db, pair, {
      today: date,
      force: true,
      fetch: async () => value,
    });
    return { ...value, rateToBase: "1" };
  };
  expect(
    await refreshRate(db, pair, { today: date, fetch: newer }),
  ).toMatchObject({ status: "partial", rateToBase: "7" });
  expect(
    await refreshRate(db, pair, {
      today: date,
      force: true,
      fetch: async () => ({ ...value, date: "2026-12-26" }),
    }),
  ).toMatchObject({ status: "partial", rateToBase: "7" });
});
it("rolls back linked writes when the ledger fails", async () => {
  const fail = () => {
    throw Error("full");
  };
  db.cashFlows.hook("creating", fail);
  await expect(db.saveItem(sold)).rejects.toThrow("full");
  db.cashFlows.hook("creating").unsubscribe(fail);
  expect(await db.items.count()).toBe(0);
});
it("merges parallel preference patches without nesting incompatible table scopes", async () => {
  await Promise.all([
    db.saveSettings({ hapticsEnabled: false }),
    db.saveSettings({ investmentsEnabled: false }),
  ]);
  expect(await db.preferences()).toMatchObject({
    hapticsEnabled: false,
    investmentsEnabled: false,
  });
});
it("suppresses repeated offline FX attempts across connections and permits explicit retry", async () => {
  const pair = { currency: "JPY" as const, baseCurrency: "HKD" as const };
  const fetch = vi.fn(async () => ({
    status: "partial" as const,
    reason: "network" as const,
  }));
  const other = new Library(db.name);
  try {
    await refreshRate(db, pair, { fetch, today: date });
    expect(
      (await refreshRate(other, pair, { fetch, today: date })).status,
    ).toBe("partial");
    expect(fetch).toHaveBeenCalledTimes(1);
    await refreshRate(other, pair, { fetch, today: date, force: true });
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    other.close();
  }
});
it("keeps restored empty caches empty when a pre-restore response arrives", async () => {
  const json = await db.exportBackup();
  const pair = { currency: "EUR" as const, baseCurrency: "USD" as const };
  const fetch = async () => {
    await db.importBackup(json);
    return {
      ...pair,
      date,
      rateToBase: "1.2",
      source: "Frankfurter/ECB" as const,
      status: "ok" as const,
    };
  };
  expect((await refreshRate(db, pair, { fetch, today: date })).status).toBe(
    "partial",
  );
  expect(await db.fxCache.count()).toBe(0);
});
it("recovers an abandoned FX request after its bounded lease", async () => {
  const pair = { currency: "GBP" as const, baseCurrency: "USD" as const };
  const fetch = vi.fn(async () => ({
    status: "partial" as const,
    reason: "timeout" as const,
  }));
  const receipt = {
    key: "fx:GBPUSD",
    day: date,
    token: "prior",
    startedAt: Date.now(),
  };
  await db.marketChecks.put(receipt);
  expect(await refreshRate(db, pair, { today: date, fetch })).toMatchObject({
    reason: "pending",
  });
  expect(fetch).not.toHaveBeenCalled();
  await db.marketChecks.put({ ...receipt, startedAt: 1 });
  await refreshRate(db, pair, { today: date, fetch });
  expect(fetch).toHaveBeenCalledTimes(1);
});
it("upgrades the v4 IndexedDB schema and backfills only known sales once", async () => {
  const name = crypto.randomUUID();
  const old = new Dexie(name);
  old.version(4).stores({
    categoryAffinity: "[key+categoryId],key",
    items:
      "id,categoryId,purchaseDate,status,updatedAt,ownerId,*tags,itemKind,&reorderedFrom",
    categories: "id,&name,order",
    owners: "id,&name,order",
    settings: "",
    tagAffinity: "[key+tag],key",
  });
  const { currency, baseCurrency, fxRateToBase, ...legacy } = sold;
  await old
    .table("items")
    .bulkAdd([legacy, { ...legacy, id: "unknown", resalePrice: undefined }]);
  await old
    .table("settings")
    .put({ currencySymbol: "$", hapticsEnabled: false }, "app");
  old.close();
  const upgraded = new Library(name);
  try {
    await upgraded.open();
    upgraded.close();
    await upgraded.open();
    expect(await upgraded.preferences()).toEqual({
      themeMode: "dark",
      downloadLanes: 16,
      currencySymbol: "$",
      hapticsEnabled: false,
      baseCurrency: "CNY",
      investmentsEnabled: true,
      cardMaterialEnabled: true,
    });
    expect(await upgraded.cashFlows.toArray()).toMatchObject([
      {
        linkedItemId: sold.id,
        amountCents: 50,
        fxRateToBase: "1",
        currency: "CNY",
      },
    ]);
  } finally {
    await upgraded.delete();
  }
});
it("locks a separate sale-day FX rate without repricing the original purchase", async () => {
  const later = { ...sold, resaleFxRateToBase: 8, soldDate: "2026-12-26" };
  await db.saveItem(later);
  expect(summary([later], later.soldDate)).toMatchObject({
    investment: 758,
    resale: 400,
  });
  expect(
    cashFlowSummary(
      [later],
      await db.cashFlows.toArray(),
      later.soldDate,
      later.soldDate,
    ).netCents,
  ).toBe(400);
});
it("shares a quote request across connections and ignores its receipt after restore", async () => {
  await db.saveHolding(fund);
  const other = new Library(db.name);
  const json = await db.exportBackup();
  const fetch = async () => {
    const second = vi.fn(async () => quote);
    expect(
      await refreshClose(other, "f", { now, fetch: second }),
    ).toMatchObject({ reason: "pending" });
    expect(second).not.toHaveBeenCalled();
    await other.importBackup(json);
    return quote;
  };
  try {
    expect(await refreshClose(db, "f", { now, fetch })).toMatchObject({
      reason: "superseded",
    });
    expect(await db.holdings.get("f")).toEqual(fund);
  } finally {
    other.close();
  }
});
it("keeps valuation ties deterministic and future purchases out of daily cost", () => {
  expect(
    computeItemValuation(usd, "2026-01-01")?.estimatedDailyCostCents,
  ).toBeNull();
  expect(
    computePortfolioValuation(
      [{ ...usd, id: "z" }, usd],
      date,
    ).mostValueRetainingTop.map((row) => row.id),
  ).toEqual(["a", "z"]);
});
it("rejects missing foreign rates instead of silently locking parity", async () => {
  const { fxRateToBase, ...foreign } = usd;
  await expect(db.saveItem(foreign as typeof usd)).rejects.toThrow();
  expect(await db.items.count()).toBe(0);
});
it("locks the latest available cached rate when reordering a foreign batch", async () => {
  const batch = { ...usd, itemKind: "consumable" as const };
  await db.saveItem(batch);
  await db.fxCache.put({
    currency: "USD",
    baseCurrency: "CNY",
    rateToBase: "8",
    date: "2024-02-23",
    checkedOn: "2024-02-23",
  });
  const next = await db.reorderConsumable(batch.id);
  expect(next.fxRateToBase).toBe("8");
  expect((await db.items.get(batch.id))?.fxRateToBase).toBe("7.5");
});
const yenSale = {
  ...sold,
  currency: "JPY" as const,
  purchasePrice: 10000,
  fxRateToBase: "0.048",
  purchaseDate: "2026-12-15",
  resaleCurrency: "CNY" as const,
  resalePrice: 32050,
};
it("freezes JPY purchase and CNY proceeds independently across FX changes and restore", async () => {
  expect(cost(yenSale, date)).toEqual({ days: 10, net: 15950, daily: 1595 });
  await db.saveItem(yenSale);
  await db.fxCache.put({
    currency: "JPY",
    baseCurrency: "CNY",
    rateToBase: "0.041",
    date,
    checkedOn: date,
  });
  const json = await db.exportBackup();
  await db.removeItem(item.id);
  await db.importBackup(json);
  const items = await db.items.toArray(),
    flows = await db.cashFlows.toArray();
  expect(items).toMatchObject([{ resaleCurrency: "CNY" }]);
  expect(summary(items, date)).toMatchObject({
    investment: 48000,
    resale: 32050,
    net: 15950,
  });
  expect(flows).toMatchObject([
    {
      linkedItemId: item.id,
      currency: "CNY",
      amountCents: 32050,
      fxRateToBase: "1",
    },
  ]);
  expect(cashFlowSummary(items, flows, items[0].purchaseDate, date)).toEqual({
    livingCents: 48000,
    incomeCents: 32050,
    nonLivingCents: 0,
    netCents: -15950,
  });
});
it("persists a manual non-base resale lock, corrects one flow, and rejects mismatched imports", async () => {
  const sale = {
    ...yenSale,
    resaleCurrency: "USD" as const,
    resaleFxRateToBase: 7,
    resalePrice: 4001,
  };
  await db.saveItem(sale);
  const tuned = { ...sale, resaleFxRateToBase: 7.125 };
  await db.saveItem(tuned);
  await db.fxCache.put({
    currency: "USD",
    baseCurrency: "CNY",
    rateToBase: "8",
    date,
    checkedOn: date,
  });
  const json = await db.exportBackup();
  await db.importBackup(json);
  const rows = await db.items.toArray();
  expect(rows).toMatchObject([tuned]);
  expect(cost(rows[0], date)).toEqual({ days: 10, net: 19493, daily: 1949 });
  expect(summary(rows, date)).toMatchObject({
    investment: 48000,
    resale: 28507,
    net: 19493,
  });
  const flows = await db.cashFlows.toArray();
  expect(flows).toMatchObject([
    {
      linkedItemId: item.id,
      currency: "USD",
      amountCents: 4001,
      fxRateToBase: "7.125",
      date,
    },
  ]);
  expect(cashFlowSummary(rows, flows, date, date).incomeCents).toBe(28507);
  for (const patch of [{ currency: "JPY" }, { fxRateToBase: "7" }]) {
    const data = JSON.parse(json);
    Object.assign(data.cashFlows[0], patch);
    await expect(db.importBackup(JSON.stringify(data))).rejects.toThrow();
    expect(await db.cashFlows.toArray()).toEqual(flows);
  }
  await expect(
    db.saveItem({ ...sale, resaleFxRateToBase: undefined }),
  ).rejects.toThrow();
  await expect(
    db.saveItem({ ...yenSale, resaleFxRateToBase: 2 }),
  ).rejects.toThrow();
});
it("restores v4 atomically, rebuilding both affinity tables and one local resale", async () => {
  await db.saveItem({ ...yenSale, tags: ["出行"] });
  await db.saveHolding(fund);
  await db.saveCashFlow(income);
  const saved = JSON.parse(await db.exportBackup());
  const {
    accounts,
    pots,
    potBalances,
    transfers,
    adjustments,
    pools,
    engine,
    cashFlows,
    holdings,
    fxCache,
    netWorthSnapshots,
    ...legacy
  } = saved;
  const { currency, baseCurrency, fxRateToBase, resaleCurrency, ...old } =
    yenSale;
  const v4 = JSON.stringify({
    ...legacy,
    version: 4,
    items: [{ ...old, name: "合成相机", tags: ["摄影"], objectClass: "相机" }],
    categoryAffinity: [],
    tagAffinity: [],
    settings: { currencySymbol: "¥", hapticsEnabled: true },
  });
  const fail = () => {
    throw Error("late rebuild failure");
  };
  db.tagAffinity.hook("creating", fail);
  try {
    await expect(db.importBackup(v4)).rejects.toThrow("late rebuild failure");
  } finally {
    db.tagAffinity.hook("creating").unsubscribe(fail);
  }
  expect({
    ...JSON.parse(await db.exportBackup()),
    exportedAt: saved.exportedAt,
  }).toEqual(saved);
  await db.importBackup(v4);
  await db.importBackup(v4);
  expect(await db.cashFlows.toArray()).toMatchObject([
    { currency: "CNY", fxRateToBase: "1", amountCents: 32050 },
  ]);
  expect(
    await db.categoryAffinity.get(["object:相机", "digital"]),
  ).toMatchObject({ count: 1 });
  expect(await db.tagAffinity.get(["category:digital", "摄影"])).toMatchObject({
    count: 1,
  });
});

it("invalidates quotes, previous close and receipts when a position is corrected mid-request", async () => {
  await db.saveHolding(fund);
  const first = await manualClose(db, "f", date, "4", "3");
  const changed = {
    ...first,
    symbol: "000001",
    updatedAt: first.updatedAt + 1,
  };
  const slow = await refreshClose(db, "f", {
    now,
    force: true,
    fetch: async () => {
      await db.saveHolding(changed);
      const cleared = await db.holdings.get("f");
      for (const field of [
        "latestClose",
        "latestCloseDate",
        "closeSource",
        "latestCloseCents",
        "previousClose",
        "previousCloseCents",
        "checkedThrough",
      ])
        expect(Reflect.get(cleared!, field)).toBeUndefined();
      const newer = await refreshClose(db, "f", {
        now,
        fetch: async () => ({ ...quote, symbol: changed.symbol, close: "8" }),
      });
      expect(newer.holding?.latestClose).toBe("8");
      return quote;
    },
  });
  expect(slow.status).toBe("partial");
  expect(await db.holdings.get("f")).toMatchObject({
    symbol: changed.symbol,
    latestClose: "8",
  });
  await expect(db.saveHolding(first)).rejects.toThrow();
});
it.each([{ currency: "USD" as const }, { market: "CN_A" as const }])(
  "invalidates cached prices on identity change %o",
  async (patch) => {
    await db.saveHolding(fund);
    const first = await manualClose(db, "f", date, "4", "3");
    await db.saveHolding({
      ...first,
      ...patch,
      updatedAt: first.updatedAt + 1,
    });
    expect((await db.holdings.get("f"))?.latestClose).toBeUndefined();
  },
);
it("infers manual previous closes only across consecutive sessions", async () => {
  await db.saveHolding({
    ...fund,
    market: "CN_A",
    symbol: "600519",
    shares: "10",
  });
  await manualClose(db, "f", "2026-12-21", "100");
  expect(
    holdingValue(await manualClose(db, "f", date, "120"))?.changeCents,
  ).toBeNull();
  expect(
    holdingValue(await manualClose(db, "f", "2026-12-28", "121"))?.changeCents,
  ).toBe(1000);
  expect(
    holdingValue(await manualClose(db, "f", "2026-12-28", "122"))?.changeCents,
  ).toBe(2000);
  expect(
    holdingValue(await manualClose(db, "f", "2026-12-31", "123", "125"))
      ?.changeCents,
  ).toBe(-2000);
  expect(
    holdingValue(await manualClose(db, "f", "2027-01-04", "124"))?.changeCents,
  ).toBe(1000);
});
it("does not use an older provider bar as the previous session", async () => {
  await db.saveHolding(fund);
  const result = await refreshClose(db, "f", {
    now,
    fetch: async () => ({
      ...quote,
      previousTradeDate: "2026-12-21",
      previousClose: "1",
    }),
  });
  expect(holdingValue(result.holding!)?.changeCents).toBeNull();
});

it("persists partial totals and clears exclusions when prices and FX arrive", async () => {
  await db.saveItem({ ...usd, currentPrice: undefined });
  await db.saveHolding(fund);
  await db.saveHolding({ ...fund, id: "us", currency: "USD" });
  await db.saveHolding({ ...fund, id: "unpriced" });
  await manualClose(db, "f", date, "1");
  await manualClose(db, "us", date, "1");
  const row = await db.captureNetWorth(date);
  expect(row).toMatchObject({
    baseCurrency: "CNY",
    totalNetWorthCents: 99267,
    missingRateCount: 1,
    missingCloseCount: 1,
    missingDurableCount: 1,
  });
  await db.importBackup(await db.exportBackup());
  expect(await db.netWorthSnapshots.get(date)).toEqual(row);
  await db.fxCache.put({
    currency: "USD",
    baseCurrency: "CNY",
    date,
    checkedOn: date,
    rateToBase: "7",
  });
  await manualClose(db, "unpriced", date, "1");
  const next = await db.captureNetWorth(date);
  expect(next.holdingsMarketCents).toBe(900225);
  expect(next.missingRateCount).toBeUndefined();
  expect(next.missingCloseCount).toBeUndefined();
});

it("keeps unknown unit cost distinct from zero across backup and rounds the price difference once", async () => {
  await db.saveHolding({ ...fund, avgCostCents: undefined, shares: "0.5" });
  await manualClose(db, "f", date, "4.01");
  await db.importBackup(await db.exportBackup());
  const h = (await db.holdings.get("f"))!;
  expect(holdingValue(h)?.marketCents).toBe(201);
  expect(holdingProfitCents(h)).toBeNull();
  expect(holdingProfitCents(fund)).toBeNull();
  expect(holdingProfitCents({ ...h, avgCostCents: 0 })).toBe(201);
  expect(holdingProfitCents({ ...h, avgCostCents: 402 })).toBe(-1);
  expect(holdingProfitCents({ ...h, avgCostCents: 401 })).toBe(0);
  expect(
    holdingProfitCents({
      ...h,
      avgCostCents: 400,
      currency: "JPY",
      latestClose: "402",
    }),
  ).toBe(1);
});

it("requires confirmation of the exact same-session replacement after restore", async () => {
  await db.saveHolding(fund);
  const h = await manualClose(db, "f", date, "5");
  await db.importBackup(await db.exportBackup());
  const opts = { now, force: true, fetch: async () => quote };
  const preview = await refreshClose(db, "f", opts);
  expect(preview).toMatchObject({
    status: "partial",
    reason: "manual",
    holding: { latestClose: "5", closeSource: "manual" },
    candidate: { latestClose: quote.close },
  });
  expect(await db.holdings.get("f")).toEqual(h);
  if (!("candidate" in preview) || !preview.candidate)
    throw Error("missing candidate");
  const confirm = { ...opts, confirmManual: preview.candidate };
  expect(
    (
      await refreshClose(db, "f", {
        ...confirm,
        fetch: async () => ({ ...quote, close: "6" }),
      })
    ).status,
  ).toBe("partial");
  expect(await refreshClose(db, "f", confirm)).toMatchObject({
    status: "ok",
    holding: { latestClose: quote.close, closeSource: quote.source },
  });
  await manualClose(db, "f", "2026-12-28", "7");
  expect(
    await refreshClose(db, "f", {
      now: new Date("2026-12-29T12:00Z"),
      fetch: async () => ({ ...quote, tradeDate: "2026-12-29" }),
    }),
  ).toMatchObject({ status: "ok", holding: { closeSource: quote.source } });
});

it("drops cancelled responses even after reopening investments", async () => {
  await db.saveHolding(fund);
  const controller = new AbortController();
  const result = await refreshClose(db, "f", {
    now,
    signal: controller.signal,
    fetch: async () => {
      controller.abort();
      await db.saveSettings({ investmentsEnabled: false });
      await db.saveSettings({ investmentsEnabled: true });
      return quote;
    },
  });
  expect(result.status).toBe("partial");
  expect(await db.holdings.get("f")).toEqual(fund);
});

it("rejects stale same-day quote fields in a newer position edit", async () => {
  await db.saveHolding(fund);
  const stale = await manualClose(db, "f", date, "4");
  const revised = await manualClose(db, "f", date, "5");
  await expect(
    db.saveHolding({ ...stale, shares: "3", updatedAt: revised.updatedAt + 1 }),
  ).rejects.toThrow("持仓已更新");
  expect(await db.holdings.get("f")).toEqual(revised);
});

it("blocks refresh while disabled and ignores an in-flight reply after disabling", async () => {
  await db.saveHolding(fund);
  const fetch = vi.fn(async () => {
    await db.saveSettings({ investmentsEnabled: false });
    return quote;
  });
  for (let i = 0; i < 2; i++)
    expect(await refreshClose(db, "f", { now, fetch })).toMatchObject({
      status: "partial",
      reason: "disabled",
    });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(await db.holdings.get("f")).toEqual(fund);
});

it("counts each living flow once in the same spending breakdown as items", () => {
  const rent = {
    id: item.id,
    ownerId: "self",
    tags: ["合租"],
    date,
    categoryId: "rent",
    amount: 30000,
  };
  const meal = { ...item, purchaseDate: date, purchasePrice: 1800 };
  const payments = [
    rent,
    rent,
    { ...rent, id: "prior", date: "2026-11-25" },
    { ...rent, id: "future", date: "2026-12-26" },
  ];
  expect(spendingSummary([meal], date, { range: "month" }, payments)).toEqual({
    totalCents: 31800,
    categories: [
      { categoryId: "rent", amount: 30000, basisPoints: 9434 },
      { categoryId: item.categoryId, amount: 1800, basisPoints: 566 },
    ],
    days: [{ date, amount: 31800 }],
    months: [{ month: "2026-12", amount: 31800 }],
  });
  expect(
    spendingSummary([meal], date, { range: "30d", tag: "合租" }, payments)
      .totalCents,
  ).toBe(30000);
  expect(
    spendingSummary([meal], date, { ownerId: "partner" }, payments).totalCents,
  ).toBe(0);
  expect(
    spendingSummary([meal], date, { range: "month" }, [
      ...payments,
      { ...rent, id: "reversal", amount: -30000 },
    ]),
  ).toMatchObject({ totalCents: 1800, days: [{ date, amount: 1800 }] });
});
