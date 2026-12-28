import { usageProjection } from "./infrequentWeight";
import { purchase, convert, resaleLock } from "./currency";
import { day, type ItemRecord } from "./model";

export function localDay(date: Date) {
  return [
    String(date.getFullYear()).padStart(4, "0"),
    ...[date.getMonth() + 1, date.getDate()].map((v) =>
      String(v).padStart(2, "0"),
    ),
  ].join("-");
}

// Use UTC only to number civil days, independent of local DST offsets.
function ordinal(value: string) {
  return Date.parse(day.parse(value)) / 86400000;
}
export function formatMoney(cents: number) {
  const digits = Math.abs(cents).toString().padStart(3, "0");
  return (cents < 0 ? "-" : "") + digits.slice(0, -2) + "." + digits.slice(-2);
}
export function naturalCost(item: ItemRecord, today: string) {
  if (item.itemKind === "instant")
    return { days: 0, net: purchase(item), daily: 0 };
  const end =
    item.status === "active"
      ? today
      : item.status === "sold"
        ? item.soldDate
        : item.status === "finished"
          ? item.finishedDate
          : item.retiredDate;
  const start = ordinal(item.purchaseDate);
  const days =
    start > ordinal(today)
      ? 0
      : Math.max(
          1,
          ordinal(end) - start + Number(item.itemKind === "consumable"),
        );
  const net =
    purchase(item) -
    (item.status === "sold" && item.resalePrice !== undefined
      ? convert(item.resalePrice, resaleLock(item)!)
      : 0);
  const divisor = BigInt(days);
  const daily = days
    ? roundRatio(BigInt(Math.abs(net)), divisor) * Math.sign(net)
    : 0;
  return { days, net, daily: daily || 0 };
}
// Keep days as the calendar duration for existing callers. Only the
// personal-use projection changes its denominator and can be pending.
export function cost(
  item: ItemRecord,
  today: string,
): {
  days: number;
  net: number;
  daily: number | null;
  effectiveDays?: number;
  currentWeight?: number;
} {
  const value = naturalCost(item, today);
  if (!item.infrequentPeriods?.length || !value.days) return value;
  const endedOn =
    item.status === "sold"
      ? item.soldDate
      : item.status === "retired"
        ? item.retiredDate
        : undefined;
  const { effectiveDays, currentWeight, dailyCents } = usageProjection(
    {
      purchaseDate: item.purchaseDate,
      today,
      endedOn,
      netCents: value.net,
    },
    item.infrequentPeriods,
  );
  const daily =
    dailyCents === null
      ? null
      : Math.sign(dailyCents) * Math.round(Math.abs(dailyCents)) || 0;
  return { ...value, effectiveDays, currentWeight, daily };
}
export function add(a: number, b: number) {
  if (!Number.isSafeInteger(a + b))
    throw new RangeError("金额合计超出安全范围");
  return a + b;
}
function accumulate(map: Map<string, number>, key: string, value: number) {
  map.set(key, add(map.get(key) ?? 0, value));
}

