import { daysBetween, plusDays } from "./civil";
import {
  alignMinor,
  sumMinor,
  type StartupKind,
  type StartupQuery,
} from "./startupCost";
import { startupSummary, type StartupSnapshot } from "./startupSummary";

type Summary = ReturnType<typeof startupSummary>;
type Source = Summary["buckets"][StartupKind]["sources"][number];
type Gap = {
  date: string;
  kind?: StartupKind;
  ownerId?: string;
  reason: string;
  id?: string;
};
type Reason =
  | "purchase"
  | "sale"
  | "decay"
  | "refund"
  | "service_start"
  | "service_end"
  | "exit_30"
  | "exit_90"
  | "window_span"
  | "usage_start"
  | "usage_end"
  | "cycle_change"
  | "pool_update";
type Change = {
  kind: StartupKind;
  id: string;
  before?: Source;
  after?: Source;
  reasons: Reason[];
  rawMinor: number;
};
const kinds = ["durable", "fixed", "instant", "consumable"] as const;

function coverage(
  before: Summary,
  after: Summary,
  s: StartupSnapshot,
  gaps: Gap[],
) {
  for (const summary of [before, after]) {
    const date = summary.query.asOfDate;
    if (kinds.every((k) => summary.buckets[k].state === "no_records"))
      gaps.push({ date, reason: "no_records" });
    for (const kind of kinds) {
      for (const gap of summary.buckets[kind].gaps)
        gaps.push({ ...gap, kind, date });
    }
  }
  if (gaps.length) return gaps;
  const date = before.query.asOfDate;
  for (const kind of kinds) {
    const prior = before.buckets[kind],
      current = after.buckets[kind];
    if (prior.state === "no_records" && current.state !== "no_records") {
      gaps.push({ kind, date, reason: "coverage_changed" });
      continue;
    }
    // A new owner or a restarted recording segment changes what the totals cover.
    const owners = new Set(prior.sources.map((s) => s.ownerId));
    // Expired services and completed stock can establish known zero without active sources.
    if (kind === "fixed") {
      const rules = new Map(s.charges.map((c) => [c.id, c.ownerId]));
      for (const p of s.postings)
        if (p.kind === "charge" && p.date <= date) {
          const owner = rules.get(p.sourceId);
          if (owner) owners.add(owner);
        }
    }
    if (kind === "consumable") {
      const mirrors = new Set(s.mirrorItemIds);
      for (const item of s.items)
        if (
          item.itemKind === kind &&
          item.purchaseDate <= date &&
          !mirrors.has(item.id)
        )
          owners.add(item.ownerId);
    }
    // Require a full short window at baseline; the longer window may still be growing.
    if (kind === "instant")
      for (const source of before.buckets.instant.sources)
        if (source.days30 < 30) owners.delete(source.ownerId);
    const checked = new Set<string>();
    for (const source of current.sources) {
      const { ownerId } = source;
      if (checked.has(ownerId)) continue;
      checked.add(ownerId);
      if (
        !owners.has(ownerId) ||
        ("days90" in source && source.interval.from > date)
      ) {
        gaps.push({ kind, date, ownerId, reason: "coverage_changed" });
      }
    }
  }
  return gaps;
}
function refundIds(s: Source) {
  return "refundIds" in s ? s.refundIds : s.refunds.map((r) => r.id);
}
function explain(
  kind: StartupKind,
  prior: Source | undefined,
  current: Source | undefined,
  date: string,
  received: ReadonlySet<string>,
): Reason[] {
  if (!current)
    return [
      kind === "instant"
        ? "exit_90"
        : kind === "fixed"
          ? "service_end"
          : "usage_end",
    ];
  const reasons: Reason[] = [];
  if (!prior) {
    reasons.push(
      kind === "fixed"
        ? "service_start"
        : kind === "consumable"
          ? "usage_start"
          : current.reason === "sale"
            ? "sale"
            : "purchase",
    );
  } else if ("principalMinor" in current) {
    reasons.push("decay");
  } else if ("days90" in current && "days90" in prior) {
    if (daysBetween(current.purchaseDate, date) < 30) reasons.push("exit_30");
    if (current.days90 !== prior.days90 || current.days30 !== prior.days30)
      reasons.push("window_span");
  } else if ("sampleIds" in current && "sampleIds" in prior) {
    if (current.openingBasis === "pool") reasons.push("pool_update");
    else if (current.sampleIds.length !== prior.sampleIds.length)
      reasons.push("cycle_change");
  }
  // A newly completed sample can carry a refund predating the baseline.
  if (refundIds(current).some((id) => received.has(id))) reasons.push("refund");
  return reasons;
}

