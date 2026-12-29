import { daysBetween, plusDays } from "./civil";
import {
  alignMinor,
  sumMinor,
  roundMinor,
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
  source?: Source;
};
export type ChangeReason =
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
  reasons: ChangeReason[];
  rawMinor: number;
};
const kinds = ["durable", "consumable", "fixed", "instant"] as const;

// Sources and warnings can coexist. Keep the summary's evidence intact for
// navigation, but never use a bucket-wide availability flag to drop its peers.
function evidence(before: Summary, after: Summary, missing: Gap[]) {
  const gaps = [...missing],
    estimates: Gap[] = [];
  for (const summary of [before, after]) {
    const date = summary.query.asOfDate;
    if (kinds.every((k) => summary.buckets[k].state === "no_records"))
      gaps.push({ date, reason: "no_records" });
    for (const kind of kinds) {
      for (const gap of summary.buckets[kind].gaps) {
        const warning = gap.reason === "no_cycle";
        (warning ? estimates : gaps).push({ ...gap, kind, date });
      }
    }
  }
  return { gaps, estimates };
}

function isPool(source: Source) {
  return "openingBasis" in source && source.openingBasis === "pool";
}

function history(before: Summary, s: StartupSnapshot) {
  const date = before.query.asOfDate;
  const owners = new Set<string>();
  for (const kind of kinds)
    for (const row of before.buckets[kind].sources) owners.add(row.ownerId);
  // Completed stock and expired service periods can prove zero without
  // contributing an active row.
  const mirrors = new Set(s.mirrorItemIds);
  for (const item of s.items)
    if (
      item.itemKind === "consumable" &&
      item.purchaseDate <= date &&
      item.baseCurrency === before.query.baseCurrency &&
      !mirrors.has(item.id)
    )
      owners.add(item.ownerId);
  const rules = new Map(s.charges.map((c) => [c.id, c.ownerId]));
  const conflicts = new Set(before.buckets.fixed.gaps.map((g) => g.id));
  for (const p of s.postings)
    if (p.kind === "charge" && p.date <= date && !conflicts.has(p.periodKey)) {
      const owner = rules.get(p.sourceId);
      if (owner) owners.add(owner);
    }
  return owners;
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
): ChangeReason[] {
  if (!current)
    return [
      kind === "instant"
        ? "exit_90"
        : kind === "fixed"
          ? "service_end"
          : "usage_end",
    ];
  const reasons: ChangeReason[] = [];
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
    else if (
      current.sampleIds.length !== prior.sampleIds.length ||
      current.sampleIds.some((id, i) => id !== prior.sampleIds[i])
    )
      reasons.push("cycle_change");
  }
  // A newly completed sample can carry a refund predating the baseline.
  if (refundIds(current).some((id) => received.has(id))) reasons.push("refund");
  return reasons;
}

// Excluded rows must not capture a rounding cent from a comparable row.
// Reallocate on copies, leaving the two full card summaries untouched.
function alignSubset(summary: Summary, selected: Set<Source>) {
  const groups = kinds.map((kind) => {
    const sources: Source[] = summary.buckets[kind].sources.filter((s) =>
      selected.has(s),
    );
    return { sources, rawMinor: sumMinor(sources) };
  });
  const total = roundMinor(sumMinor(groups));
  const aligned = new Map<Source, Source>();
  for (const group of alignMinor(groups, total)) {
    alignMinor(group.sources, group.displayMinor).forEach((s, i) =>
      aligned.set(group.sources[i], s),
    );
  }
  return { total, aligned };
}

