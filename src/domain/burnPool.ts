import { z } from "zod";
import { currency, decimal, convert, validLock, product } from "./currency";
import { add } from "./cost";
import { daysBetween } from "./civil";
import { day } from "./model";

const id = z.string().trim().min(1);
const money = z.int().nonnegative();
// All amounts use the respective currency's minor unit (whole yen for JPY).
const snapshot = {
  balance: money,
  primaryAmountCents: money,
  lockedRate: decimal.optional(),
  priorRates: z.partialRecord(currency, decimal).optional(),
};
// Persist a shared sequence across both event kinds within a civil day.
const event = { id, date: day, sequence: z.int().nonnegative() };
const topUp = z.strictObject({
  ...event,
  amount: z.int().positive(),
  currency,
  lockedRate: decimal,
  primaryAmountCents: money,
  accountId: id.optional(),
  potId: id.optional(),
  note: z.string().optional(),
});
const checkpoint = z.strictObject({ ...event, ...snapshot });

export const burnPoolSchema = z
  .strictObject({
    id,
    name: id,
    categoryId: id,
    ownerId: id,
    status: z.enum(["active", "archived"]),
    currency,
    baseCurrency: currency,
    startDate: day,
    opening: z.strictObject(snapshot).optional(),
    topUps: z.array(topUp),
    checkpoints: z.array(checkpoint),
  })
  .refine((pool) => {
    const ids = new Set<string>(),
      slots = new Set<string>();
    for (const row of [...pool.topUps, ...pool.checkpoints]) {
      const slot = row.date + "-" + row.sequence;
      if (row.date < pool.startDate || ids.has(row.id) || slots.has(slot))
        return false;
      ids.add(row.id);
      slots.add(slot);
    }
    return true;
  }, "重复流水、同日顺序冲突或早于期初")
  .refine(
    (pool) =>
      pool.topUps.every((row) => {
        const lock = {
          currency: row.currency,
          baseCurrency: pool.baseCurrency,
          fxRateToBase: row.lockedRate,
        };
        try {
          return (
            row.currency === pool.currency &&
            validLock(lock) &&
            convert(row.amount, lock) === row.primaryAmountCents
          );
        } catch (error) {
          // convert validates the rounded result, which can exceed safe integers.
          if (error instanceof z.ZodError) return false;
          throw error;
        }
      }),
    "充值币种或锁定金额不符",
  )
  .refine(
    (pool) =>
      [...pool.checkpoints, ...(pool.opening ? [pool.opening] : [])].every(
        (row) =>
          pool.currency === pool.baseCurrency
            ? row.balance === row.primaryAmountCents
            : row.balance > 0 || row.primaryAmountCents === 0,
      ),
    "余额与主币金额不符",
  );

export type BurnPool = z.infer<typeof burnPoolSchema>;

const msPerDay = 86400000;
function windowCost(
  start: string,
  end: string,
  amount: number,
  primary: number,
) {
  const days = Math.max(1, (Date.parse(end) - Date.parse(start)) / msPerDay);
  const consumed = Math.max(0, amount),
    primaryConsumed = Math.max(0, primary);
  return {
    days,
    consumed,
    primaryConsumed,
    daily: product([], BigInt(consumed), BigInt(days)),
    primaryDaily: product([], BigInt(primaryConsumed), BigInt(days)),
    needsReview: amount < 0 || primary < 0,
  };
}
type BurnWindow = ReturnType<typeof windowCost>;

function trend(overall: BurnWindow | null, recent: BurnWindow | null) {
  if (!overall || !recent || overall.needsReview || recent.needsReview)
    return null;
  const difference =
    BigInt(recent.consumed) * BigInt(overall.days) -
    BigInt(overall.consumed) * BigInt(recent.days);
  return difference > 0n ? "faster" : difference < 0n ? "slower" : "steady";
}

