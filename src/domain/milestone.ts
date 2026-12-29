import { weightedUsage } from "./infrequentWeight";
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
  item: ItemRecord,
  today: string,
) {
  const index = targets.findIndex((target) => target * days < net);
  const badgeCents =
    index === 0 ? null : targets[index < 0 ? targets.length - 1 : index - 1];
  const base = { net, daily: days ? net / days : null, badgeCents };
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
  const requiredDays = Number((BigInt(net) + target - 1n) / target);
  const progress =
    badgeCents === null
      ? days / requiredDays
      : (badgeCents * days - net) / ((badgeCents - nextTargetCents) * days);
  const next = { ...base, nextTargetCents, requiredDays, progress };
  if (item.status === "active" && item.infrequentPeriods?.length) {
    const { milestone: prediction } = weightedUsage(
      {
        purchaseDate: item.purchaseDate,
        today,
        netCents: net,
        targetCents: nextTargetCents,
      },
      item.infrequentPeriods,
    );
    return { ...next, ...prediction! } as const;
  }
  return {
    ...next,
    status: "tracking",
    daysRemaining: requiredDays - (today === item.purchaseDate ? 0 : days),
  } as const;
}

export function milestone(
  item: ItemRecord,
  today: string,
  fractionDigits: 0 | 2 = 2,
) {
  if (!isDurable(item) || ("isReceivedGift" in item && item.isReceivedGift))
    return null;
  const {
    net,
    days: naturalDays,
    effectiveDays: days = naturalDays,
  } = cost(item, today);
  if (
    !naturalDays ||
    item.status === "retired" ||
    (item.status === "active" && !net)
  )
    return null;
  const targets = fractionDigits === 0 ? whole : ladder;
  const current = stage(net, days, targets, item, today);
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
    quote === undefined ? null : stage(net - quote, days, targets, item, today);
  const base = { kind: "active", days, depreciation, ...current } as const;
  if (base.status !== "tracking") return base;
  const targetResaleCents = Math.ceil(net - base.nextTargetCents * days);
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
