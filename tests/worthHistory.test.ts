import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { Library } from "../src/data/library";
import type { NetWorthSnapshotRecord } from "../src/domain/holdings";
import {
  describeSnapshotPlan,
  formatCurrencyCounts,
  partitionWorthHistory,
  snapshotCurrency,
  summarizeSnapshotPlan,
} from "../src/domain/worthHistory";
import { planBase } from "../src/services/exchange";
import { item } from "./item";

function snap(
  date: string,
  total: number,
  baseCurrency?: NetWorthSnapshotRecord["baseCurrency"],
): NetWorthSnapshotRecord {
  return {
    date,
    ...(baseCurrency ? { baseCurrency } : {}),
    cashFlowNetCents: total,
    durableMarketCents: 0,
    holdingsMarketCents: 0,
    totalNetWorthCents: total,
  };
}

describe("worthHistory domain helpers", () => {
  it("partitions snapshots by effective currency without mutating amounts", () => {
    const rows: NetWorthSnapshotRecord[] = [
      snap("2026-11-01", 12300, "CNY"),
      snap("2026-12-15", 2500, "EUR"),
      snap("2026-12-25", 4700), // legacy unmarked row
      snap("2026-12-27", 3100, "USD"),
      snap("2026-12-28", 5000, "CNY"),
      snap("2026-12-29", 0, "CNY"),
    ];

    expect(snapshotCurrency(rows[2], "CNY")).toBe("CNY");
    const cnyView = partitionWorthHistory(rows, "CNY");
    expect(cnyView.active.map((r) => [r.date, r.totalNetWorthCents])).toEqual([
      ["2026-11-01", 12300],
      ["2026-12-25", 4700],
      ["2026-12-28", 5000],
      ["2026-12-29", 0],
    ]);
    // Ordered by latest date descending: USD (12-27) before EUR (12-15)
    expect(cnyView.otherSummary).toEqual([
      { currency: "USD", count: 1 },
      { currency: "EUR", count: 1 },
    ]);
    expect(formatCurrencyCounts(cnyView.otherSummary)).toBe(
      "USD 1 天、EUR 1 天",
    );
    expect(cnyView.otherGroups[0].rows[0]).toMatchObject({
      date: "2026-12-27",
      baseCurrency: "USD",
      totalNetWorthCents: 3100,
    });
  });

  it("handles zero active-currency snapshots while preserving other currencies", () => {
    const rows = [
      snap("2026-12-27", -1800, "CNY"),
      snap("2026-12-28", -1800, "CNY"),
    ];
    const usdView = partitionWorthHistory(rows, "USD");
    expect(usdView.active).toEqual([]);
    expect(usdView.otherSummary).toEqual([{ currency: "CNY", count: 2 }]);
    expect(usdView.otherGroups[0].rows.map((r) => r.date)).toEqual([
      "2026-12-27",
      "2026-12-28",
    ]);
  });

  it("summarizes and describes switch plans across single, mixed, return, and empty histories", () => {
    const switchRows = [
      snap("2026-12-27", -1800, "CNY"),
      snap("2026-12-28", -1800, "CNY"),
      snap("2026-12-29", -1800, "CNY"),
    ];
    const toUsd = summarizeSnapshotPlan(switchRows, "CNY", "USD", "2026-12-29");
    expect(toUsd).toEqual({
      targetDays: 0,
      other: [{ currency: "CNY", count: 2 }],
      hasToday: true,
    });
    expect(describeSnapshotPlan(toUsd, "USD")).toContain("保留 CNY 2 天");
    expect(describeSnapshotPlan(toUsd, "USD")).toContain("每日明细");
    expect(describeSnapshotPlan(toUsd, "USD")).toContain("今日按 USD 重算");

    const backRows = [
      snap("2026-12-27", -1800, "CNY"),
      snap("2026-12-28", -1800, "CNY"),
      snap("2026-12-29", -269, "USD"),
    ];
    const backCny = summarizeSnapshotPlan(backRows, "USD", "CNY", "2026-12-29");
    expect(backCny).toEqual({
      targetDays: 2,
      other: [],
      hasToday: true,
    });
    expect(describeSnapshotPlan(backCny, "CNY")).toContain("恢复 2 天原币走势");

    const mixedRows = [
      snap("2026-11-01", 12300, "CNY"),
      snap("2026-12-15", 2500, "CNY"),
      snap("2026-12-25", 4700), // unmarked legacy -> fromBase (CNY)
      snap("2026-12-27", 3100, "USD"),
      snap("2026-12-28", 5000, "CNY"),
      snap("2026-12-29", 0, "CNY"),
    ];
    const mixedToUsd = summarizeSnapshotPlan(
      mixedRows,
      "CNY",
      "USD",
      "2026-12-29",
    );
    expect(mixedToUsd).toEqual({
      targetDays: 1,
      other: [{ currency: "CNY", count: 4 }],
      hasToday: true,
    });
    expect(describeSnapshotPlan(mixedToUsd, "USD")).toContain("USD 已有 1 天");
    expect(describeSnapshotPlan(mixedToUsd, "USD")).toContain("CNY 4 天");

    const onlyToday = summarizeSnapshotPlan(
      [snap("2026-12-29", 0, "CNY")],
      "CNY",
      "USD",
      "2026-12-29",
    );
    expect(describeSnapshotPlan(onlyToday, "USD")).toBe(
      "净资产快照：今日快照将按 USD 重算。",
    );

    const empty = summarizeSnapshotPlan([], "CNY", "USD", "2026-12-29");
    expect(describeSnapshotPlan(empty, "USD")).toBe("");
  });
});