// Carry the numerator through every segment. Only the displayed balance
// rounds to a minor unit. A depleted segment cannot consume a later refill.
function forecast(
  today: string,
  anchor: string,
  balance: number,
  refills: BurnPool["topUps"],
  rate: BurnWindow | null,
) {
  const unknown = {
    estimatedBalance: null,
    lessThanDay: false,
    remainingDays: null,
    depletionDate: null,
  };
  if (!rate || !rate.consumed) return unknown;
  const scale = BigInt(rate.days),
    burn = BigInt(rate.consumed);
  let units = BigInt(balance) * scale;
  function advance(date: string) {
    units -= BigInt(daysBetween(anchor, date)) * burn;
    if (units < 0n) units = 0n;
    anchor = date;
  }
  for (const refill of refills) {
    advance(refill.date);
    units += BigInt(refill.amount) * scale;
  }
  advance(today);
  const days = units / burn;
  const estimatedBalance = product([], units, scale);
  if (days > BigInt(Number.MAX_SAFE_INTEGER))
    return { ...unknown, estimatedBalance };
  const remainingDays = Number(days);
  const time = Date.parse(today) + remainingDays * msPerDay;
  return {
    estimatedBalance,
    lessThanDay: units > 0n && days === 0n,
    remainingDays,
    depletionDate:
      time > Date.parse("9999-12-31")
        ? null
        : new Date(time).toISOString().slice(0, 10),
  };
}

// Omit the observation date only for a snapshot at the last recorded event.
export function analyzePool(input: BurnPool, observationDate?: string) {
  const pool = burnPoolSchema.parse(input);
  const cutoff = day.optional().parse(observationDate);
  const rows = [...pool.topUps, ...pool.checkpoints]
    .filter((row) => !cutoff || row.date <= cutoff)
    .sort((a, b) => a.date.localeCompare(b.date) || a.sequence - b.sequence);
  const opening = cutoff && cutoff < pool.startDate ? undefined : pool.opening;
  let available = opening?.balance ?? 0,
    availablePrimary = opening?.primaryAmountCents ?? 0;
  let funded = available,
    fundedPrimary = availablePrimary;
  let overall: BurnWindow | null = null,
    recent: BurnWindow | null = null;
  let checkpoint: BurnPool["checkpoints"][number] | undefined;
  let previousDay: { date: string; cost: BurnWindow } | undefined;
  const refills: BurnPool["topUps"] = [];
  let needsReview = false;

  for (const row of rows) {
    if ("amount" in row) {
      if (checkpoint) refills.push(row);
      available = add(available, row.amount);
      availablePrimary = add(availablePrimary, row.primaryAmountCents);
      funded = add(funded, row.amount);
      fundedPrimary = add(fundedPrimary, row.primaryAmountCents);
      continue;
    }
    // The final checkpoint on each date is the baseline for the next date.
    if (checkpoint && overall && checkpoint.date !== row.date)
      previousDay = { date: checkpoint.date, cost: overall };
    overall = windowCost(
      pool.startDate,
      row.date,
      funded - row.balance,
      fundedPrimary - row.primaryAmountCents,
    );
    if (previousDay)
      recent = windowCost(
        previousDay.date,
        row.date,
        overall.consumed - previousDay.cost.consumed,
        overall.primaryConsumed - previousDay.cost.primaryConsumed,
      );
    needsReview ||=
      overall.needsReview ||
      row.balance > available ||
      row.primaryAmountCents > availablePrimary;
    checkpoint = row;
    refills.length = 0;
    available = row.balance;
    availablePrimary = row.primaryAmountCents;
  }

  const last = rows.at(-1);
  if (!checkpoint && last && "amount" in last && rows[0].date < last.date) {
    // Only earlier top-ups form closed cycles. Opening credit has no known cycle.
    overall = windowCost(
      rows[0].date,
      last.date,
      funded - (pool.opening?.balance ?? 0) - last.amount,
      fundedPrimary -
        (pool.opening?.primaryAmountCents ?? 0) -
        last.primaryAmountCents,
    );
    available = last.amount;
    availablePrimary = last.primaryAmountCents;
  }
  const mode = checkpoint ? "checkpoint" : overall ? "closed" : "pending";
  const anchor = checkpoint?.date ?? last?.date ?? pool.startDate;
  return {
    mode,
    overall,
    recent,
    trend: trend(overall, recent),
    needsReview,
    available,
    availablePrimary,
    ...forecast(
      cutoff ?? last?.date ?? anchor,
      anchor,
      checkpoint?.balance ?? available,
      refills,
      pool.status === "archived" || needsReview ? null : (recent ?? overall),
    ),
  } as const;
}
