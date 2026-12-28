import { observePool } from "../src/domain/startupUsage";
import { expect, it } from "vitest";
import { itemSchema } from "../src/domain/model";
import { plusDays } from "../src/domain/civil";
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

const d = (n: number) => plusDays("2024-02-15", n);
const lock = {
  currency: "CNY",
  baseCurrency: "CNY",
  fxRateToBase: "1",
  ownerId: "self",
  tags: [],
};
const item = (id: string, n: number, purchasePrice = 7500, patch = {}) =>
  itemSchema.parse({
    ...lock,
    id,
    name: "A",
    categoryId: "c",
    channel: "s",
    purchaseDate: d(n),
    purchasePrice,
    itemKind: "instant",
    createdAt: 0,
    updatedAt: 0,
    status: "active",
    ...patch,
  });
const at = (n: number, s: Partial<StartupSnapshot>, ownerId?: string) =>
  startupSummary(
    {
      asOfDate: d(n),
      ownerScope: ownerId ? { ownerId } : "all",
      baseCurrency: "CNY",
    },
    { items: [], flows: [], postings: [], charges: [], ...s },
  );
it("clips both windows per owner and keeps ordinary empty days", () => {
  const a = item("a", 0),
    b = item("b", 4),
    items = [
      a,
      b,
      b,
      item("pc", -1825, 500000, { itemKind: "durable" }),
      item("other", -1, 600, { ownerId: "p" }),
      item("future", 5),
    ];
  expect(at(4, { items }, "self").buckets.instant).toMatchObject({
    rawMinor: 3000,
    state: "ready",
  });
  expect(at(4, { items }).buckets.instant.rawMinor).toBe(3100);
  expect(at(4, {}).buckets.instant.state).toBe("no_records");
  const backfill = item("backfill", -35);
  const revised = at(4, { items: [a, b, backfill] }).buckets.instant;
  expect(revised.rawMinor).toBeCloseTo((15000 * 0.7) / 30 + (22500 * 0.3) / 40);
  expect(revised.sources.map((s) => s.id)).toEqual(["backfill", "a", "b"]);
  expect(revised.gaps).toEqual([]);
});
it("keeps Jan 1 and Jan 10 spending through Jan 18 without waiting for recovery", () => {
  const jan1 = -45; // d(0) is Feb 15
  const items = [item("first", jan1, 5000), item("next", jan1 + 9, 5000)];
  for (const days of [10, 18]) {
    const bucket = at(jan1 + days - 1, { items }).buckets.instant;
    expect(bucket.interval).toEqual({
      from: "2024-01-01",
      to: days === 10 ? "2024-01-10" : "2024-01-18",
    });
    expect(bucket.state).toBe("ready");
    expect(bucket.gaps).toEqual([]);
    expect(bucket.rawMinor).toBeCloseTo(10000 / days);
    expect(bucket.displayMinor).toBe(days === 10 ? 1000 : 556);
    expect(bucket.sources).toMatchObject(
      ["first", "next"].map((id) => ({ id, days30: days, days90: days })),
    );
  }
});
it("uses inclusive 30/90 weighted sums and reconciles cents", () => {
  const items = Array.from({ length: 91 }, (_, n) =>
    item(String(n), n, n === 0 ? 9000 : n === 1 ? 900 : n === 61 ? 300 : 0),
  );
  expect(at(90, { items }).buckets.instant.rawMinor).toBeCloseTo(11);
});
const bottle = (id: string, n: number, patch = {}) =>
  item(id, n, 3990, { itemKind: "consumable", ...patch });
