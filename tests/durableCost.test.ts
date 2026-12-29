import { alignMinor, roundMinor, sumMinor } from "../src/domain/startupCost";
import { expect, it } from "vitest";
import { itemSchema, type ItemRecord } from "../src/domain/model";
import {
  cashFlowSchema,
  sale,
  type CashFlowRecord,
} from "../src/domain/cashflow";
import { plusDays } from "../src/domain/civil";
import { cost } from "../src/domain/cost";
import { durableCost } from "../src/domain/durableCost";

const date = (n: number) => plusDays("2020-02-29", n);
const lock = {
  currency: "CNY",
  baseCurrency: "CNY",
  fxRateToBase: "1",
  ownerId: "self",
  tags: [],
};
const buy = (patch = {}) =>
  itemSchema.parse({
    ...lock,
    id: "pc",
    name: "PC",
    categoryId: "tech",
    channel: "shop",
    purchasePrice: 1000000,
    purchaseDate: date(0),
    createdAt: 0,
    updatedAt: 0,
    status: "active",
    ...patch,
  });
const refund = (patch = {}) =>
  cashFlowSchema.parse({
    ...lock,
    id: "r",
    direction: "income",
    category: "refund",
    amountCents: 400000,
    date: date(365),
    linkedItemId: "pc",
    ...patch,
  });
