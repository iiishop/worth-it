import type { Currency } from "./currency";

export type StartupQuery = Readonly<{
  asOfDate: string;
  ownerScope: "all" | { readonly ownerId: string };
  baseCurrency: Currency;
}>;
export type StartupKind = "durable" | "consumable" | "fixed" | "instant";
export type Availability =
  "no_records" | "known_zero" | "insufficient_history" | "ready";
export type Interval = { from: string; to: string };
export type CostGap = { id: string; reason: string };
// Validated records with no active contribution on the observation date.
// Keep their identities separate from both gaps and monetary rows.
export type InactiveSource = {
  kind: "item" | "pool" | "period";
  ownerId: string;
  id: string;
};
export type CostSource = {
  id: string;
  ownerId: string;
  reason: string;
  interval: Interval;
  /** Signed daily amount in base minor units. Never sum display values for estimation. */
  rawMinor: number;
};
export type StartupBucket<
  K extends StartupKind = StartupKind,
  S extends CostSource = CostSource,
> = {
  kind: K;
  query: StartupQuery;
  /** With gaps, sources still contribute. An empty partial sum is not known zero. */
  state: Availability;
  interval: Interval | null;
  gaps: CostGap[];
  rawMinor: number;
  displayMinor: number;
  sources: (S & { displayMinor: number })[];
};
export type StartupBuckets = { [K in StartupKind]: StartupBucket<K> };

// Neumaier compensation preserves small credits between large opposite amounts.
export function sumMinor(rows: readonly { rawMinor: number }[]) {
  let sum = 0,
    correction = 0;
  for (const { rawMinor: x } of rows) {
    const next = sum + x;
    correction +=
      Math.abs(sum) >= Math.abs(x) ? sum - next + x : x - next + sum;
    sum = next;
  }
  return sum + correction;
}

export function roundMinor(value: number) {
  const rounded = Math.round(Math.abs(value));
  if (!Number.isSafeInteger(rounded)) throw RangeError("估算金额超出安全范围");
  return value < 0 && rounded ? -rounded : rounded;
}

// Use a stable input order. Allocate the rounded total to buckets first,
// then call again with each allocated target to reconcile its detail.
export function alignMinor<T extends { rawMinor: number }>(
  rows: readonly T[],
  target = roundMinor(sumMinor(rows)),
) {
  const parts = rows.map(({ rawMinor }, index) => ({
    index,
    floor: Math.floor(rawMinor),
    fraction: rawMinor - Math.floor(rawMinor),
  }));
  const left = target - parts.reduce((n, p) => n + p.floor, 0);
  if (
    !Number.isSafeInteger(left) ||
    left < 0 ||
    left > parts.filter((p) => p.fraction > 0).length
  )
    throw RangeError("无效分配金额");
  const values = parts.map((p) => p.floor);
  parts.sort((a, b) => b.fraction - a.fraction);
  for (let i = 0; i < left; i++) values[parts[i].index]++;
  return rows.map((row, i) => ({ ...row, displayMinor: values[i] }));
}