it("learns only completed inclusive cycles, replays opening, stock, edits and undo", () => {
  let start = 0;
  const history = [60, 55, 71, 62, 58].map((days, i) => {
    const row = bottle(String(i), start, {
      status: "finished",
      finishedDate: d(start + days - 1),
    });
    start += days;
    return row;
  });
  const current = bottle("now", 0),
    spare = bottle("stock", 0);
  const items = [...history, current, spare];
  const opened = { now: d(start), stock: null };
  expect(at(start - 1, { items, opened }).buckets.consumable.state).toBe(
    "known_zero",
  );
  expect(at(start, { items, opened }).buckets.consumable).toMatchObject({
    displayMinor: 65,
    rawMinor: 19950 / 306,
  });
  expect(
    at(start, { items, opened: { ...opened, stock: d(start) } }).buckets
      .consumable.rawMinor,
  ).toBe(39900 / 306);
  expect(at(start, { items: [current] }).buckets.consumable).toMatchObject({
    state: "insufficient_history",
    rawMinor: 3990 / 30,
  });
  expect(
    at(0, { items: [history[0], bottle("new", 0, { skuSpec: "other" })] })
      .buckets.consumable.sources,
  ).toHaveLength(2);
});
const key = periodKey("charge", "r", d(0));
const rule = chargeSchema.parse({
  ...{
    id: "r",
    name: "R",
    ownerId: "self",
    amountMinor: 10000,
    currency: "USD",
    shareBps: 5000,
    firstDue: d(0),
    unit: "days",
    step: 30,
    autoPost: true,
    active: false,
    skip: [],
  },
});
const paid = postingSchema.parse({
  kind: "charge",
  sourceId: "r",
  date: d(0),
  end: d(30),
  amount: 30000,
  currency: "USD",
  amountMinor: 10000,
  shareBps: 5000,
  periodKey: key,
  skipped: false,
  fx: {
    baseCurrency: "CNY",
    fxRateToBase: "6",
    source: "s",
    date: d(0),
    manual: true,
  },
});
const cash = cashFlowSchema.parse({
  ...lock,
  id: automaticId(key),
  periodKey: key,
  date: d(0),
  currency: "USD",
  fxRateToBase: "6",
  amountCents: 10000,
  shareBps: 5000,
  direction: "living",
  category: "recurring",
});
const fixed = { charges: [rule], postings: [paid], flows: [cash] };
it("pairs actual payment once over leap day, separates dated refund cash from entitlement", () => {
  const refund = cashFlowSchema.parse({
    ...lock,
    id: "credit",
    direction: "income",
    category: "refund",
    amountCents: 16000,
    date: d(15),
  });
  const s = {
    ...fixed,
    flows: [cash, cash, refund],
    adjustments: [{ flowId: "credit", periodKey: key, creditMinor: 15000 }],
  };
  const before = JSON.stringify(s);
  expect(at(14, s).displayMinor).toBe(1000);
  expect(at(15, s).buckets.fixed.sources).toMatchObject([
    { rawMinor: 500, paidMinor: 30000, refunds: [{ cashMinor: 16000 }] },
  ]);
  expect(
    at(29, { ...s, adjustments: [{ ...s.adjustments[0], creditMinor: 30000 }] })
      .displayMinor,
  ).toBe(0);
  expect(at(30, s).buckets.fixed.state).toBe("known_zero");
  expect(JSON.stringify(s)).toBe(before);
});