function changes(before: Summary, after: Summary, snapshot: StartupSnapshot) {
  const received = new Set(
    snapshot.flows
      .filter(
        (f) =>
          f.category === "refund" &&
          f.date > before.query.asOfDate &&
          f.date <= after.query.asOfDate,
      )
      .map((f) => f.id),
  );
  const rows: Change[] = [];
  for (const kind of kinds) {
    const pairs = new Map<string, { before?: Source; after?: Source }>();
    for (const side of ["before", "after"] as const) {
      const summary = side === "before" ? before : after;
      for (const source of summary.buckets[kind].sources) {
        const key = JSON.stringify([
          source.ownerId,
          source.id,
          "openingBasis" in source && source.openingBasis === "pool",
        ]);
        const pair = pairs.get(key) ?? {};
        pair[side] = source;
        pairs.set(key, pair);
      }
    }
    for (const pair of pairs.values()) {
      const rawMinor =
        (pair.after?.rawMinor ?? 0) - (pair.before?.rawMinor ?? 0);
      if (!rawMinor) continue;
      rows.push({
        ...pair,
        kind,
        id: (pair.before ?? pair.after!).id,
        rawMinor,
        reasons: explain(
          kind,
          pair.before,
          pair.after,
          before.query.asOfDate,
          received,
        ),
      });
    }
  }
  return rows;
}

// Round signed subtotals before allocating cents within each side. Subtracting
// two displayed totals can differ from rounding their unrounded difference.
function reconcile(rows: Change[], target: number) {
  const positive = rows.filter((r) => r.rawMinor > 0),
    negative = rows.filter((r) => r.rawMinor < 0);
  const groups = [positive, negative].map((list) => ({
    rawMinor: sumMinor(list),
  }));
  const [up, down] = alignMinor(groups, target);
  return {
    increaseMinor: up.displayMinor,
    decreaseMinor: down.displayMinor,
    rows: [
      ...alignMinor(negative, down.displayMinor),
      ...alignMinor(positive, up.displayMinor),
    ],
  };
}

// Pass the same complete, unfiltered ledger used for the card. Pool observations
// are date-specific projections and must be supplied for both observation dates.
export function startupComparison(query: StartupQuery, s: StartupSnapshot) {
  const date = plusDays(query.asOfDate, -30);
  const missing: Gap[] = [];
  const replay = (asOfDate: string) => {
    if (!s.pools?.length) return startupSummary({ ...query, asOfDate }, s);
    const pools = s.pools.filter((p) => p.asOfDate === asOfDate);
    const observed = new Set(pools.map((p) => p.id));
    for (const p of s.pools) {
      if (
        p.startDate > asOfDate ||
        observed.has(p.id) ||
        (query.ownerScope !== "all" && query.ownerScope.ownerId !== p.ownerId)
      )
        continue;
      observed.add(p.id);
      missing.push({
        date: asOfDate,
        kind: "consumable",
        ownerId: p.ownerId,
        id: p.id,
        reason: "missing_pool_observation",
      });
    }
    return startupSummary({ ...query, asOfDate }, { ...s, pools });
  };
  const before = replay(date),
    after = replay(query.asOfDate);
  const gaps = coverage(before, after, s, missing);
  if (gaps.length)
    return { state: "unavailable" as const, before, after, gaps };
  const displayMinor = after.displayMinor - before.displayMinor;
  return {
    state: "ready" as const,
    before,
    after,
    displayMinor,
    ...reconcile(changes(before, after, s), displayMinor),
  };
}
