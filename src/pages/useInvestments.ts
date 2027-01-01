import { useEffect, useLayoutEffect, useState } from "react";
import { library as db } from "../data/library";
import { refreshClose } from "../services/eodQuotes";
import type { NetWorthSnapshotRecord } from "../domain/holdings";
import type { Snapshot } from "./Home";

// A missing mark is not a zero valuation. Leave a gap in history when
// there is neither a priced asset nor a cash entry to contribute.
export function unpriced(
  data: Snapshot,
  row: NetWorthSnapshotRecord,
  today: string,
) {
  const missing =
    (row.missingDurableCount ?? 0) +
    (row.missingCloseCount ?? 0) +
    (row.missingRateCount ?? 0);
  return (
    row.cashSource !== "wallet" &&
    missing > 0 &&
    missing ===
      data.items.filter(
        (r) =>
          r.itemKind === "durable" &&
          r.purchaseDate <= today &&
          r.status === "active",
      ).length +
        data.holdings.length &&
    !data.flows.some((f) => f.date <= today) &&
    !data.items.some((r) => r.purchaseDate <= today && !r.isReceivedGift)
  );
}
export function useInvestments(data: Snapshot | undefined, today: string) {
  const [result, set] = useState<{
    data: Snapshot;
    today: string;
    rows: NetWorthSnapshotRecord[] | null;
  }>();
  const enabled = data?.settings.investmentsEnabled;
  useLayoutEffect(() => {
    if (!enabled) return;
    let live = true;
    const controller = new AbortController();
    async function resume() {
      if (document.hidden) return;
      const holdings = await db.holdings.toArray();
      for (const h of holdings) {
        if (
          !live ||
          document.hidden ||
          !(await db.preferences()).investmentsEnabled
        )
          return;
        await refreshClose(db, h.id, { signal: controller.signal });
      }
    }
    const run = () => void resume().catch(() => {});
    run();
    document.addEventListener("visibilitychange", run);
    return () => {
      live = false;
      controller.abort();
      document.removeEventListener("visibilitychange", run);
    };
  }, [enabled, today]);
  useEffect(() => {
    if (!data || !enabled) {
      set(undefined);
      return;
    }
    let live = true;
    const save = async () => {
      const rows = await db.transaction(
        "rw",
        [
          db.settings,
          db.items,
          db.cashFlows,
          db.fxCache,
          db.holdings,
          ...db.balanceTables,
          db.netWorthSnapshots,
        ],
        async () => {
          const settings = await db.preferences();
          if (
            !live ||
            !settings.investmentsEnabled ||
            settings.baseCurrency !== data.settings.baseCurrency
          )
            return [];
          const prior = await db.netWorthSnapshots
            .where("date")
            .below(today)
            .toArray();
          const hasSameBaseHistory = prior.some(
            (r) =>
              (r.baseCurrency ?? settings.baseCurrency) ===
              settings.baseCurrency,
          );
          if (
            !data.items.length &&
            !data.flows.length &&
            !data.holdings.length &&
            !hasSameBaseHistory &&
            !(await db.accounts.filter((a) => !a.archived).count())
          ) {
            await db.netWorthSnapshots.delete(today);
            return prior;
          }
          const row = await db.captureNetWorth(today);
          if (unpriced(data, row, today))
            await db.netWorthSnapshots.delete(today);
          return [...prior, row];
        },
      );
      if (live) set({ data, today, rows });
    };
    void save().catch(() => {
      if (live) set({ data, today, rows: null });
    });
    return () => {
      live = false;
    };
  }, [data, today, enabled]);
  return result &&
    result.data.settings.baseCurrency === data?.settings.baseCurrency &&
    result.today === today
    ? result.rows
    : undefined;
}