const sold = { status: "sold", soldDate: date(1460) };
const old = buy({ ...sold, purchasePrice: 800000, resalePrice: 200000 });
const query = {
  ownerScope: "all",
  baseCurrency: "CNY",
  asOfDate: date(0),
} as const;
function at(n: number, items: ItemRecord[], flows: CashFlowRecord[] = []) {
  return durableCost({ ...query, asOfDate: date(n) }, items, flows);
}
const k = 1 - 2 ** (-1 / 365);
it("keeps purchase, item value and startup estimate separate across leap days", () => {
  const pc = buy();
  expect(cost(pc, date(0)).daily).toBe(1000000);
  expect(at(0, [pc])).toMatchObject({
    displayMinor: 1897,
    state: "ready",
    interval: { from: date(0), to: date(0) },
  });
  for (const t of [0, 1, 364, 365, 366]) {
    expect(at(t, [pc]).rawMinor).toBeCloseTo(1000000 * k * 2 ** (-t / 365), 9);
  }
  expect(pc.purchasePrice).toBe(1000000);
  expect(at(365, [buy({ status: "retired", retiredDate: date(2) })])).toEqual(
    at(365, [pc]),
  );
});
it("counts sale once, allows credit, stacks replacement and replays undo", () => {
  const row = sale(old)!;
  const next = buy({ id: "new", purchaseDate: date(1460) });
  const result = at(1460, [old], [row]);
  expect(result.rawMinor).toBeCloseTo(-150000 * k, 9);
  expect(result.sources).toHaveLength(2);
  expect(result).toEqual(at(1460, [old, old]));
  expect(at(1460, [old, next], [row]).rawMinor).toBeCloseTo(850000 * k, 9);
  expect(at(1459, [old, next], [row])).toEqual(
    at(1459, [buy({ purchasePrice: 800000 })]),
  );
  expect(at(1460, [buy({ purchasePrice: 800000 })]).rawMinor).toBeCloseTo(
    50000 * k,
  );
  for (const source of result.sources) {
    expect(source.accruedMinor! + source.remainingMinor!).toBeCloseTo(
      source.principalMinor!,
      8,
    );
    expect(source.remainingMinor).toBeCloseTo(
      source.principalMinor! *
        2 ** (-(source.reason === "sale" ? 1 : 1461) / 365),
      8,
    );
  }
});
it("applies linked refunds to the original curve only from receipt; undo restores it", () => {
  const pc = buy(),
    part = refund(),
    rest = refund({ id: "r2", date: date(366), amountCents: 600000 });
  expect(at(364, [pc], [part])).toEqual(at(364, [pc]));
  expect(at(365, [pc], [part, part, rest]).rawMinor).toBeCloseTo(300000 * k, 9);
  expect(at(366, [pc], [rest, part])).toMatchObject({
    state: "known_zero",
    displayMinor: 0,
  });
  expect(at(366, [pc], [part]).rawMinor).toBeCloseTo(
    600000 * k * 2 ** (-366 / 365),
    9,
  );
  expect(at(365, [pc]).rawMinor).toBeCloseTo(500000 * k, 9);
});
it.each([365, 1460])(
  "averages a full stable %i-day replacement cycle, with daily variation",
  (period) => {
    const end = 32 * 365;
    const phones = Array.from({ length: end / period + 1 }, (_, i) =>
      buy({
        id: String(i),
        purchasePrice: 800000,
        purchaseDate: date(i * period),
      }),
    );
    const values = Array.from(
      { length: period },
      (_, i) => at(end + i, phones).rawMinor / 100,
    );
    expect(values[0]).toBeGreaterThan(values[period - 1]);
    expect(values.reduce((a, b) => a + b, 0) / period).toBeCloseTo(
      period === 365 ? 21.92 : 5.48,
      2,
    );
  },
);
it("reconciles thousands of fractional entries after backfill, reorder and deletion", () => {
  const rows = Array.from({ length: 4000 }, (_, i) =>
    buy({ id: String(i), purchaseDate: date(i % 100), purchasePrice: 1 }),
  );
  const check = (items: ItemRecord[]) => {
    const result = at(100, items);
    const ref = items.reduce(
      (n, i) =>
        n +
        k *
          2 **
            ((Date.parse(i.purchaseDate) - Date.parse(date(100))) /
              86400000 /
              365),
      0,
    );
    expect(result.rawMinor).toBeCloseTo(ref, 9);
    expect(result.displayMinor).toBe(Math.round(ref));
    expect(result.sources.reduce((n, s) => n + s.displayMinor, 0)).toBe(
      result.displayMinor,
    );
    return result;
  };
  check(rows.slice(1000));
  expect(check(rows)).toEqual(check([...rows].reverse()));
});
it("isolates scope and non-durables, recognizes gifts, empty and unknown", () => {
  const friend = buy({ id: "other", ownerId: "partner" });
  expect(
    durableCost(
      { ...query, ownerScope: { ownerId: "self" } },
      [friend],
      [refund({ ownerId: "partner" })],
    ).state,
  ).toBe("no_records");
  expect(at(365, [buy({ itemKind: "instant" })], [refund()]).state).toBe(
    "no_records",
  );
  expect(at(-1, [old]).state).toBe("no_records");
  expect(at(0, [buy({ isReceivedGift: true, purchasePrice: 0 })]).state).toBe(
    "known_zero",
  );
  expect(at(1460, [buy(sold)])).toMatchObject({
    state: "insufficient_history",
    gaps: [{ reason: "unknown_sale" }],
  });
  expect(at(0, [buy(sold)]).gaps).toEqual([]);
});
it("uses independent purchase, sale and refund locks with yen units", () => {
  const pc = buy({
    ...sold,
    currency: "USD",
    fxRateToBase: "7",
    resaleCurrency: "JPY",
    resaleFxRateToBase: 0.05,
    resalePrice: 100,
  });
  const r = refund({ currency: "USD", fxRateToBase: "6" });
  expect(at(1460, [pc], [r]).rawMinor).toBeCloseTo((4600000 / 16 - 500) * k, 9);
});
it("reports gaps, retains only provable contributions", () => {
  const flows = [
    refund({ id: "1", linkedItemId: undefined }),
    refund({ id: "2", category: "resale", linkedItemId: undefined }),
    refund({ id: "3", date: date(-1) }),
    refund({ id: "4", amountCents: 1000001 }),
    refund({ id: "5", ownerId: "partner" }),
    refund({ id: "6", baseCurrency: "USD" }),
    refund({ id: "7", category: "bonus" }),
  ];
  const result = at(365, [buy()], flows);
  expect(result.gaps.map((g) => g.reason).sort()).toEqual(
    [
      "unlinked_refund",
      "unlinked_resale",
      "before_purchase",
      "over_refund",
      "owner_mismatch",
      "base_mismatch",
    ].sort(),
  );
  expect(result.rawMinor).toBeCloseTo(k * 500000);
  expect(at(0, [buy({ baseCurrency: "USD" })]).state).toBe(
    "insufficient_history",
  );
  expect(
    at(1460, [{ ...old, resaleCurrency: "USD" } as ItemRecord]).gaps[0].reason,
  ).toBe("invalid_lock");
});