it("excludes mirrors, top-ups, transfers, salary and valuation, replacing closed cycles by calibration", () => {
  const pending = {
    id: "pool",
    ownerId: "self",
    status: "active",
    startDate: d(0),
    baseCurrency: "CNY",
    mode: "pending",
    overall: null,
    asOfDate: d(0),
    through: d(0),
    needsReview: false,
  } as const;
  const items = [
    item("mirror", 0, 50000, { currentPrice: 99999, currentPriceUpdatedAt: 1 }),
  ];
  const flows = [
    cashFlowSchema.parse({
      ...lock,
      id: "t",
      date: d(0),
      amountCents: 50000,
      direction: "non_living_outflow",
      category: "transfer_out",
    }),
    cashFlowSchema.parse({
      ...lock,
      id: "s",
      date: d(0),
      amountCents: 50000,
      direction: "income",
      category: "salary",
    }),
  ];
  const s = { items, flows, mirrorItemIds: ["mirror"], pools: [pending] };
  expect(at(0, s).buckets.consumable).toMatchObject({
    state: "insufficient_history",
    rawMinor: 0,
    gaps: [{ reason: "pending_pool" }],
  });
  expect(at(0, s).displayMinor).toBe(0);
  const closed = {
    ...pending,
    asOfDate: d(30),
    through: d(30),
    mode: "closed",
    overall: { days: 30, primaryConsumed: 50000 },
  } as const;
  expect(at(30, { ...s, pools: [closed, closed] }).rawMinor).toBe(50000 / 30);
  const calibrated = {
    ...closed,
    mode: "checkpoint",
    overall: { days: 30, primaryConsumed: 30000 },
  } as const;
  expect(at(30, { ...s, pools: [calibrated] }).displayMinor).toBe(1000);
  expect(at(29, { pools: [closed] }).buckets.consumable.gaps[0].reason).toBe(
    "review_pool",
  );
  expect(
    at(30, { pools: [{ ...closed, status: "archived" }] }).displayMinor,
  ).toBe(0);
  expect(
    at(30, { pools: [{ ...closed, needsReview: true }] }).displayMinor,
  ).toBe(0);
});
it("isolates mismatches and invalid schedules, preserves skipped and stopped periods", () => {
  expect(at(1, fixed, "p").buckets.fixed.state).toBe("no_records");
  expect(at(1, { ...fixed, flows: [] }).buckets.fixed.gaps[0].reason).toBe(
    "ledger_conflict",
  );
  expect(at(1, { ...fixed, postings: [] }).buckets.fixed.gaps[0].reason).toBe(
    "unpaired",
  );
  const skipped = postingSchema.parse({ ...paid, skipped: true, amount: 0 });
  expect(
    at(1, {
      ...fixed,
      flows: [],
      postings: [
        skipped,
        postingSchema.parse({
          kind: "fund",
          sourceId: "p",
          periodKey: periodKey("fund", "p"),
          date: d(0),
          amount: 500,
        }),
      ],
    }).buckets.fixed.state,
  ).toBe("known_zero");
  expect(
    at(1, {
      ...fixed,
      postings: [postingSchema.parse({ ...paid, refund: 30000 })],
    }).buckets.fixed.gaps[0].reason,
  ).toBe("undated_refund");
  expect(
    startupSummary(
      { asOfDate: d(1), ownerScope: "all", baseCurrency: "USD" },
      { ...fixed, items: [item("a", 0)] },
    ).displayMinor,
  ).toBe(0);
  const refund = cashFlowSchema.parse({
    ...lock,
    id: "r",
    date: d(5),
    direction: "income",
    category: "refund",
    amountCents: 20000,
  });
  const end = (n: number) =>
    at(10, {
      ...fixed,
      flows: [cash, refund],
      adjustments: [
        { flowId: "r", periodKey: key, creditMinor: 20000, serviceEnd: d(n) },
      ],
    }).buckets.fixed;
  expect(end(10).state).toBe("known_zero");
  expect(end(20).rawMinor).toBe(500);
  expect(end(31).gaps[0].reason).toBe("invalid_credit");
});
it("nets linked refunds once and rejects excess or impossible opening dates", () => {
  const refund = (id: string, amountCents: number, linkedItemId = "a") =>
    cashFlowSchema.parse({
      ...lock,
      id,
      date: d(1),
      direction: "income",
      category: "refund",
      amountCents,
      linkedItemId,
    });
  const a = refund("1", 300);
  const s = {
    items: [item("a", 0, 500), bottle("b", 1)],
    opened: { b: d(0) },
    flows: [a, a, refund("2", 250), refund("3", 100, "missing")],
  };
  expect(at(1, s).buckets.instant).toMatchObject({
    rawMinor: 100,
    state: "insufficient_history",
    sources: [{ id: "a", days30: 2, days90: 2 }],
    gaps: [{ reason: "invalid_refund" }],
  });
  expect(at(1, s).buckets.consumable.gaps[0].reason).toBe("invalid_opening");
});
it("allocates once in bucket order then down to individual sources", () => {
  const items = [
    item("pc", 0, 200, { itemKind: "durable" }),
    bottle("b", 0, { purchasePrice: 12 }),
    item("a", -4, 2),
    item("c", 0, 0),
  ];
  const result = at(0, { ...fixed, items });
  expect(result.displayMinor).toBe(1001);
  expect(result.buckets.consumable.displayMinor).toBe(1);
  expect(result.buckets.instant.displayMinor).toBe(0);
  for (const b of Object.values(result.buckets))
    expect(b.sources.reduce((n, s) => n + s.displayMinor, 0)).toBe(
      b.displayMinor,
    );
  expect(
    at(0, JSON.parse(JSON.stringify({ ...fixed, items: items.reverse() }))),
  ).toEqual(result);
});
it("projects only events known at the observation date before calling the analyzer", () => {
  const pool = {
    id: "x",
    ownerId: "self",
    status: "active",
    baseCurrency: "CNY",
    startDate: d(0),
    topUps: [{ date: d(1) }, { date: d(8) }],
    checkpoints: [{ date: d(9) }],
  } as const;
  const result = observePool(pool, d(7), (input) => {
    expect(input.topUps).toHaveLength(1);
    expect(input.checkpoints).toHaveLength(0);
    return { overall: null, mode: "pending", needsReview: false };
  });
  expect(result.through).toBe(d(1));
  expect(pool.topUps).toHaveLength(2);
  expect(
    observePool(pool, d(10), () => ({
      mode: "checkpoint",
      overall: { primaryConsumed: 5, days: 9 },
      needsReview: false,
    })).through,
  ).toBe(d(9));
  expect(
    observePool(pool, d(8), () => ({
      mode: "closed",
      overall: { primaryConsumed: 5, days: 7 },
      needsReview: false,
    })).startDate,
  ).toBe(d(1));
  expect(
    observePool(pool, d(0), () => ({
      mode: "pending",
      overall: null,
      needsReview: false,
    })).through,
  ).toBe(d(0));
});

