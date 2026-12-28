import "fake-indexeddb/auto";
import { expect, it } from "vitest";
import { Library } from "../src/data/library";
import { cost } from "../src/domain/cost";
import { item } from "./item";

it.each([1, 2, 3, 4, 5, 6, 7, 8, 9])(
  "restores v%i durable days into v9 without adding a day",
  async (version) => {
    const db = new Library("legacy-usage-" + version);
    try {
      await db.initialize();
      await db.saveItem({
        ...item,
        purchasePrice: 29000,
        purchaseDate: "2026-01-01",
      });
      const {
        items,
        categories,
        settings,
        exportedAt,
        owners,
        cashFlows,
        holdings,
        netWorthSnapshots,
        fxCache,
        engine,
        accounts,
        pots,
        potBalances,
        transfers,
        adjustments,
        pools,
      } = JSON.parse(await db.exportBackup());
      const snapshot = {
        version,
        items,
        categories,
        settings,
        ...(version >= 2 && { exportedAt }),
        ...(version >= 3 && { owners }),
        ...(version >= 5 && {
          cashFlows,
          holdings,
          netWorthSnapshots,
          fxCache,
        }),
        ...(version >= 6 && { engine }),
        ...(version >= 7 && {
          accounts,
          pots,
          potBalances,
          transfers,
          adjustments,
        }),
        ...(version >= 8 && { pools }),
      };
      await db.removeItem(item.id);
      await db.importBackup(JSON.stringify(snapshot));
      const row = await db.items.get(item.id);
      expect(cost(row!, "2026-01-30")).toEqual({
        net: 29000,
        days: 29,
        daily: 1000,
      });
      expect(JSON.parse(await db.exportBackup()).version).toBe(9);
    } finally {
      await db.delete();
    }
  },
);
