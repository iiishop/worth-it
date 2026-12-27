import "fake-indexeddb/auto";
import { draft, savePosition } from "../src/pages/position";
import { it, expect, vi } from "vitest";
import { library as db } from "../src/data/library";
import { recoverPreferences } from "../src/theme/preferences";
import { refreshClose } from "../src/services/eodQuotes";

it("recovers the off switch on reload and rejects a pre-disable quote even after re-opening", async () => {
  await db.initialize();
  const h = {
    id: "synthetic",
    name: "合成",
    symbol: "600001",
    market: "CN_A",
    currency: "CNY",
    shares: "10",
    avgCostCents: 100,
    updatedAt: 1,
  } as const;
  await db.saveHolding(h);
  let enabled = false;
  vi.stubGlobal("sessionStorage", {
    getItem: () => JSON.stringify({ investmentsEnabled: enabled }),
    removeItem: () => {},
  });
  function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => (resolve = done));
    return { promise, resolve };
  }
  const started = deferred(),
    finish = deferred();
  try {
    const late = refreshClose(db, h.id, {
      fetch: async ({ through }) => {
        started.resolve();
        await finish.promise;
        return {
          ...h,
          status: "ok",
          tradeDate: through,
          close: "11",
          source: "Tencent",
        };
      },
    });
    await started.promise;
    await recoverPreferences();
    expect.soft((await db.preferences()).investmentsEnabled).toBe(false);
    enabled = true;
    await recoverPreferences();
    finish.resolve();
    await late;
    expect((await db.preferences()).investmentsEnabled).toBe(true);
    expect((await db.holdings.get(h.id))?.latestClose).toBeUndefined();
    expect((await db.holdings.get(h.id))?.shares).toBe("10");
  } finally {
    vi.unstubAllGlobals();
    await db.delete();
  }
});

it("serializes duplicate symbols, validates completed sessions and rejects stale edits", async () => {
  await db.open();
  await db.initialize();
  const row = {
    ...draft(),
    symbol: "600001",
    shares: "10.75",
    price: "10",
    date: "2026-01-05",
  };
  try {
    await expect(savePosition({ ...row, date: "2026-01-04" })).rejects.toThrow(
      "交易日",
    );
    await expect(savePosition({ ...row, date: "2099-01-05" })).rejects.toThrow(
      "交易日",
    );
    const both = await Promise.allSettled([
      savePosition(row),
      savePosition({ ...row, id: "duplicate" }),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const [old] = await db.holdings.toArray();
    expect(old.closeSource).toBe("manual");
    expect(old.avgCostCents).toBeUndefined();
    await savePosition({ ...draft(old), shares: "20" }, old);
    await expect(
      savePosition({ ...draft(old), shares: "8" }, old),
    ).rejects.toThrow("持仓已变化");
    const edited = (await db.holdings.get(old.id))!;
    expect(edited.latestClose).toBe("10");
    await savePosition({ ...draft(edited), symbol: "600002" }, edited);
    expect((await db.holdings.get(old.id))?.latestClose).toBeUndefined();
  } finally {
    await db.delete();
  }
});