describe("planBase snapshot preservation", () => {
  it("reports legacy and mixed snapshots before apply without mutating on cancel, then stamps legacy rows on apply", async () => {
    const db = new Library(crypto.randomUUID());
    try {
      await db.initialize();
      await db.saveItem(item);
      await db.netWorthSnapshots.bulkPut([
        snap("2025-11-01", 12300, "CNY"),
        snap("2025-12-15", 2500, "CNY"),
        snap("2025-12-25", 4700),
        snap("2025-12-27", 3100, "USD"),
        snap("2025-12-28", 5000, "CNY"),
      ]);
      const plan = await planBase(db, "USD", async () => ({
        rate: "0.14",
        source: "test",
      }));
      expect(plan.snapshots).toEqual({
        targetDays: 1,
        other: [{ currency: "CNY", count: 4 }],
        hasToday: false,
      });
      // Cancel / not calling apply() leaves legacy row unmarked and base untouched
      expect((await db.preferences()).baseCurrency).toBe("CNY");
      expect(
        (await db.netWorthSnapshots.get("2025-12-25"))?.baseCurrency,
      ).toBeUndefined();

      await plan.apply();
      expect((await db.preferences()).baseCurrency).toBe("USD");
      expect(await db.netWorthSnapshots.get("2025-12-25")).toMatchObject({
        baseCurrency: "CNY",
        totalNetWorthCents: 4700,
      });
      expect(await db.netWorthSnapshots.get("2025-12-27")).toMatchObject({
        baseCurrency: "USD",
        totalNetWorthCents: 3100,
      });

      const back = await planBase(db, "CNY", async () => {
        throw Error("should use prior lock");
      });
      expect(back.snapshots).toEqual({
        targetDays: 4,
        other: [{ currency: "USD", count: 1 }],
        hasToday: false,
      });
      await back.apply();
      expect((await db.preferences()).baseCurrency).toBe("CNY");
      expect(
        (await db.netWorthSnapshots.toArray()).map((r) => [
          r.date,
          r.baseCurrency,
          r.totalNetWorthCents,
        ]),
      ).toEqual([
        ["2025-11-01", "CNY", 12300],
        ["2025-12-15", "CNY", 2500],
        ["2025-12-25", "CNY", 4700],
        ["2025-12-27", "USD", 3100],
        ["2025-12-28", "CNY", 5000],
      ]);
    } finally {
      await db.delete();
    }
  });
});