function changes(
  before: Summary,
  after: Summary,
  snapshot: StartupSnapshot,
  gaps: Gap[],
) {
  const date = before.query.asOfDate;
  const owners = history(before, snapshot);
  const windows = new Set(before.buckets.instant.sources.map((r) => r.ownerId));
  const selected = new Set<Source>();
  const items = new Map(snapshot.items.map((i) => [i.id, i]));
  const poolGaps = new Map(
    gaps
      .filter(
        (g) =>
          g.kind === "consumable" &&
          ["pending_pool", "review_pool", "missing_pool_observation"].includes(
            g.reason,
          ),
      )
      .map((g) => [JSON.stringify([g.date, g.id]), g]),
  );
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
  const ended = new Set(
    snapshot.adjustments
      ?.filter(
        (a) =>
          a.serviceEnd &&
          a.serviceEnd <= after.query.asOfDate &&
          received.has(a.flowId),
      )
      .map((a) => a.periodKey),
  );
  // A one-sided contribution requires a dated start or exit. In particular
  // an absent pool projection or a truncated window does not prove an exit.
  function eligible(left: Source | undefined, right: Source | undefined) {
    if (left && right) return true;
    if (right) {
      if (!owners.has(right.ownerId)) return false;
      if ("purchaseDate" in right)
        return windows.has(right.ownerId) && right.purchaseDate > date;
      return right.interval.from > date;
    }
    if (!left || isPool(left)) return false;
    if ("purchaseDate" in left)
      return daysBetween(left.purchaseDate, after.query.asOfDate) >= 90;
    if ("periodKey" in left)
      return (
        left.interval.to < after.query.asOfDate || ended.has(left.periodKey)
      );
    const item = items.get(left.id);
    return (
      item?.status === "finished" && item.finishedDate <= after.query.asOfDate
    );
  }
  const rows: Change[] = [];
  for (const kind of kinds) {
    const pairs = new Map<string, { before?: Source; after?: Source }>();
    for (const side of ["before", "after"] as const) {
      const summary = side === "before" ? before : after;
      for (const source of summary.buckets[kind].sources) {
        const key = JSON.stringify([source.ownerId, source.id, isPool(source)]);
        const pair = pairs.get(key) ?? {};
        pair[side] = source;
        pairs.set(key, pair);
      }
    }
    for (const pair of pairs.values()) {
      const source = pair.before ?? pair.after!;
      const missingDate = pair.before ? after.query.asOfDate : date;
      const id = isPool(source)
        ? source.id.slice("pool:".length)
        : "itemId" in source
          ? source.itemId
          : source.id;
      // A cycle start cannot override an explicitly unmeasured pool.
      if (isPool(source) && (!pair.before || !pair.after)) {
        const existing = poolGaps.get(JSON.stringify([missingDate, id]));
        if (existing) {
          existing.source = source;
          continue;
        }
      }
      if (!eligible(pair.before, pair.after)) {
        gaps.push({
          kind,
          id,
          source,
          date: missingDate,
          ownerId: source.ownerId,
          reason: "coverage_changed",
        });
        continue;
      }
      if (pair.before) selected.add(pair.before);
      if (pair.after) selected.add(pair.after);
      const rawMinor =
        (pair.after?.rawMinor ?? 0) - (pair.before?.rawMinor ?? 0);
      if (!rawMinor) continue;
      rows.push({
        ...pair,
        kind,
        id: source.id,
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
  // Include unchanged and known-zero rows in both rounding bases.
  const knownZero = kinds.some(
    (k) =>
      before.buckets[k].state === "known_zero" &&
      after.buckets[k].state === "known_zero" &&
      !before.buckets[k].sources.length &&
      !after.buckets[k].sources.length,
  );
  if (!selected.size && !knownZero) return;
  const comparable = {
    beforeMinor: before.displayMinor,
    afterMinor: after.displayMinor,
  };
  if (gaps.length) {
    const left = alignSubset(before, selected),
      right = alignSubset(after, selected);
    comparable.beforeMinor = left.total;
    comparable.afterMinor = right.total;
    for (const row of rows) {
      if (row.before) row.before = left.aligned.get(row.before)!;
      if (row.after) row.after = right.aligned.get(row.after)!;
    }
  }
  return { rows, comparable };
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

// Pass the same immutable, unfiltered ledger as the card. The live ledger
// supplies today's existing summary. Raw pools replay at both dates.
export function startupComparison(
  today: StartupQuery | Summary,
  s: StartupSnapshot,
) {
  const query = "query" in today ? today.query : today;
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
    after = "query" in today ? today : replay(query.asOfDate);
  const { gaps, estimates } = evidence(before, after, missing);
  const result = changes(before, after, s, gaps);
  if (!result)
    return { state: "unavailable" as const, before, after, gaps, estimates };
  const { rows, comparable } = result;
  const displayMinor = comparable.afterMinor - comparable.beforeMinor;
  return {
    state: "ready" as const,
    scope: gaps.length ? ("partial" as const) : ("full" as const),
    before,
    after,
    comparable,
    gaps,
    estimates,
    displayMinor,
    ...reconcile(rows, displayMinor),
  };
}
