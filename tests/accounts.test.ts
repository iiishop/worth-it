import { it, expect } from "vitest";
import {
  walletValue,
  computeDailyPassiveInterest,
  cashSource,
  quoteTransfer,
  referenceAmount,
} from "../src/domain/accounts";
const cards = [
  { id: "a", archived: false },
  { id: "b", archived: true },
];
const pots = [
  {
    id: "p",
    accountId: "a",
    interestMode: "daily_compound",
    defaultApyBps: 425,
  },
  {
    id: "q",
    accountId: "a",
    interestMode: "monthly_simple",
    defaultApyBps: 100,
  },
  { id: "z", accountId: "b", interestMode: "none", defaultApyBps: 100 },
] as const;
const rows = [
  { id: "1", potId: "p", currency: "GBP", balanceCents: 120000 },
  {
    id: "2",
    potId: "p",
    currency: "USD",
    balanceCents: 50000,
    apyBpsOverride: 300,
  },
  {
    id: "3",
    potId: "p",
    currency: "CNY",
    balanceCents: 200000,
    apyBpsOverride: 0,
  },
  { id: "4", potId: "q", currency: "CNY", balanceCents: 320000 },
  { id: "5", potId: "z", currency: "CNY", balanceCents: 1 },
] as const;
const fx = { GBP: "9.18", USD: "7.20" };
it("rounds once across pots, including liabilities and zero overrides", () => {
  const v = walletValue(cards, pots, rows, fx);
  expect(v.total).toBe(1981600);
  expect(v.accounts.get("a")?.total).toBe(v.total);
  expect(v.pots.get("p")?.total).toBe(1661600);
  expect(
    computeDailyPassiveInterest(cards, pots, rows, fx).pots.get("p")?.total,
  ).toBe(158);
  expect(
    computeDailyPassiveInterest([{ id: "b", archived: false }], pots, rows, {})
      .total,
  ).toBe(0);
  expect(cashSource(800, v)).toEqual({ source: "wallet", amount: 1981600 });
  expect(cashSource(800, walletValue([], pots, rows, fx))).toEqual({
    source: "ledger",
    amount: 800,
  });
  const incomplete = walletValue(cards, pots, rows, {});
  expect(incomplete).toMatchObject({
    total: null,
    known: 520000,
    missing: ["1", "2"],
  });
  expect(cashSource(1, incomplete).amount).toBeNull();
  const debt = [{ ...rows[0], balanceCents: -1 }];
  expect(computeDailyPassiveInterest(cards, pots, debt, {}).total).toBe(0);
  expect(walletValue(cards, pots, debt, { GBP: "0.5" }).total).toBe(-1);
  expect(
    walletValue(
      cards,
      pots,
      [{ ...rows[0], balanceCents: Number.MAX_SAFE_INTEGER }],
      { GBP: "1" },
    ).total,
  ).toBe(Number.MAX_SAFE_INTEGER);
  expect(
    walletValue(cards, pots, rows, { GBP: "100", USD: "100", CNY: "20" }, "JPY")
      .total,
  ).toBe(274000);
});
it("quotes actual amounts, yen, fees and missing rates", () => {
  const base = { amount: 100000, received: 911250, rate: "9.18", fee: 200 };
  expect(quoteTransfer("GBP", "CNY", base)).toMatchObject({
    debit: 100000,
    rateActual: 9.1125,
    difference: 6750,
    residual: 4914,
    feeBase: 1836,
  });
  expect(
    quoteTransfer("GBP", "CNY", { ...base, mode: "outside" }),
  ).toMatchObject({ debit: 100200, difference: 8586, residual: 6750 });
  expect(referenceAmount("GBP", "CNY", base)).toBe(916164);
  expect(referenceAmount("GBP", "JPY", { amount: 100, rate: "190.5" })).toBe(
    191,
  );
  expect(referenceAmount("JPY", "GBP", { amount: 100 })).toBeNull();
  expect(
    quoteTransfer("JPY", "GBP", { amount: 200, received: 100 }),
  ).toMatchObject({ rateActual: 0.005, difference: null, residual: null });
  expect(
    quoteTransfer("CNY", "CNY", { amount: 500000, received: 499500 }).fee,
  ).toBe(500);
  expect(
    quoteTransfer("CNY", "CNY", {
      amount: 500000,
      received: 500000,
      fee: 500,
      mode: "outside",
    }).debit,
  ).toBe(500500);
  for (const x of [
    { fee: 800 },
    { fee: 500, mode: "outside" as const },
    { received: 501000 },
    { fee: 500000 },
    { amount: 0 },
    { received: 0 },
  ]) {
    expect(() =>
      quoteTransfer("CNY", "CNY", { amount: 500000, received: 499500, ...x }),
    ).toThrow();
  }
});
