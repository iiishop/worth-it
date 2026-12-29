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
    state: "ready",
    scope: "partial",
    displayMinor: 0,
    rows: [],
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
  const broken = startupComparison(
    query,
    snapshot({
      items: [
        item("pc", -365),
        ...items.filter(
          (i) => i.purchaseDate <= day(0) || i.purchaseDate >= day(18),
        ),
      ],
    }),
  );
  if (broken.state !== "ready") throw Error("recording break hid the computer");
  expect(broken.rows.find((r) => r.id === "purchase:pc")?.reasons).toEqual([
    "decay",
  ]);
  // A gap cannot make an in-window purchase appear to age past day 90.
  expect(broken.scope).toBe("full");
  expect(broken.rows.find((r) => r.id === "0")).toMatchObject({
    reasons: ["exit_30"],
    rawMinor: -7,
    after: { days30: 30, days90: 90 },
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
    state: "ready",
    scope: "partial",
    gaps: expect.arrayContaining([
      expect.objectContaining({
        reason: "missing_pool_observation",
        date: day(0),
      }),
    ]),
  });
});
it("compares the actual first week and a first estimate alongside a missing source", () => {
  const items = Array.from({ length: 36 }, (_, n) =>
    item(String(n), n - 5, { itemKind: "instant" }),
  );
  const result = compare({ items });
  expect(result.before.buckets.instant.sources[0].days30).toBe(6);
  expect(result.rows.find((r) => r.id === "0")?.reasons).toEqual([
    "exit_30",
    "window_span",
  ]);
  const bottle = item("bottle", -5, { itemKind: "consumable" });
  const refund = cashFlowSchema.parse({
    ...lock,
    id: "credit",
    category: "refund",
    direction: "income",
    date: day(20),
    amountCents: 3000,
    linkedItemId: "bottle",
  });
  const estimate = compare({ items: [bottle], flows: [refund] });
  expect(estimate).toMatchObject({
    scope: "full",
    estimates: expect.arrayContaining([
      expect.objectContaining({ id: "bottle", reason: "no_cycle" }),
    ]),
    rows: [{ id: "bottle", displayMinor: -100, reasons: ["refund"] }],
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
it("excludes both sides of an unmeasured pool, restoring scope on correction and undo", () => {
  const items = [item("pc", -365), item("new", 20, { purchasePrice: 16000 })];
  const baseline = compare({ items });
  const pool = {
    id: "wallet",
    ownerId: "self",
    status: "active",
    baseCurrency: "CNY",
    startDate: day(-60),
    asOfDate: day(0),
    through: day(0),
    needsReview: false,
    mode: "checkpoint",
    overall: { primaryConsumed: 5030, days: 60 },
  } as const;
  const pending = {
    ...pool,
    asOfDate: day(30),
    through: day(30),
    mode: "pending",
    overall: null,
  } as const;
  const current = {
    ...pending,
    mode: "checkpoint",
    overall: { primaryConsumed: 12000, days: 90 },
  } as const;
  const partial = startupComparison(
    query,
    snapshot({ items, pools: [pending, pool] }),
  );
  expect(partial).toMatchObject({
    state: "ready",
    scope: "partial",
    displayMinor: baseline.displayMinor,
    rows: baseline.rows,
    comparable: {
      beforeMinor: baseline.before.displayMinor,
      afterMinor: baseline.after.displayMinor,
    },
    gaps: expect.arrayContaining([
      expect.objectContaining({
        id: "wallet",
        reason: "pending_pool",
        date: day(30),
      }),
    ]),
  });
  if (partial.state !== "ready") throw Error("missing comparable rows");
  expect(partial.rows).toEqual(baseline.rows);
  expect(partial.increaseMinor + partial.decreaseMinor).toBe(
    partial.displayMinor,
  );
  expect(
    partial.rows.find((r) => r.before?.id === "purchase:pc"),
  ).toMatchObject({
    reasons: ["decay"],
    before: { itemId: "pc" },
    after: { itemId: "pc" },
  });
  const complete = compare({ items, pools: [pool, current] });
  expect(complete).toMatchObject({ scope: "full", gaps: [] });
  expect(complete.displayMinor).not.toBe(partial.displayMinor);
  expect(complete.rows.find((r) => r.id === "pool:wallet")?.reasons).toEqual([
    "pool_update",
  ]);
  expect(
    startupComparison(query, snapshot({ items, pools: [pending, pool] })),
  ).toEqual(partial);
  for (const pools of [
    [pending],
    [pool],
    [current],
    [{ ...pending, asOfDate: day(0), through: day(0) }, current],
  ]) {
    const unknown = startupComparison(query, snapshot({ pools }));
    expect(unknown.state).toBe("unavailable");
    expect(unknown).not.toHaveProperty("displayMinor");
  }
  // A closed pool reports the cycle start. A pending earlier observation
  // still cannot be treated as zero just because that cycle started later.
  const earlier = { ...pending, asOfDate: day(0), through: day(0) };
  const closed = { ...current, mode: "closed", startDate: day(5) } as const;
  expect(
    startupComparison(query, snapshot({ items, pools: [earlier, closed] })),
  ).toMatchObject({
    scope: "partial",
    rows: baseline.rows,
    displayMinor: baseline.displayMinor,
  });
  const first = { ...pending, startDate: day(5) };
  expect(
    startupComparison(query, snapshot({ items: [items[0]], pools: [first] })),
  ).toMatchObject({
    state: "ready",
    scope: "partial",
    rows: [{ id: "purchase:pc", reasons: ["decay"] }],
    gaps: [{ id: "wallet", reason: "pending_pool" }],
  });
});
it("does not count a first owner's records, a missing sale price or an unknown first window as zero", () => {
  const items = [
    item("pc", -365, { status: "sold", soldDate: day(10) }),
    item("first", 1, { ownerId: "p" }),
    item("lunch", 30, { itemKind: "instant" }),
  ];
  const result = startupComparison(
    { ...query, ownerScope: "all" },
    snapshot({ items }),
  );
  expect(result).toMatchObject({
    state: "ready",
    scope: "partial",
    rows: [{ id: "purchase:pc", reasons: ["decay"] }],
    gaps: expect.arrayContaining([
      expect.objectContaining({ reason: "unknown_sale" }),
      expect.objectContaining({ id: "first", ownerId: "p" }),
      expect.objectContaining({ id: "lunch" }),
    ]),
  });
  expect(startupComparison(query, snapshot({})).state).toBe("unavailable");
});

it("does not borrow zero evidence from other owners, currencies, mirror rows or invalid opening dates", () => {
  const finished = item("cleaner", -14, {
    itemKind: "consumable",
    status: "finished",
    finishedDate: day(-5),
  });
  const pool = {
    id: "p",
    ownerId: "self",
    status: "active",
    baseCurrency: "CNY",
    startDate: day(14),
    asOfDate: day(30),
    through: day(14),
    needsReview: false,
    mode: "pending",
    overall: null,
  } as const;
  const data = snapshot({ items: [finished], pools: [pool] });
  for (const patch of [
    { items: [{ ...finished, ownerId: "other" }] },
    { items: [{ ...finished, baseCurrency: "USD" as const }] },
    { mirrorItemIds: ["cleaner"] },
    { opened: { cleaner: day(-15) } },
  ]) {
    expect(startupComparison(query, { ...data, ...patch }).state).toBe(
      "unavailable",
    );
  }
});
