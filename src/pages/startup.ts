import { startupSummary } from "../domain/startupSummary";
import type { Snapshot } from "./Home";

export type StartupResult = ReturnType<typeof startupSummary>;

export function startupSnapshot(data: Snapshot) {
  return {
    items: data.items,
    flows: data.flows,
    charges: data.charges,
    postings: data.postings,
    burnPools: data.pools,
  };
}

// The observation date comes from Finance, never from a history filter.
export function readStartup(data: Snapshot, asOfDate: string, owner: string) {
  return startupSummary(
    {
      asOfDate,
      ownerScope: owner ? { ownerId: owner } : "all",
      baseCurrency: data.settings.baseCurrency,
    },
    startupSnapshot(data),
  );
}

export function startupState(summary: StartupResult) {
  const rows = Object.values(summary.buckets);
  const known = rows.some(
    (row) => row.sources.length || row.state === "known_zero",
  );
  const gaps = rows.filter((row) => row.state === "insufficient_history");
  return { known, gaps };
}

// Restrict reuse to this immutable library emission and Shanghai day.
export function startupReader(data: Snapshot, today: string) {
  const results = new Map<string, StartupResult>();
  return (owner: string) => {
    const cached = results.get(owner);
    if (cached) return cached;
    const summary = readStartup(data, today, owner);
    results.set(owner, summary);
    return summary;
  };
}
