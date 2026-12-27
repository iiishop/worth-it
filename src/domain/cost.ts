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
export function cost(item: ItemRecord, today: string) {
  const end =
    item.status === "active"
      ? today
      : item.status === "sold"
        ? item.soldDate
        : item.retiredDate;
  const start = ordinal(item.purchaseDate);
  const days = start > ordinal(today) ? 0 : Math.max(1, ordinal(end) - start);
  const net =
    item.purchasePrice - (item.status === "sold" ? (item.resalePrice ?? 0) : 0);
  const divisor = BigInt(days);
  const daily = days
    ? Number((2n * BigInt(Math.abs(net)) + divisor) / (2n * divisor)) *
      Math.sign(net)
    : 0;
  return { days, net, daily: daily || 0 };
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
function roundedDaily(totals: Map<number, bigint>) {
  let numerator = 0n,
    denominator = 1n;
  for (const [days, net] of totals) {
    const divisor = BigInt(days);
    const common = gcd(denominator, divisor);
    numerator = numerator * (divisor / common) + net * (denominator / common);
    denominator *= divisor / common;
  }
  const magnitude = numerator < 0n ? -numerator : numerator;
  const rounded = (2n * magnitude + denominator) / (2n * denominator);
  return Number(numerator < 0n ? -rounded : rounded);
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
      (filter.ownerId !== undefined && filter.ownerId !== item.ownerId) ||
      (filter.tag !== undefined && !item.tags.includes(filter.tag))
    )
      continue;
    const c = cost(item, today);
    if (!c.days) continue;
    record(owners, item.ownerId, item.purchasePrice, c.net);
    for (const tag of item.tags) record(tags, tag, item.purchasePrice, c.net);
    investment = add(investment, item.purchasePrice);
    resale = add(resale, item.purchasePrice - c.net);
    active += Number(item.status === "active");
    dailyByDays.set(c.days, (dailyByDays.get(c.days) ?? 0n) + BigInt(c.net));
    accumulate(groups, item.categoryId, item.purchasePrice);
    accumulate(periods, item.purchaseDate.slice(0, 7), item.purchasePrice);
    entries.push({ id: item.id, price: item.purchasePrice, ...c });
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
      .sort(
        (a, b) =>
          Number(
            BigInt(a.net) * BigInt(b.days) - BigInt(b.net) * BigInt(a.days),
          ) || a.id.localeCompare(b.id),
      )
      .map((e) => e.id),
    expensive: entries
      .sort((a, b) => b.price - a.price || a.id.localeCompare(b.id))
      .map((e) => e.id),
  };
}
