import { isDurable, type ItemRecord } from "./model";
import { cost } from "./cost";

const ladder = [10000, 5000, 2000, 1000, 500, 300, 200, 100, 50, 10, 1];
// For currencies stored in whole units, omit sub-unit targets.
const whole = ladder
  .filter((value) => value >= 100)
  .map((value) => value / 100);

function stage(
  net: number,
  days: number,
  targets: number[],
  elapsedDays: number,
) {
  const total = BigInt(net),
    elapsed = BigInt(days);
  const index = targets.findIndex((target) => BigInt(target) * elapsed < total);
  const badgeCents =
    index === 0 ? null : targets[index < 0 ? targets.length - 1 : index - 1];
  const base = { net, daily: net / days, badgeCents };
  if (index < 0)
    return {
      ...base,
      status:
        net <= 0
          ? "already_profitable"
          : net < days
            ? "below_minimum"
            : "minimum",
      progress: 1,
    } as const;
  const nextTargetCents = targets[index];
  const target = BigInt(nextTargetCents);
  const requiredDays = Number((total + target - 1n) / target);
  // Only the visual fraction is approximate. Compare unrounded daily costs.
  const progress =
    badgeCents === null
      ? days / requiredDays
      : Number(BigInt(badgeCents) * elapsed - total) /
        Number(BigInt(badgeCents - nextTargetCents) * elapsed);
  return {
    ...base,
    status: "tracking",
    nextTargetCents,
    requiredDays,
    daysRemaining: requiredDays - elapsedDays,
    progress,
  } as const;
}

export function milestone(
  item: ItemRecord,
  today: string,
  fractionDigits: 0 | 2 = 2,
) {
  if (!isDurable(item) || ("isReceivedGift" in item && item.isReceivedGift))
    return null;
  const { net, days } = cost(item, today);
  if (!days || item.status === "retired" || (item.status === "active" && !net))
    return null;
  const targets = fractionDigits === 0 ? whole : ladder;
  // cost uses one as the divisor on both the purchase date and the next
  // day. The countdown measures calendar days from the actual purchase.
  const elapsedDays = today === item.purchaseDate ? 0 : days;
  const current = stage(net, days, targets, elapsedDays);
  if (item.status === "sold")
    return {
      kind: "sold",
      days,
      net,
      daily: current.daily,
      badgeCents: current.badgeCents,
      resalePrice: item.resalePrice,
      status: current.status,
    } as const;
  const quote = item.currentPrice;
  const depreciation =
    quote === undefined ? null : stage(net - quote, days, targets, elapsedDays);
  const base = { kind: "active", days, depreciation, ...current } as const;
  if (base.status !== "tracking") return base;
  const targetResaleCents = Number(
    BigInt(net) - BigInt(base.nextTargetCents) * BigInt(days),
  );
  const date = new Date(today);
  date.setUTCDate(date.getUTCDate() + base.daysRemaining);
  return {
    ...base,
    targetResaleCents,
    resaleGapCents: quote === undefined ? null : targetResaleCents - quote,
    estimatedDate:
      date.getUTCFullYear() <= 9999 ? date.toISOString().slice(0, 10) : null,
  };
}