it("fails closed on missing dates, missing money and unusable locks", () => {
  const missing = undefined;
  expect(
    at(0, [{ ...buy(), purchaseDate: missing } as unknown as ItemRecord])
      .gaps[0].reason,
  ).toBe("invalid_date");
  expect(
    at(1460, [{ ...old, soldDate: missing } as unknown as ItemRecord]).gaps[0]
      .reason,
  ).toBe("invalid_date");
  expect(
    at(
      365,
      [buy()],
      [{ ...refund(), date: missing } as unknown as CashFlowRecord],
    ).gaps[0]?.reason,
  ).toBe("invalid_date");
  expect(
    at(0, [{ ...buy(), purchasePrice: missing } as unknown as ItemRecord])
      .gaps[0].reason,
  ).toBe("invalid_amount");
  expect(
    at(0, [buy({ currency: "USD", fxRateToBase: "9999999999999999" })]).gaps[0]
      .reason,
  ).toBe("invalid_lock");
  expect(
    at(1460, [buy({ ...sold, resalePrice: 0 })]).sources[1].principalMinor,
  ).toBe(0);
});
it("handles legacy detached rows and owner-specific queries", () => {
  const rogue = { ...refund(), category: "resale" } as CashFlowRecord;
  expect(at(365, [buy()], [rogue]).gaps[0].reason).toBe("unlinked_resale");
  const result = durableCost(
    { ...query, asOfDate: date(365), ownerScope: { ownerId: "self" } },
    [buy()],
    [
      refund({ linkedItemId: undefined, ownerId: "other" }),
      refund({ id: "z" }),
      refund({ id: "a" }),
    ],
  );
  expect(result.sources[0].refunds.map((r) => r.id)).toEqual(["a", "z"]);
  expect(result.gaps).toEqual([]);
});
it("rounds signed totals once and reconciles both levels, even near cancellation", () => {
  const rows = (...values: number[]) =>
    values.map((rawMinor) => ({ rawMinor }));
  expect(sumMinor(rows(1e14, 0.001, -1e14))).toBe(0.001);
  expect(roundMinor(-0.5)).toBe(-1);
  expect(
    alignMinor(rows(0.4, 0.4, 0.4, -0.6)).map((r) => r.displayMinor),
  ).toEqual([1, 1, 0, -1]);
  expect(alignMinor(rows(0.2, 0.2), 1).map((r) => r.displayMinor)).toEqual([
    1, 0,
  ]);
  expect(() => roundMinor(2 ** 54)).toThrow(RangeError);
  expect(() => alignMinor(rows(0.4), 2)).toThrow(RangeError);
  expect(() => alignMinor(rows(0), 1)).toThrow(RangeError);
});
it("distinguishes sub-minor estimates from zero and replays edits on the sale day", () => {
  const tiny = at(0, [buy({ purchasePrice: 1 })]);
  expect(tiny).toMatchObject({ state: "ready", displayMinor: 0 });
  expect(tiny.rawMinor).toBeGreaterThan(0);
  const sameDay = buy({ ...sold, soldDate: date(0), resalePrice: 1000000 });
  expect(at(0, [sameDay], [sale(sameDay)!])).toMatchObject({
    state: "known_zero",
    rawMinor: 0,
  });
  const edited = buy({ ...sold, soldDate: date(0), resalePrice: 1200000 });
  const result = at(0, [edited], [sale(sameDay)!]);
  expect(result.rawMinor).toBeCloseTo(-200000 * k, 9);
  expect(result.sources.reduce((n, s) => n + s.displayMinor, 0)).toBe(
    result.displayMinor,
  );
});
it("reconciles finite daily sums with the balance after a partial refund", () => {
  const rows = [buy()];
  const flows = [refund({ date: date(0) })];
  const series = Array.from({ length: 366 }, (_, i) => at(i, rows, flows));
  const [source] = series[365].sources;
  expect(source.principalMinor).toBe(600000);
  expect(sumMinor(series)).toBeCloseTo(source.accruedMinor, 7);
  expect(sumMinor(series) + source.remainingMinor).toBeCloseTo(600000, 7);
});

it("keeps independently dated proceeds when the purchase date is missing", () => {
  const legacy = { ...old, purchaseDate: undefined } as unknown as ItemRecord;
  expect(at(1459, [legacy])).toMatchObject({
    state: "insufficient_history",
    sources: [],
    gaps: [{ id: "pc", reason: "invalid_date" }],
  });
  const result = at(1460, [legacy], [sale(old)!]);
  expect(result.rawMinor).toBeCloseTo(-200000 * k, 9);
  expect(result).toMatchObject({
    state: "insufficient_history",
    interval: { from: date(1460), to: date(1460) },
    sources: [{ reason: "sale", principalMinor: -200000 }],
    gaps: [{ id: "pc", reason: "invalid_date" }],
  });
});

it("retains independently locked cash while netting original-currency refunds", () => {
  const usd = { currency: "USD", fxRateToBase: "7.25" };
  const result = at(365, [buy({ ...usd, purchasePrice: 18000 })], [
    refund({ id: "a", amountCents: 100 }),
    refund({ id: "b", ...usd, amountCents: 3002 }),
    refund({ id: "c", ...usd, amountCents: 14998 }),
    refund({ id: "d", amountCents: 108637 }),
  ]);
  expect(result.sources[0]).toMatchObject({
    principalMinor: 108636,
    refunds: [
      { id: "a", amountMinor: 100 },
      { id: "b", amountMinor: 21765 },
    ],
  });
  expect(result.gaps).toEqual([
    { id: "c", reason: "over_refund" },
    { id: "d", reason: "over_refund" },
  ]);
});