// Largest remainders distribute the last basis points deterministically.
function shares(group: Map<string, number>, total: number) {
  const divisor = BigInt(total || 1);
  const rows = Array.from(group, ([categoryId, amount]) => {
    const scaled = BigInt(amount) * 10000n;
    return {
      categoryId,
      amount,
      basisPoints: Number(scaled / divisor),
      remainder: scaled % divisor,
    };
  }).sort(
    (a, b) =>
      Number(b.remainder - a.remainder) ||
      a.categoryId.localeCompare(b.categoryId),
  );
  const left = total ? 10000 - rows.reduce((n, r) => n + r.basisPoints, 0) : 0;
  return rows.map(({ categoryId, amount, basisPoints }, i) => ({
    categoryId,
    amount,
    basisPoints: basisPoints + Number(i < left),
  }));
}
type Totals = { count: number; investment: number; net: number };
function record(
  map: Map<string, Totals>,
  key: string,
  price: number,
  net: number,
) {
  const totals = map.get(key) ?? { count: 0, investment: 0, net: 0 };
  totals.count++;
  totals.investment = add(totals.investment, price);
  totals.net = add(totals.net, net);
  map.set(key, totals);
}
function gcd(a: bigint, b: bigint) {
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}
// Group identical day counts before combining the fractions. Only the
// portfolio total is rounded, with the same tie rule as individual items.
export function addDaily(
  totals: Map<number, bigint>,
  days: number,
  amount: bigint,
) {
  // Store fractional-day contributions as binary fractions of a cent.
  // This keeps the number of distinct denominators bounded in large libraries.
  if (!Number.isInteger(days)) {
    let value = Number(amount) / days;
    if (!Number.isFinite(value)) throw RangeError("日均超出范围");
    days = 1;
    while (!Number.isInteger(value)) {
      value *= 2;
      days *= 2;
    }
    amount = BigInt(value);
  }
  totals.set(days, (totals.get(days) ?? 0n) + amount);
}
export function roundedDaily(totals: Map<number, bigint>, windowDays = 1) {
  let numerator = 0n,
    denominator = 1n;
  for (const [days, net] of totals) {
    const divisor = BigInt(days);
    const common = gcd(denominator, divisor);
    numerator = numerator * (divisor / common) + net * (denominator / common);
    denominator *= divisor / common;
  }
  denominator *= BigInt(windowDays);
  const magnitude = numerator < 0n ? -numerator : numerator;
  const rounded = (2n * magnitude + denominator) / (2n * denominator);
  return Number(numerator < 0n ? -rounded : rounded);
}
function newContribution(item: ItemRecord, today: string) {
  if (
    item.itemKind !== "durable" ||
    item.status !== "active" ||
    item.purchaseDate > today ||
    localDay(new Date(item.createdAt)) !== today
  )
    return;
  const value = cost(item, today);
  if (value.daily !== null) return value;
}

export function contributesToday(item: ItemRecord, today: string) {
  return !!newContribution(item, today);
}

export function additionsToday(items: readonly ItemRecord[], today: string) {
  const totals = new Map<number, bigint>();
  let count = 0;
  for (const item of items) {
    const value = newContribution(item, today);
    if (!value) continue;
    count++;
    addDaily(totals, value.effectiveDays ?? value.days, BigInt(value.net));
  }
  return { count, daily: roundedDaily(totals) };
}

export function summary(
  items: readonly ItemRecord[],
  today: string,
  filter: { ownerId?: string; tag?: string } = {},
) {
  const owners = new Map<string, Totals>(),
    tags = new Map<string, Totals>();
  let investment = 0,
    resale = 0,
    active = 0;
  const dailyByDays = new Map<number, bigint>();
  const groups = new Map<string, number>(),
    periods = new Map<string, number>();
  const entries = [];
  for (const item of items) {
    if (
      item.itemKind !== "durable" ||
      (filter.ownerId !== undefined && filter.ownerId !== item.ownerId) ||
      (filter.tag !== undefined && !item.tags.includes(filter.tag))
    )
      continue;
    const c = cost(item, today);
    if (!c.days) continue;
    const price = purchase(item);
    record(owners, item.ownerId, price, c.net);
    for (const tag of item.tags) record(tags, tag, price, c.net);
    investment = add(investment, price);
    resale = add(resale, price - c.net);
    if (item.status === "active") {
      active++;
      if (c.daily !== null)
        addDaily(dailyByDays, c.effectiveDays ?? c.days, BigInt(c.net));
    }
    accumulate(groups, item.categoryId, price);
    accumulate(periods, item.purchaseDate.slice(0, 7), price);
    entries.push({ id: item.id, price, ...c });
  }
  return {
    investment,
    resale,
    net: investment - resale,
    active,
    daily: roundedDaily(dailyByDays),
    ownerBreakdown: shares(
      new Map([...owners].map(([id, t]) => [id, t.investment])),
      investment,
    )
      .map(({ categoryId: ownerId, basisPoints }) => ({
        ownerId,
        basisPoints,
        ...owners.get(ownerId)!,
      }))
      .sort(
        (a, b) =>
          b.investment - a.investment || a.ownerId.localeCompare(b.ownerId),
      ),
    tagBreakdown: [...tags]
      .map(([tag, t]) => ({ tag, ...t }))
      .sort(
        (a, b) =>
          b.count - a.count ||
          b.investment - a.investment ||
          a.tag.localeCompare(b.tag),
      ),
    categories: shares(groups, investment),
    months: [...periods]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, amount]) => ({ month, amount })),
    cheapestDaily: entries
      .filter((c) => c.daily !== null)
      .sort(
        (a, b) =>
          (a.effectiveDays !== undefined || b.effectiveDays !== undefined
            ? a.net / (a.effectiveDays ?? a.days) -
              b.net / (b.effectiveDays ?? b.days)
            : Number(
                BigInt(a.net) * BigInt(b.days) - BigInt(b.net) * BigInt(a.days),
              )) || a.id.localeCompare(b.id),
      )
      .map((e) => e.id),
    expensive: entries
      .sort((a, b) => b.price - a.price || a.id.localeCompare(b.id))
      .map((e) => e.id),
  };
}

