import { z } from "zod";
import { currency, decimal, convert, validLock, product } from "./currency";
import { add } from "./cost";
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

// Project from the latest observation, using unrounded pool units. A partial
// final day counts as the day of depletion. Never extrapolate a zero rate.
function forecast(anchor: string, available: number, rate: BurnWindow | null) {
  const unknown = { remainingDays: null, depletionDate: null };
  if (!rate || rate.needsReview || !rate.consumed) return unknown;
  const divisor = BigInt(rate.consumed);
  const days = (BigInt(available) * BigInt(rate.days) + divisor - 1n) / divisor;
  if (days > BigInt(Number.MAX_SAFE_INTEGER)) return unknown;
  const remainingDays = Number(days);
  const time = Date.parse(anchor) + remainingDays * msPerDay;
  return {
    remainingDays,
    depletionDate:
      time > Date.parse("9999-12-31")
        ? null
        : new Date(time).toISOString().slice(0, 10),
  };
}

export function analyzePool(input: BurnPool) {
  const pool = burnPoolSchema.parse(input);
  const rows = [...pool.topUps, ...pool.checkpoints].sort(
    (a, b) => a.date.localeCompare(b.date) || a.sequence - b.sequence,
  );
  let available = pool.opening?.balance ?? 0,
    availablePrimary = pool.opening?.primaryAmountCents ?? 0;
  let funded = available,
    fundedPrimary = availablePrimary;
  let overall: BurnWindow | null = null,
    recent: BurnWindow | null = null;
  let previousDate: string | undefined;
  let needsReview = false;

  for (const row of rows) {
    if ("amount" in row) {
      available = add(available, row.amount);
      availablePrimary = add(availablePrimary, row.primaryAmountCents);
      funded = add(funded, row.amount);
      fundedPrimary = add(fundedPrimary, row.primaryAmountCents);
      continue;
    }
    overall = windowCost(
      pool.startDate,
      row.date,
      funded - row.balance,
      fundedPrimary - row.primaryAmountCents,
    );
    if (previousDate)
      recent = windowCost(
        previousDate,
        row.date,
        available - row.balance,
        availablePrimary - row.primaryAmountCents,
      );
    needsReview ||= overall.needsReview || !!recent?.needsReview;
    previousDate = row.date;
    available = row.balance;
    availablePrimary = row.primaryAmountCents;
  }

  const last = rows.at(-1);
  if (!previousDate && last && "amount" in last && rows.length >= 2) {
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
  const mode = previousDate ? "checkpoint" : overall ? "closed" : "pending";
  return {
    mode,
    overall,
    recent,
    trend: trend(overall, recent),
    needsReview,
    available,
    availablePrimary,
    ...forecast(
      last?.date ?? pool.startDate,
      available,
      pool.status === "archived" || needsReview ? null : (recent ?? overall),
    ),
  } as const;
}
