import { currencies, type Currency } from "./currency";
import type { NetWorthSnapshotRecord as Point } from "./holdings";

export type CurrencyCount = {
  currency: Currency;
  count: number;
};

export type CurrencySnapshotGroup = {
  currency: Currency;
  rows: Point[];
  latestDate: string;
};

export type SnapshotPlan = {
  targetDays: number;
  other: CurrencyCount[];
  hasToday: boolean;
};

export function snapshotCurrency(row: Point, activeBase: Currency): Currency {
  return row.baseCurrency ?? activeBase;
}

function currencyOrder(c: Currency) {
  return currencies.indexOf(c);
}

export function partitionWorthHistory(
  rows: readonly Point[],
  activeBase: Currency,
) {
  const active: Point[] = [];
  const otherByCurrency = new Map<Currency, Point[]>();
  for (const row of rows) {
    const unit = snapshotCurrency(row, activeBase);
    if (unit === activeBase) {
      active.push(row);
    } else {
      const list = otherByCurrency.get(unit);
      if (list) list.push(row);
      else otherByCurrency.set(unit, [row]);
    }
  }
  const otherGroups: CurrencySnapshotGroup[] = [...otherByCurrency.entries()]
    .map(([unit, groupRows]) => ({
      currency: unit,
      rows: groupRows,
      latestDate: groupRows.at(-1)?.date ?? "",
    }))
    .sort(
      (a, b) =>
        b.latestDate.localeCompare(a.latestDate) ||
        currencyOrder(a.currency) - currencyOrder(b.currency),
    );
  const otherSummary: CurrencyCount[] = otherGroups.map((g) => ({
    currency: g.currency,
    count: g.rows.length,
  }));
  return { active, otherGroups, otherSummary };
}

export function formatCurrencyCounts(items: readonly CurrencyCount[]) {
  return items.map((g) => `${g.currency} ${g.count} 天`).join("、");
}

export function summarizeSnapshotPlan(
  rows: readonly Point[],
  fromBase: Currency,
  target: Currency,
  today: string,
): SnapshotPlan {
  let targetDays = 0;
  let hasToday = false;
  const otherMap = new Map<Currency, { count: number; latestDate: string }>();
  for (const row of rows) {
    if (row.date === today) {
      hasToday = true;
      continue;
    }
    if (row.date > today) continue;
    const unit = snapshotCurrency(row, fromBase);
    if (unit === target) {
      targetDays++;
    } else {
      const prev = otherMap.get(unit);
      if (prev) {
        prev.count++;
        if (row.date > prev.latestDate) prev.latestDate = row.date;
      } else {
        otherMap.set(unit, { count: 1, latestDate: row.date });
      }
    }
  }
  const other: CurrencyCount[] = [...otherMap.entries()]
    .sort(
      (a, b) =>
        b[1].latestDate.localeCompare(a[1].latestDate) ||
        currencyOrder(a[0]) - currencyOrder(b[0]),
    )
    .map(([unit, info]) => ({ currency: unit, count: info.count }));
  return { targetDays, other, hasToday };
}

export function describeSnapshotPlan(plan: SnapshotPlan, target: Currency) {
  const otherText = formatCurrencyCounts(plan.other);
  const todayNote = plan.hasToday ? `（今日按 ${target} 重算）` : "";
  if (plan.other.length && !plan.targetDays) {
    return `净资产旧快照：保留 ${otherText}原币不换算；切换后走势仅显示 ${target}，旧日期可在每日明细查看，切回原主币可恢复走势${todayNote}。`;
  }
  if (plan.other.length && plan.targetDays) {
    return `净资产旧快照：${target} 已有 ${plan.targetDays} 天，另有 ${otherText}保留原币；走势仅显示 ${target}，其他币种可在每日明细查看或切回对应主币${todayNote}。`;
  }
  if (plan.targetDays) {
    return `净资产旧快照：切回 ${target} 恢复 ${plan.targetDays} 天原币走势${todayNote}。`;
  }
  if (plan.hasToday) {
    return `净资产快照：今日快照将按 ${target} 重算。`;
  }
  return "";
}
