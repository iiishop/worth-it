import type { PoolEvent } from "../components/BurnPoolCard";
import type { BurnPool } from "../domain/burnPool";
import { convert, formatCurrency, type Currency } from "../domain/currency";
import { parseAmount } from "../services/shareText";

export type PoolDraft = {
  id: string;
  date: string;
  value: string;
  currency: Currency;
  manual?: string;
  potId?: string;
  name: string;
  ownerId: string;
  categoryId: string;
};
export type Action = "create" | "edit" | "top" | "check";
export function newPoolDraftKey(base: Currency) {
  return JSON.stringify(["create", base, null, null]);
}

export function draftKey({
  pool,
  action,
  row,
}: {
  pool: BurnPool;
  action: Action;
  row?: PoolEvent;
}) {
  if (action === "create") return newPoolDraftKey(pool.baseCurrency);
  return JSON.stringify([
    action,
    pool.baseCurrency,
    pool.id,
    row ??
      (action === "edit" ? [pool.name, pool.ownerId, pool.categoryId] : null),
  ]);
}

export function startPoolDraft(
  pool: BurnPool,
  today: string,
  row?: PoolEvent,
): PoolDraft {
  return {
    id: row?.id ?? crypto.randomUUID(),
    date: row?.date ?? today,
    value: row
      ? formatCurrency(
          "amount" in row ? row.amount : row.balance,
          pool.currency,
        )
      : "",
    currency: pool.currency,
    potId: row && "amount" in row ? row.potId : undefined,
    name: pool.name,
    ownerId: pool.ownerId,
    categoryId: pool.categoryId,
  };
}
export function withoutEvent(pool: BurnPool, id: string) {
  return {
    ...pool,
    topUps: pool.topUps.filter((r) => r.id !== id),
    checkpoints: pool.checkpoints.filter((r) => r.id !== id),
  };
}

export function poolInput(d: PoolDraft, baseCurrency: Currency, rate?: string) {
  const value = parseAmount(d.value, d.currency);
  if (value === undefined || !rate) return;
  try {
    return {
      balance: value,
      lockedRate: rate,
      primaryAmountCents: convert(value, {
        currency: d.currency,
        baseCurrency,
        fxRateToBase: rate,
      }),
    };
  } catch {
    return;
  }
}

export function proposedEvent(
  pool: BurnPool,
  action: "top" | "check",
  d: PoolDraft,
  input: NonNullable<ReturnType<typeof poolInput>>,
  original?: PoolEvent,
  accountId?: string,
): PoolEvent {
  // Preserve an edit's place unless its date changed. Both kinds share one sequence.
  const sequence =
    original?.date === d.date
      ? original.sequence
      : [...pool.topUps, ...pool.checkpoints].reduce(
          (n, r) => (r.date === d.date ? Math.max(n, r.sequence + 1) : n),
          0,
        );
  const event = { id: d.id, date: d.date, sequence };
  if (action === "check") return { ...original, ...event, ...input };
  return {
    ...original,
    ...event,
    currency: pool.currency,
    amount: input.balance,
    primaryAmountCents: input.primaryAmountCents,
    lockedRate: input.lockedRate,
    accountId,
    potId: d.potId,
  };
}

// Keys include the original record revision. Remove even older revisions.
export function clearPoolDrafts(drafts: Map<string, PoolDraft>, poolId: string) {
  for (const key of drafts.keys()) {
    if (JSON.parse(key)[2] === poolId) drafts.delete(key);
  }
}