type Filter = { ownerId?: string; tag?: string };
function selected<T extends Pick<ItemRecord, "id" | "tags" | "ownerId">>(
  items: readonly T[],
  filter: Filter,
) {
  const seen = new Set<string>();
  return items.filter((row) => {
    if (
      seen.has(row.id) ||
      (filter.ownerId !== undefined && row.ownerId !== filter.ownerId) ||
      (filter.tag !== undefined && !row.tags.includes(filter.tag))
    )
      return false;
    seen.add(row.id);
    return true;
  });
}

export function instantLedger(
  items: readonly ItemRecord[],
  filter: Filter = {},
) {
  const groups = new Map<
    string,
    { date: string; subtotalCents: number; items: ItemRecord[] }
  >();
  const rows = selected(items, filter)
    .filter((i) => i.itemKind === "instant")
    .sort(
      (a, b) =>
        b.purchaseDate.localeCompare(a.purchaseDate) ||
        (b.occurredTime ?? "").localeCompare(a.occurredTime ?? "") ||
        b.createdAt - a.createdAt,
    );
  for (const row of rows) {
    const date = row.purchaseDate;
    const group = groups.get(date) ?? {
      date,
      subtotalCents: 0,
      items: [] as ItemRecord[],
    };
    group.items.push(row);
    group.subtotalCents = add(group.subtotalCents, purchase(row));
    groups.set(date, group);
  }
  return [...groups.values()];
}

// Cash outflows by purchase date. Resale income stays in the durable net view.
export function spendingSummary(
  items: readonly ItemRecord[],
  today: string,
  filter: Filter & { range?: "month" | "30d" | "year" | "all" } = {},
  payments: readonly (Pick<
    ItemRecord,
    "id" | "tags" | "ownerId" | "categoryId"
  > & { date: string; amount: number })[] = [],
) {
  const end = ordinal(today);
  const start =
    filter.range === "30d"
      ? end - 29
      : filter.range === "month"
        ? ordinal(today.slice(0, 7) + "-01")
        : filter.range === "year"
          ? ordinal(today.slice(0, 4) + "-01-01")
          : -Infinity;
  const categories = new Map<string, number>(),
    months = new Map<string, number>(),
    days = new Map<string, number>();
  let totalCents = 0;
  function within(date: string) {
    const n = ordinal(date);
    return n >= start && n <= end;
  }
  function include(date: string, categoryId: string, amount: number) {
    totalCents = add(totalCents, amount);
    accumulate(categories, categoryId, amount);
    accumulate(months, date.slice(0, 7), amount);
    accumulate(days, date, amount);
  }
  for (const item of selected(items, filter)) {
    if (!item.isReceivedGift && within(item.purchaseDate))
      include(item.purchaseDate, item.categoryId, purchase(item));
  }
  for (const payment of selected(payments, filter))
    if (within(payment.date))
      include(payment.date, payment.categoryId, payment.amount);
  return {
    totalCents,
    categories: shares(categories, totalCents),
    months: [...months].sort().map(([month, amount]) => ({ month, amount })),
    days: [...days].sort().map(([date, amount]) => ({ date, amount })),
  };
}