it("ages a single estimate out of each window and separates missing coverage from zero", () => {
  const items = [item("only", 0, 9000)];
  const daily = (n: number) => at(n, { items }).buckets.instant;
  expect(daily(29)).toMatchObject({ state: "ready", rawMinor: 300 });
  expect(daily(30).rawMinor).toBeCloseTo((9000 * 0.3) / 31);
  expect(daily(89)).toMatchObject({
    rawMinor: 30,
    sources: [{ days30: 30, days90: 90 }],
  });
  expect(daily(90)).toMatchObject({
    state: "insufficient_history",
    interval: null,
    sources: [],
    gaps: [{ reason: "stale", lastRecorded: d(0) }],
  });
  expect(at(0, { items: [item("zero", 0, 0)] }).buckets.instant).toMatchObject({
    state: "known_zero",
    sources: [{ id: "zero" }],
  });
  expect(at(-1, { items }).buckets.instant).toMatchObject({
    state: "no_records",
    sources: [],
  });
});
it("recomputes the denominator after correcting and undoing a finish", () => {
  const next = bottle("new", 10);
  const query = (days: number) =>
    at(10, {
      items: [
        bottle("old", 0, { status: "finished", finishedDate: d(days - 1) }),
        next,
      ],
    }).buckets.consumable;
  expect(query(10).rawMinor).toBe(399);
  expect(query(7).rawMinor).toBe(570);
  expect(query(10).rawMinor).toBe(399);
  expect(
    at(10, { items: [bottle("old", 0), next] }).buckets.consumable.rawMinor,
  ).toBe(266);
});
it("does not double count a service mirror or treat an FX gain on a full refund as negative consumption", () => {
  const fx = cashFlowSchema.parse({
    ...lock,
    currency: "USD",
    fxRateToBase: "7",
    id: "fx",
    amountCents: 5000,
    date: d(4),
    direction: "income",
    category: "refund",
  });
  const s = {
    ...fixed,
    items: [item("mirror", 0, 30000)],
    mirrorItemIds: ["mirror"],
    flows: [cash, fx],
    adjustments: [{ periodKey: key, flowId: "fx", creditMinor: 30000 }],
  };
  expect(at(3, s).displayMinor).toBe(1000);
  expect(at(4, s).buckets.fixed).toMatchObject({
    state: "known_zero",
    sources: [
      { paidMinor: 30000, refunds: [{ cashMinor: 35000, creditMinor: 30000 }] },
    ],
  });
});
