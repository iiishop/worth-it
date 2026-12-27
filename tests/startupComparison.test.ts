import { expect, it } from "vitest";
import { plusDays } from "../src/domain/civil";
import { itemSchema } from "../src/domain/model";
import { cashFlowSchema } from "../src/domain/cashflow";
import {
  chargeSchema,
  postingSchema,
  periodKey,
} from "../src/domain/recurring";
import { automaticId } from "../src/domain/settlement";
import {
  startupSummary,
  type StartupSnapshot,
} from "../src/domain/startupSummary";
import { startupComparison } from "../src/domain/startupComparison";

const day = (n: number) => plusDays("2024-02-15", n);
const lock = {
  currency: "CNY",
  baseCurrency: "CNY",
  fxRateToBase: "1",
  ownerId: "self",
  tags: [],
};
const item = (id: string, n: number, patch = {}) =>
  itemSchema.parse({
    ...lock,
    id,
    name: "A",
    categoryId: "c",
    channel: "s",
    purchaseDate: day(n),
    purchasePrice: 100000,
    itemKind: "durable",
    createdAt: 0,
    updatedAt: 0,
    status: "active",
    ...patch,
  });
const query = {
  asOfDate: day(30),
  ownerScope: { ownerId: "self" },
  baseCurrency: "CNY",
} as const;
const snapshot = (patch: Partial<StartupSnapshot>): StartupSnapshot => ({
  items: [],
  flows: [],
  charges: [],
  postings: [],
  ...patch,
});
function compare(patch: Partial<StartupSnapshot>) {
  const s = snapshot(patch);
  const result = startupComparison(query, s);
  if (result.state !== "ready") throw Error(JSON.stringify(result.gaps));
  const before = startupSummary(
    { ...query, asOfDate: day(0) },
    { ...s, pools: s.pools?.filter((p) => p.asOfDate === day(0)) },
  );
  const after = startupSummary(query, {
    ...s,
    pools: s.pools?.filter((p) => p.asOfDate === day(30)),
  });
  expect(result.before.displayMinor).toBe(before.displayMinor);
  expect(result.after.displayMinor).toBe(after.displayMinor);
  expect(result.displayMinor).toBe(after.displayMinor - before.displayMinor);
  expect(result.increaseMinor + result.decreaseMinor).toBe(result.displayMinor);
  expect(result.rows.reduce((v, r) => v + r.displayMinor, 0)).toBe(
    result.displayMinor,
  );
  expect(result.rows.reduce((v, r) => v + r.rawMinor, 0)).toBeCloseTo(
    after.rawMinor - before.rawMinor,
    8,
  );
  return result;
}
it("keeps replacement, sale, decay and linked refund distinct across leap day", () => {
  const old = item("pc", -365, {
    status: "sold",
    soldDate: day(12),
    resalePrice: 20000,
  });
  const items = [
    old,
    item("new", 10),
    item("other", -30, { ownerId: "p" }),
    item("future", 31),
  ];
  const refund = cashFlowSchema.parse({
    ...lock,
    id: "refund",
    category: "refund",
    direction: "income",
    date: day(15),
    amountCents: 30000,
    linkedItemId: "pc",
  });
  const undo = compare({ items });
  const result = compare({ items, flows: [refund, refund] });
  expect(result.rows).toHaveLength(3);
  expect(result.rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: "purchase:new", reasons: ["purchase"] }),
      expect.objectContaining({ id: "sale:pc", reasons: ["sale"] }),
    ]),
  );
  expect(result.rows.find((r) => r.id === "purchase:pc")).toMatchObject({
    reasons: ["decay", "refund"],
    before: { principalMinor: 100000, refunds: [] },
    after: { principalMinor: 70000, refunds: [{ id: "refund" }] },
  });
  expect(compare({ items, flows: [{ ...refund, date: day(31) }] })).toEqual(
    undo,
  );
  expect(
    compare({ items, flows: [{ ...refund, date: day(-1) }] }).rows.find(
      (r) => r.id === "purchase:pc",
    ),
  ).toMatchObject({ reasons: ["decay"], before: { principalMinor: 70000 } });
  expect(
    compare(JSON.parse(JSON.stringify({ items, flows: [refund] }))),
  ).toEqual(result);
});
it("reconciles fractional cents and keeps offsetting changes visible", () => {
  const items = Array.from({ length: 5000 }, (_, n) =>
    item(String(n), n % 2 ? 1 : -1, { purchasePrice: 250 }),
  );
  const result = compare({ items });
  expect(result.rows).toHaveLength(5000);
  expect(result.increaseMinor).toBeGreaterThan(0);
  expect(result.decreaseMinor).toBeLessThan(0);
});
it("distinguishes missing history, changed coverage, gaps and actual zero", () => {
  const first = item("first", 2);
  expect(startupComparison(query, snapshot({ items: [first] }))).toMatchObject({
    state: "unavailable",
    gaps: expect.arrayContaining([
      expect.objectContaining({ reason: "no_records" }),
    ]),
  });
  const zero = item("gift", -1, { isReceivedGift: true, purchasePrice: 0 });
  expect(compare({ items: [zero, first] }).before.displayMinor).toBe(0);
  const s = snapshot({ items: [zero, item("p", 1, { ownerId: "p" })] });
  expect(compare(s).rows).toEqual([]);
  expect(startupComparison({ ...query, ownerScope: "all" }, s)).toMatchObject({
    state: "unavailable",
    gaps: expect.arrayContaining([
      expect.objectContaining({ reason: "coverage_changed", ownerId: "p" }),
    ]),
  });
  expect(startupComparison({ ...query, baseCurrency: "USD" }, s)).toMatchObject(
    {
      state: "unavailable",
      gaps: expect.arrayContaining([
        expect.objectContaining({ reason: "base_mismatch" }),
      ]),
    },
  );
});
it("traces both service periods even when the net is zero", () => {
  const rule = chargeSchema.parse({
    id: "r",
    name: "R",
    ownerId: "self",
    amountMinor: 3000,
    currency: "CNY",
    shareBps: 10000,
    firstDue: day(0),
    unit: "days",
    step: 30,
    autoPost: true,
    active: false,
    skip: [],
  });
  const postings = [0, 30, 60].map((n) =>
    postingSchema.parse({
      kind: "charge",
      sourceId: "r",
      date: day(n),
      end: day(n + 30),
      amount: 3000,
      currency: "CNY",
      amountMinor: 3000,
      shareBps: 10000,
      periodKey: periodKey("charge", "r", day(n)),
      skipped: false,
      fx: {
        baseCurrency: "CNY",
        fxRateToBase: "1",
        source: "s",
        date: day(n),
        manual: true,
      },
    }),
  );
  const flows = postings.map((p) =>
    cashFlowSchema.parse({
      ...lock,
      id: automaticId(p.periodKey),
      periodKey: p.periodKey,
      date: p.date,
      amountCents: 3000,
      shareBps: 10000,
      direction: "living",
      category: "recurring",
    }),
  );
  const result = compare({ charges: [rule], postings, flows });
  expect(result.rows).toMatchObject([
    {
      reasons: ["service_end"],
      displayMinor: -100,
      before: { periodKey: postings[0].periodKey },
    },
    {
      reasons: ["service_start"],
      displayMinor: 100,
      after: { periodKey: postings[1].periodKey },
    },
  ]);
});
it("separates 30 and 90 day exits from a recording break", () => {
  const items = Array.from({ length: 120 }, (_, i) =>
    item(String(i - 89), i - 89, { itemKind: "instant", purchasePrice: 300 }),
  );
  const result = compare({ items });
  expect(result.rows.find((r) => r.id === "0")).toMatchObject({
    reasons: ["exit_30"],
    rawMinor: -7,
  });
  expect(result.rows.find((r) => r.id === "-60")).toMatchObject({
    reasons: ["exit_90"],
    rawMinor: -1,
  });
  expect(
    startupComparison(
      query,
      snapshot({
        items: items.filter(
          (i) => i.purchaseDate <= day(0) || i.purchaseDate >= day(18),
        ),
      }),
    ),
  ).toMatchObject({
    state: "unavailable",
    gaps: expect.arrayContaining([
      expect.objectContaining({ reason: "coverage_changed" }),
    ]),
  });
});
it("keeps completed cycle samples separate from the active source", () => {
  const bottle = (id: string, n: number, end?: number) =>
    item(id, n, {
      itemKind: "consumable",
      ...(end === undefined
        ? {}
        : { status: "finished", finishedDate: day(end) }),
    });
  const result = compare({
    items: [
      bottle("sample", -50, -21),
      bottle("second", -10, 9),
      bottle("active", 0),
    ],
    flows: [
      cashFlowSchema.parse({
        ...lock,
        id: "earlier",
        category: "refund",
        direction: "income",
        date: day(-2),
        amountCents: 1000,
        linkedItemId: "second",
      }),
    ],
  });
  expect(result.rows.find((r) => r.id === "active")).toMatchObject({
    reasons: ["cycle_change"],
    before: { sampleIds: ["sample"] },
    after: { sampleIds: ["sample", "second"] },
  });
  expect(result.rows.find((r) => r.id === "second")).toMatchObject({
    reasons: ["usage_end"],
  });
});
it("requires dated pool projections and never replays a later archive as earlier history", () => {
  const pool = {
    id: "pool",
    ownerId: "self",
    startDate: day(-60),
    status: "active",
    baseCurrency: "CNY",
    asOfDate: day(0),
    through: day(0),
    mode: "checkpoint",
    needsReview: false,
    overall: { primaryConsumed: 5000, days: 50 },
  } as const;
  const current = {
    ...pool,
    asOfDate: day(30),
    through: day(30),
    overall: { primaryConsumed: 8800, days: 80 },
  };
  expect(compare({ pools: [current, pool] }).rows).toMatchObject([
    { reasons: ["pool_update"], displayMinor: 10 },
  ]);
  const s = snapshot({
    items: [item("anchor", -10)],
    pools: [{ ...current, status: "archived" }],
  });
  expect(startupComparison(query, s)).toMatchObject({
    state: "unavailable",
    gaps: expect.arrayContaining([
      expect.objectContaining({
        reason: "missing_pool_observation",
        date: day(0),
      }),
    ]),
  });
});
it("does not compare a partial first week against a full window", () => {
  const items = Array.from({ length: 36 }, (_, n) =>
    item(String(n), n - 5, { itemKind: "instant" }),
  );
  expect(startupComparison(query, snapshot({ items }))).toMatchObject({
    state: "unavailable",
    gaps: expect.arrayContaining([
      expect.objectContaining({ reason: "coverage_changed" }),
    ]),
  });
});
it("reconciles the two displayed endpoints when rounding the change alone would lose a cent", () => {
  const result = compare({
    items: [
      item("a", 0, { purchasePrice: 200 }),
      item("b", 30, { purchasePrice: 100 }),
    ],
  });
  expect(result.displayMinor).toBe(1);
  expect(result.rows).toHaveLength(2);
});
it("rebuilds a backfilled computer's curve, full return and undo from dated facts", () => {
  const items = [item("laptop", -365)];
  const daily = 50000 * (1 - 2 ** (-1 / 365));
  const original = compare({ items });
  expect(original.rows[0].rawMinor).toBeCloseTo(
    daily * (2 ** (-30 / 365) - 1),
    9,
  );
  const refund = cashFlowSchema.parse({
    ...lock,
    id: "full",
    category: "refund",
    direction: "income",
    date: day(30),
    amountCents: 100000,
    linkedItemId: "laptop",
  });
  const returned = compare({ items, flows: [refund] });
  expect(returned.rows).toHaveLength(1);
  expect(returned.rows[0].rawMinor).toBeCloseTo(-daily, 9);
  expect(returned.after.buckets.durable.state).toBe("known_zero");
  expect(compare({ items, flows: [] })).toEqual(original);
});