function roundRatio(amount: bigint, days: bigint) {
  return Number((2n * amount + days) / (2n * days));
}

// Use observed calendar days, including both endpoints. Only the overlapping
// fraction of each batch belongs to the window, even if bought before it.
export function computeDailyLivingCost(
  items: readonly ItemRecord[],
  windowDays: number,
  today: string,
  filter: Filter = {},
) {
  if (!Number.isSafeInteger(windowDays) || windowDays < 1)
    throw new RangeError("统计天数必须为正整数");
  const end = ordinal(today),
    start = end - windowDays + 1;
  const contributions: { row: ItemRecord; days: number; overlap: number }[] =
    [];
  const durable = new Map<number, bigint>(),
    consumed = new Map<number, bigint>();
  let first = end,
    instant = 0;
  for (const row of selected(items, filter)) {
    const bought = ordinal(row.purchaseDate);
    if (row.isReceivedGift || bought > end) continue;
    first = Math.min(first, bought);
    if (row.itemKind === "instant") {
      if (bought >= start) {
        instant = add(instant, purchase(row));
        contributions.push({ row, days: 1, overlap: 1 });
      }
    } else if (row.itemKind === "consumable") {
      const last =
        row.status === "finished"
          ? Math.min(end, ordinal(row.finishedDate))
          : end;
      const overlap = Math.max(0, last - Math.max(start, bought) + 1);
      if (!overlap) continue;
      contributions.push({ row, days: last - bought + 1, overlap });
      addDaily(
        consumed,
        last - bought + 1,
        BigInt(purchase(row)) * BigInt(overlap),
      );
    } else if (row.status === "active") {
      contributions.push({
        row,
        days: naturalCost(row, today).days,
        overlap: 1,
      });
      addDaily(durable, naturalCost(row, today).days, BigInt(purchase(row)));
    }
  }
  const days = end - Math.max(first, start) + 1;
  const instantDailyCents = roundRatio(BigInt(instant), BigInt(days)),
    durableDailyCents = roundedDaily(durable),
    consumableDailyCents = roundedDaily(consumed, days);
  const totalDailyLivingCents = add(
    add(durableDailyCents, consumableDailyCents),
    instantDailyCents,
  );
  const basisPoints = { durable: 0, consumable: 0, instant: 0 };
  for (const part of shares(
    new Map([
      ["durable", durableDailyCents],
      ["consumable", consumableDailyCents],
      ["instant", instantDailyCents],
    ]),
    totalDailyLivingCents,
  )) {
    basisPoints[part.categoryId as keyof typeof basisPoints] = part.basisPoints;
  }
  return {
    effectiveDays: days,
    contributions,
    instant,
    durableDailyCents,
    consumableDailyCents,
    instantDailyCents,
    totalDailyLivingCents,
    basisPoints,
  };
}

// The first tag is the core tag. Derive history so edits and restores cannot
// leave a stale running average. Open batches have no completed cycle yet.
export function averageConsumptionDays(
  items: readonly ItemRecord[],
  target: ItemRecord,
) {
  let total = 0,
    count = 0;
  for (const row of selected(items, {})) {
    if (
      row.status === "finished" &&
      (row.name.trim() === target.name.trim() ||
        (target.tags.length > 0 && target.tags[0] === row.tags[0]))
    ) {
      total += cost(row, row.finishedDate).days;
      count++;
    }
  }
  return count ? total / count : null;
}
