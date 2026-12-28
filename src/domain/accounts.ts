import { z } from "zod";
import {
  decimal,
  type Currency,
  type AccountRecord,
  type PotRecord,
  type PotBalanceRecord,
} from "./accountModel";
type Card = Pick<AccountRecord, "id" | "archived">;
type Pot = Omit<PotRecord, "name" | "isPrimary" | "order">;
type Slot = Omit<PotBalanceRecord, "updatedAt">;
type Rates = Partial<Record<Currency, string>>;
const integer = z.int();
const scale = (c: Currency) => (c === "JPY" ? 1n : 100n);
// Fixed common denominator for all supported decimal FX quotes and currencies.
const precision = 10n ** 18n;
function factor(rate: string) {
  const [whole, fraction = ""] = decimal.parse(rate).split(".");
  return BigInt(whole + fraction.padEnd(18, "0"));
}
function round(n: bigint, d: bigint) {
  const sign = n < 0n ? -1n : 1n;
  return integer.parse(Number(sign * ((sign * n + d / 2n) / d)));
}
class Total {
  private sum = 0n;
  missing: string[] = [];
  constructor(private divisor: bigint) {}
  add(id: string, value: bigint | null) {
    if (value === null) this.missing.push(id);
    else this.sum += value;
  }
  result() {
    const known = round(this.sum, this.divisor);
    return {
      known,
      missing: this.missing,
      total: this.missing.length ? null : known,
    };
  }
}
function aggregate(
  accounts: readonly Card[],
  pots: readonly Pot[],
  balances: readonly Slot[],
  rates: Rates,
  base: Currency,
  interest: boolean,
) {
  const days = interest ? 3650000n : 1n;
  const divisor = days * precision * 100n;
  const wallet = new Total(divisor);
  const cards = new Map(
    accounts.filter((a) => !a.archived).map((a) => [a.id, new Total(divisor)]),
  );
  const buckets = new Map(
    pots
      .filter((p) => cards.has(p.accountId))
      .map((p) => [p.id, { pot: p, total: new Total(divisor) }]),
  );
  const slots = new Map<
    string,
    { native: number; converted: number | null; positive: boolean }
  >();
  for (const row of balances) {
    const group = buckets.get(row.potId);
    if (!group) continue;
    const { pot, total } = group;
    const principal = BigInt(integer.parse(row.balanceCents));
    const amount = interest
      ? principal > 0n && pot.interestMode !== "none"
        ? principal * BigInt(row.apyBpsOverride ?? pot.defaultApyBps)
        : 0n
      : principal;
    const rate = row.currency === base ? "1" : rates[row.currency];
    const value =
      amount === 0n
        ? 0n
        : rate
          ? amount * factor(rate) * scale(base) * (100n / scale(row.currency))
          : null;
    slots.set(row.id, {
      native: round(amount, days),
      converted: value === null ? null : round(value, divisor),
      positive: amount > 0n,
    });
    wallet.add(row.id, value);
    total.add(row.id, value);
    cards.get(pot.accountId)!.add(row.id, value);
  }
  return {
    ...wallet.result(),
    slots,
    accounts: new Map(Array.from(cards, ([id, t]) => [id, t.result()])),
    pots: new Map(Array.from(buckets, ([id, g]) => [id, g.total.result()])),
  };
}
export function walletValue(
  accounts: readonly Card[],
  pots: readonly Pot[],
  balances: readonly Slot[],
  fxRates: Rates,
  base: Currency = "CNY",
) {
  return aggregate(accounts, pots, balances, fxRates, base, false);
}
export function computeDailyPassiveInterest(
  accounts: readonly Card[],
  pots: readonly Pot[],
  balances: readonly Slot[],
  fxRates: Rates,
  base: Currency = "CNY",
) {
  return aggregate(accounts, pots, balances, fxRates, base, true);
}
export function cashSource(
  ledger: number,
  wallet: ReturnType<typeof walletValue>,
) {
  return wallet.accounts.size
    ? { source: "wallet", amount: wallet.total }
    : { source: "ledger", amount: ledger };
}
type Terms = {
  amount: number;
  fee?: number;
  mode?: "inside" | "outside";
  rate?: string;
};
function terms(from: Currency, to: Currency, input: Terms) {
  const amount = integer.positive().parse(input.amount);
  const fee = integer.nonnegative().parse(input.fee ?? 0);
  const outside = input.mode === "outside";
  const debit = integer.parse(outside ? amount + fee : amount);
  const net = debit - fee;
  if (net <= 0) throw Error("内扣费用须小于转出额");
  const rate = from === to ? "1" : input.rate;
  const multiplier = rate ? factor(rate) * scale(to) : null;
  const convert = (n: number) =>
    multiplier === null
      ? null
      : round(BigInt(n) * multiplier, precision * scale(from));
  return { debit, net, fee, convert };
}
export function referenceAmount(from: Currency, to: Currency, input: Terms) {
  const { net, convert } = terms(from, to, input);
  return convert(net);
}
export function quoteTransfer(
  from: Currency,
  to: Currency,
  input: Terms & { received: number },
) {
  const received = integer.positive().parse(input.received);
  const { debit, fee, convert } = terms(from, to, input);
  const cost = from === to && input.fee === undefined ? debit - received : fee;
  if (from === to && (cost < 0 || debit - received !== cost))
    throw Error("请核对到账额与手续费");
  const reference = convert(debit);
  const difference = reference === null ? null : reference - received;
  const feeBase = convert(cost);
  // Indicative display only. Persist both integer legs, never reconstruct either from a rounded rate.
  const rateActual =
    Number(BigInt(received) * scale(from)) /
    Number(BigInt(input.amount) * scale(to));
  return {
    debit,
    received,
    fee: cost,
    rateActual,
    difference,
    feeBase,
    residual: difference === null ? null : difference - feeBase!,
  };
}
