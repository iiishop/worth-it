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
it("projects the formal pool at each date and leaves all refills on the last day unconsumed", () => {
  const top = (n: number, sequence: number) => ({
    id: n + "-" + sequence,
    date: d(n),
    sequence,
    amount: 50000,
    primaryAmountCents: 50000,
    lockedRate: "1",
    currency: "CNY" as const,
  });
  const pool = {
    id: "x",
    ownerId: "self",
    name: "X",
    categoryId: "c",
    status: "active" as const,
    currency: "CNY" as const,
    baseCurrency: "CNY" as const,
    startDate: d(0),
    topUps: [top(8, 1), top(1, 0), top(8, 0)],
    checkpoints: [
      {
        id: "c",
        date: d(9),
        sequence: 0,
        balance: 90000,
        primaryAmountCents: 90000,
      },
    ],
  };
  expect(observePool(pool, d(0))).toMatchObject({
    through: d(0),
    mode: "pending",
  });
  expect(observePool(pool, d(7))).toMatchObject({
    through: d(1),
    mode: "pending",
  });
  expect(observePool(pool, d(8))).toMatchObject({
    startDate: d(1),
    through: d(8),
    mode: "closed",
    overall: { primaryConsumed: 50000, days: 7 },
  });
  expect(observePool(pool, d(10))).toMatchObject({
    through: d(9),
    mode: "checkpoint",
    overall: { primaryConsumed: 60000, days: 9 },
  });
  expect(pool.topUps.map((r) => r.sequence)).toEqual([1, 0, 0]);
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

it("matches equivalent units, packaging, casing and quantity changes without multiplying daily rate", () => {
  const first = bottle("b1", 0, {
    name: "星河 洗衣液",
    skuSpec: "500 mL",
    quantity: "1瓶",
    purchasePrice: 3990,
    status: "finished",
    finishedDate: d(59),
  });
  // 500 mL vs 0.5 L + fullwidth/whitespace + single bottle then two bottles
  const twoPack = bottle("b2", 60, {
    name: "星河洗衣液",
    skuSpec: "０.５　Ｌ",
    quantity: "2瓶",
    purchasePrice: 7980,
  });
  const res1 = at(60, { items: [first, twoPack] }).buckets.consumable;
  expect(res1).toMatchObject({
    state: "ready",
    rawMinor: 3990 / 60,
    gaps: [],
    sources: [
      {
        id: "b2",
        reason: "completed_cycles",
        basisMinor: 3990,
        days: 60,
        sampleIds: ["b1"],
      },
    ],
  });

  // Pack multiplier in skuSpec, spec in name, equivalent Chinese unit & packaging
  const packVariants = [
    bottle("v1", 60, {
      name: "星河洗衣液",
      skuSpec: "500ml×2瓶",
      purchasePrice: 7980,
    }),
    bottle("v2", 60, {
      name: "星河洗衣液 0.5升 两瓶装",
      purchasePrice: 7980,
    }),
    bottle("v3", 60, {
      name: "星河洗衣液",
      skuSpec: "净含量：500毫升/瓶",
      quantity: "两瓶",
      purchasePrice: 7980,
    }),
    bottle("v4", 60, {
      name: "星河洗衣液",
      skuSpec: "2瓶*500mL",
      quantity: "1箱",
      purchasePrice: 7980,
    }),
    bottle("v5", 60, {
      name: "星河洗衣液",
      skuSpec: "500mL 瓶装",
      quantity: "2",
      purchasePrice: 7980,
    }),
    bottle("v6", 60, {
      name: "星河洗衣液",
      skuSpec: "0.5 L 装",
      quantity: "2 瓶",
      purchasePrice: 7980,
    }),
  ];
  for (const active of packVariants) {
    const b = at(60, { items: [first, active] }).buckets.consumable;
    expect(b.state).toBe("ready");
    expect(b.rawMinor).toBe(3990 / 60);
    expect(b.sources[0].sampleIds).toEqual(["b1"]);
  }

  // Completed 2-bottle batch (120d) + 1-bottle batch (60d): replay mid-cycle, finished without renewal, and next bottle
  const twoDone = bottle("b2done", 60, {
    name: "星河洗衣液",
    skuSpec: "0.5 L",
    quantity: "2瓶",
    purchasePrice: 7980,
    status: "finished",
    finishedDate: d(179),
  });
  expect(at(100, { items: [first, twoDone] }).buckets.consumable).toMatchObject(
    {
      state: "ready",
      rawMinor: 3990 / 60,
      sources: [{ id: "b2done", sampleIds: ["b1"] }],
    },
  );
  expect(at(179, { items: [first, twoDone] }).buckets.consumable).toMatchObject(
    {
      state: "known_zero",
      rawMinor: 0,
      sources: [],
    },
  );
  const third = bottle("b3", 180, {
    name: "星河洗衣液",
    skuSpec: "500ml",
    quantity: "1瓶",
    purchasePrice: 3990,
  });
  expect(
    at(180, { items: [first, twoDone, third] }).buckets.consumable,
  ).toMatchObject({
    state: "ready",
    rawMinor: (3990 + 7980) / 180,
    sources: [{ id: "b3", sampleIds: ["b1", "b2done"] }],
  });

  // Mass, length, discrete inner-pack counts and OOV/brand-number preservation
  const mass1 = bottle("m1", 0, {
    name: "Kestrel  Enzyme Gel",
    skuSpec: "1.2 kg",
    quantity: "1盒",
    purchasePrice: 6000,
    status: "finished",
    finishedDate: d(59),
  });
  const mass2 = bottle("m2", 60, {
    name: "kestrel enzyme gel",
    skuSpec: "1200克×2盒",
    purchasePrice: 12000,
  });
  expect(at(60, { items: [mass1, mass2] }).buckets.consumable).toMatchObject({
    state: "ready",
    rawMinor: 100,
    sources: [{ id: "m2", sampleIds: ["m1"] }],
  });

  const tissue1 = bottle("t1", 0, {
    name: "星河柔纸巾",
    skuSpec: "3层 100抽×6包",
    purchasePrice: 1800,
    status: "finished",
    finishedDate: d(29),
  });
  const tissue2 = bottle("t2", 30, {
    name: "星河柔纸巾",
    skuSpec: "100抽 3层 × 12包",
    purchasePrice: 3600,
  });
  expect(
    at(30, { items: [tissue1, tissue2] }).buckets.consumable,
  ).toMatchObject({
    state: "ready",
    rawMinor: 60,
    sources: [{ id: "t2", sampleIds: ["t1"] }],
  });

  const tape1 = bottle("len1", 0, {
    name: "3M 封箱胶带",
    skuSpec: "18mm×20m",
    purchasePrice: 1000,
    status: "finished",
    finishedDate: d(19),
  });
  const tape2 = bottle("len2", 20, {
    name: "3M 封箱胶带",
    skuSpec: "1.8cm × 2000厘米",
    purchasePrice: 1000,
  });
  const otherTape = bottle("len3", 20, {
    name: "封箱胶带",
    skuSpec: "1.8cm × 2000厘米",
    purchasePrice: 1000,
  });
  expect(
    at(20, { items: [tape1, tape2, otherTape] }).buckets.consumable.sources,
  ).toMatchObject([
    { id: "len2", reason: "completed_cycles", sampleIds: ["len1"] },
    { id: "len3", reason: "estimated_30d", sampleIds: [] },
  ]);

  // Brand containing Chinese numeral+counter ("三只松鼠") stays intact
  const nuts1 = bottle("n1", 0, {
    name: "三只松鼠 混合坚果",
    skuSpec: "25g×7袋",
    purchasePrice: 2800,
    status: "finished",
    finishedDate: d(6),
  });
  const nuts2 = bottle("n2", 7, {
    name: "三只松鼠 混合坚果",
    skuSpec: "25克 × 14袋",
    purchasePrice: 5600,
  });
  const nutsOther = bottle("n3", 7, {
    name: "松鼠 混合坚果",
    skuSpec: "25克 × 14袋",
    purchasePrice: 5600,
  });
  expect(
    at(7, { items: [nuts1, nuts2, nutsOther] }).buckets.consumable.sources,
  ).toMatchObject([
    { id: "n2", reason: "completed_cycles", sampleIds: ["n1"] },
    { id: "n3", reason: "estimated_30d", sampleIds: [] },
  ]);

  // Fractional decimals, flagship store whose brand is in title vs supermarket, and empty-stem store noise
  const serum1 = bottle("f1", 0, {
    name: "星河精华",
    skuSpec: "2.50 mL",
    storeName: "星河官方旗舰店",
    purchasePrice: 3000,
    status: "finished",
    finishedDate: d(29),
  });
  const serum2 = bottle("f2", 30, {
    name: "星河精华",
    skuSpec: "0.0025 L",
    storeName: "示例超市",
    purchasePrice: 3000,
  });
  const serum3 = bottle("f3", 30, {
    name: "星河精华",
    skuSpec: "2.5ml",
    storeName: "·官方旗舰店",
    purchasePrice: 3000,
  });
  expect(
    at(30, { items: [serum1, serum2, serum3] }).buckets.consumable.sources,
  ).toMatchObject([
    { id: "f2", reason: "completed_cycles", sampleIds: ["f1"] },
    { id: "f3", reason: "completed_cycles", sampleIds: ["f1"] },
  ]);
});

it("prioritizes explicit reorderedFrom links, avoids double counting and respects undo", () => {
  const b1 = bottle("b1", 0, {
    name: "星河洗手液",
    skuSpec: undefined,
    quantity: "1瓶",
    purchasePrice: 3000,
    status: "finished",
    finishedDate: d(29),
  });
  // Unopened stock bridges explicit reorder lineage
  const stock = bottle("b2", 30, {
    name: "星河洗手液",
    reorderedFrom: "b1",
    quantity: "2瓶",
    purchasePrice: 6000,
  });
  const active = bottle("b3", 30, {
    name: "星河洗手液(新包装)",
    reorderedFrom: "b2",
    quantity: "2瓶",
    purchasePrice: 6000,
  });
  const linked = at(30, {
    items: [b1, stock, active],
    opened: { b2: null, b3: d(30) },
  }).buckets.consumable;
  expect(linked).toMatchObject({
    state: "ready",
    rawMinor: 100,
    sources: [{ id: "b3", reason: "completed_cycles", sampleIds: ["b1"] }],
  });

  // Explicit link + identical normalized identity must not count the same batch twice,
  // and combining explicit high-id + manual low-id history keeps deterministic sample order.
  const manualLow = bottle("a0", 0, {
    name: "星河洗手液",
    skuSpec: "500 mL",
    purchasePrice: 3000,
    status: "finished",
    finishedDate: d(29),
  });
  const manualHigh = bottle("z0", 0, {
    name: "星河洗手液",
    skuSpec: "500 mL",
    purchasePrice: 3000,
    status: "finished",
    finishedDate: d(29),
  });
  const sameLinked = bottle("m1", 30, {
    name: "星河洗手液",
    skuSpec: "0.5 L",
    quantity: "2瓶",
    reorderedFrom: "z0",
    purchasePrice: 6000,
  });
  expect(
    at(30, { items: [manualLow, manualHigh, sameLinked] }).buckets.consumable,
  ).toMatchObject({
    state: "ready",
    rawMinor: 100,
    sources: [
      { id: "m1", sampleIds: ["a0", "z0"], basisMinor: 6000, days: 60 },
    ],
  });

  // Cyclic reorderedFrom links terminate cleanly without looping or double counting
  const cyc1 = bottle("c1", 0, {
    name: "循环测试液",
    reorderedFrom: "c2",
    purchasePrice: 3000,
    status: "finished",
    finishedDate: d(29),
  });
  const cyc2 = bottle("c2", 30, {
    name: "循环测试液",
    reorderedFrom: "c1",
    purchasePrice: 3000,
  });
  expect(at(30, { items: [cyc1, cyc2] }).buckets.consumable).toMatchObject({
    state: "ready",
    rawMinor: 100,
    sources: [{ id: "c2", sampleIds: ["c1"] }],
  });

  // Undo finish or delete predecessor reverts to 30-day estimate without crashing
  const undone = at(30, {
    items: [
      bottle("z0", 0, {
        name: "星河洗手液",
        skuSpec: "500 mL",
        purchasePrice: 3000,
      }),
      sameLinked,
    ],
  }).buckets.consumable;
  expect(undone.state).toBe("insufficient_history");
  expect(undone.sources).toMatchObject([
    { id: "m1", reason: "estimated_30d", sampleIds: [] },
    { id: "z0", reason: "estimated_30d", sampleIds: [] },
  ]);
  const deletedPredecessor = at(30, { items: [sameLinked] }).buckets.consumable;
  expect(deletedPredecessor).toMatchObject({
    state: "insufficient_history",
    rawMinor: 200,
    gaps: [{ id: "m1", reason: "no_cycle" }],
    sources: [{ id: "m1", reason: "estimated_30d", sampleIds: [] }],
  });

  // Cross-owner reorderedFrom must never leak history
  const crossOwner = bottle("m2", 30, {
    ownerId: "partner",
    name: "星河洗手液",
    skuSpec: "500 mL",
    reorderedFrom: "z0",
    purchasePrice: 3000,
  });
  expect(
    at(30, { items: [manualHigh, crossOwner] }, "partner").buckets.consumable,
  ).toMatchObject({
    state: "insufficient_history",
    gaps: [{ id: "m2", reason: "no_cycle" }],
    sources: [{ id: "m2", reason: "estimated_30d", sampleIds: [] }],
  });
});

it("refuses to force-merge different brands, incompatible or missing specs, cross-owner or ambiguous items", () => {
  const baseDone = bottle("done", 0, {
    name: "甲牌 洗衣液",
    skuSpec: "500 mL",
    quantity: "1瓶",
    purchasePrice: 3000,
    status: "finished",
    finishedDate: d(59),
  });
  const reject = (items: StartupSnapshot["items"], activeId: string) => {
    const b = at(60, { items }).buckets.consumable;
    const src = b.sources.find((s) => s.id === activeId);
    expect(src).toMatchObject({
      id: activeId,
      reason: "estimated_30d",
      sampleIds: [],
    });
    expect(b.gaps).toContainEqual({ id: activeId, reason: "no_cycle" });
  };

  // Different brand in name
  reject(
    [
      baseDone,
      bottle("brandName", 60, { name: "乙牌 洗衣液", skuSpec: "500 mL" }),
    ],
    "brandName",
  );
  // Different brand with identical generic product name via brand storeName
  reject(
    [
      bottle("s1", 0, {
        name: "洗发水",
        skuSpec: "500 mL",
        storeName: "甲牌官方旗舰店",
        status: "finished",
        finishedDate: d(59),
      }),
      bottle("s2", 60, {
        name: "洗发水",
        skuSpec: "500 mL",
        storeName: "乙牌官方旗舰店",
      }),
    ],
    "s2",
  );
  // Brand flagship store vs unspecified store when title lacks brand
  reject(
    [
      bottle("s3", 0, {
        name: "洗发水",
        skuSpec: "500 mL",
        storeName: "甲牌官方旗舰店",
        status: "finished",
        finishedDate: d(59),
      }),
      bottle("s4", 60, { name: "洗发水", skuSpec: "500 mL" }),
    ],
    "s4",
  );
  // Different brand in skuSpec with identical name
  reject(
    [
      bottle("sp1", 0, {
        name: "洗发水",
        skuSpec: "甲牌 500 mL",
        status: "finished",
        finishedDate: d(59),
      }),
      bottle("sp2", 60, { name: "洗发水", skuSpec: "乙牌 500 mL" }),
    ],
    "sp2",
  );
  // Similar name in same category
  reject(
    [
      baseDone,
      bottle("similar", 60, { name: "甲牌 柔顺洗衣液", skuSpec: "500 mL" }),
    ],
    "similar",
  );
  // Different size (500 mL vs 1 L)
  reject(
    [baseDone, bottle("size", 60, { name: "甲牌 洗衣液", skuSpec: "1 L" })],
    "size",
  );
  // Unconvertible dimension (500 mL vs 500 g) and non-SI unit (16 oz) and qualitative (大瓶)
  reject(
    [baseDone, bottle("mass", 60, { name: "甲牌 洗衣液", skuSpec: "500 g" })],
    "mass",
  );
  reject(
    [baseDone, bottle("oz", 60, { name: "甲牌 洗衣液", skuSpec: "16 oz" })],
    "oz",
  );
  reject(
    [baseDone, bottle("qual", 60, { name: "甲牌 洗衣液", skuSpec: "大瓶" })],
    "qual",
  );
  // Different packaging form or refill variant
  reject(
    [
      bottle("pkg1", 0, {
        name: "甲牌 洗衣液",
        skuSpec: "500 mL 瓶装",
        status: "finished",
        finishedDate: d(59),
      }),
      bottle("pkg2", 60, { name: "甲牌 洗衣液", skuSpec: "500 mL 袋装" }),
    ],
    "pkg2",
  );
  reject(
    [
      baseDone,
      bottle("refill", 60, { name: "甲牌 洗衣液", skuSpec: "500 mL 补充装" }),
    ],
    "refill",
  );
  // Combo pack vs single pack
  reject(
    [
      baseDone,
      bottle("combo", 60, {
        name: "甲牌 洗衣液",
        skuSpec: "500 mL + 200 mL",
      }),
    ],
    "combo",
  );
  // Missing spec (active missing, history missing, packaging-only, and mixed ambiguous)
  reject([baseDone, bottle("noSpecA", 60, { name: "甲牌 洗衣液" })], "noSpecA");
  reject(
    [
      bottle("noSpecH", 0, {
        name: "甲牌 洗衣液",
        status: "finished",
        finishedDate: d(59),
      }),
      bottle("hasSpecA", 60, { name: "甲牌 洗衣液", skuSpec: "500 mL" }),
    ],
    "hasSpecA",
  );
  reject(
    [
      baseDone,
      bottle("pkgOnly", 60, { name: "甲牌 洗衣液", skuSpec: "单瓶装" }),
    ],
    "pkgOnly",
  );
  reject(
    [
      baseDone,
      bottle("ambH", 0, {
        name: "甲牌 洗衣液",
        status: "finished",
        finishedDate: d(59),
      }),
      bottle("ambA", 60, { name: "甲牌 洗衣液" }),
    ],
    "ambA",
  );
  // Generic objectClass-only name without spec or brand
  reject(
    [
      bottle("genH", 0, {
        name: "洗衣液",
        objectClass: "洗衣液",
        status: "finished",
        finishedDate: d(59),
      }),
      bottle("genA", 60, { name: "洗衣液", objectClass: "洗衣液" }),
    ],
    "genA",
  );
  // Ambiguous multi-packaging history when active omits packaging form
  reject(
    [
      bottle("mp1", 0, {
        name: "甲牌 洗衣液",
        skuSpec: "500 mL 瓶装",
        status: "finished",
        finishedDate: d(59),
      }),
      bottle("mp2", 0, {
        name: "甲牌 洗衣液",
        skuSpec: "500 mL 袋装",
        status: "finished",
        finishedDate: d(49),
      }),
      bottle("mpA", 60, { name: "甲牌 洗衣液", skuSpec: "0.5 L" }),
    ],
    "mpA",
  );
  // Cross-owner identical SKU
  reject(
    [
      baseDone,
      bottle("otherOwner", 60, {
        ownerId: "partner",
        name: "甲牌 洗衣液",
        skuSpec: "500 mL",
      }),
    ],
    "otherOwner",
  );
  // Brand prefix storeName conflict, zero-valued measure, measure-only name and contradictory packaging
  reject(
    [
      bottle("bp1", 0, {
        name: "洗发水",
        skuSpec: "500 mL",
        storeName: "品牌甲",
        status: "finished",
        finishedDate: d(59),
      }),
      bottle("bp2", 60, {
        name: "洗发水",
        skuSpec: "500 mL",
        storeName: "品牌乙",
      }),
    ],
    "bp2",
  );
  reject(
    [
      baseDone,
      bottle("zeroPhys", 60, { name: "甲牌 洗衣液", skuSpec: "0 mL 0片" }),
    ],
    "zeroPhys",
  );
  reject(
    [
      bottle("onlyMeasureH", 0, {
        name: "500 mL",
        status: "finished",
        finishedDate: d(59),
      }),
      bottle("onlyMeasureA", 60, { name: "0.5 L" }),
    ],
    "onlyMeasureA",
  );
  reject(
    [
      baseDone,
      bottle("pkgConflict", 60, {
        name: "甲牌 洗衣液",
        skuSpec: "500 mL 瓶装",
        quantity: "1袋",
      }),
    ],
    "pkgConflict",
  );
});

it("uses the original personal share for a partial service refund after a base change", () => {
  const rebased = cashFlowSchema.parse({
    ...cash,
    baseCurrency: "USD",
    fxRateToBase: "1",
    priorRates: { CNY: "6" },
  });
  const result = startupSummary(
    { asOfDate: d(1), ownerScope: "all", baseCurrency: "USD" },
    {
      ...fixed,
      items: [],
      flows: [rebased],
      postings: [postingSchema.parse({ ...paid, refund: 15000 })],
    },
  );
  expect(result.buckets.fixed.rawMinor).toBeCloseTo(2500 / 30);
});

it("rejects incompatible measured sizes and brand conflicts even across explicit reorders", () => {
  const history = bottle("h", 0, {
    status: "finished",
    finishedDate: d(29),
    skuSpec: "500 ml",
    storeName: "甲旗舰店",
  });
  for (const patch of [
    { skuSpec: "1 L" },
    { skuSpec: "16 oz" },
    { storeName: "乙旗舰店" },
    { skuSpec: "500 ml 袋装", quantity: "1瓶" },
  ]) {
    const next = bottle("n", 30, {
      skuSpec: "500 ml",
      storeName: "甲旗舰店",
      reorderedFrom: "h",
      ...patch,
    });
    expect(
      at(30, { items: [history, next] }).buckets.consumable.sources[0],
    ).toMatchObject({ reason: "estimated_30d", sampleIds: [] });
  }
});
it("isolates an unrepresentable lock without discarding other usable sources", () => {
  const items = [
    item("x", 0, 100, { currency: "USD", fxRateToBase: "9999999999999999" }),
    item("valid", 0, 100),
  ];
  expect(at(0, { items }).buckets.instant).toMatchObject({
    rawMinor: 100,
    gaps: [{ id: "x", reason: "invalid_lock" }],
  });
});

it("checks residual specifications and title conflicts at both ends of a reorder chain through unopened stock", () => {
  const history = bottle("old", 0, {
    name: "A",
    skuSpec: "500 mL Alpha",
    quantity: "1瓶",
    status: "finished",
    finishedDate: d(9),
    purchasePrice: 3000,
  });
  const stock = bottle("stock", 10, { reorderedFrom: "old" });
  function replay(name: string, skuSpec: string) {
    const next = bottle("next", 11, {
      name,
      skuSpec,
      quantity: "2瓶",
      reorderedFrom: "stock",
      purchasePrice: 6000,
    });
    return at(11, { items: [next, stock, history], opened: { stock: null } })
      .buckets.consumable;
  }
  expect(replay("A 新版", "０.５ Ｌ  ＡＬＰＨＡ")).toMatchObject({
    rawMinor: 300,
    sources: [{ sampleIds: ["old"] }],
  });
  expect(replay("A 新版", "0.5 L Beta")).toMatchObject({
    rawMinor: 200,
    sources: [{ sampleIds: [] }],
  });
  // Unrelated title overwrite or partial ASCII word match is rejected.
  expect(replay("Renamed", "０.５ Ｌ  ＡＬＰＨＡ")).toMatchObject({
    rawMinor: 200,
    sources: [{ sampleIds: [] }],
  });
  expect(replay("Apple", "0.5 L Alpha")).toMatchObject({
    rawMinor: 200,
    sources: [{ sampleIds: [] }],
  });
  // A title edit can recreate the combined text without restoring the SKU.
  expect(replay("A Alpha", "0.5 L")).toMatchObject({
    rawMinor: 200,
    sources: [{ sampleIds: [] }],
  });
  // Reorder with measure-only title, ASCII prefix word boundary, opaque units, percents and refills.
  const wash = bottle("w0", 0, {
    name: "Wash 8.0 fl. oz 5% 补充装",
    quantity: "1袋",
    status: "finished",
    finishedDate: d(9),
    purchasePrice: 3000,
  });
  const washSame = bottle("w1", 10, {
    name: "Pro Wash 8 fl oz 5.0% 替换装",
    quantity: "2袋",
    reorderedFrom: "w0",
    purchasePrice: 6000,
  });
  const washPrefixMerge = bottle("w2", 10, {
    name: "Prewash 8 fl oz 5% 补充装",
    quantity: "1袋",
    reorderedFrom: "w0",
    purchasePrice: 6000,
  });
  const washEmptyTitle = bottle("w3", 10, {
    name: "8 fl oz 5% 补充装",
    quantity: "1袋",
    reorderedFrom: "w0",
    purchasePrice: 6000,
  });
  expect(at(10, { items: [wash, washSame] }).buckets.consumable).toMatchObject({
    rawMinor: 300,
    sources: [{ id: "w1", sampleIds: ["w0"] }],
  });
  expect(
    at(10, { items: [wash, washPrefixMerge] }).buckets.consumable,
  ).toMatchObject({
    rawMinor: 200,
    sources: [{ id: "w2", sampleIds: [] }],
  });
  expect(
    at(10, { items: [wash, washEmptyTitle] }).buckets.consumable,
  ).toMatchObject({
    rawMinor: 200,
    sources: [{ id: "w3", sampleIds: [] }],
  });
  // Zero-valued opaque unit and percentage are ignored as numeric measures.
  const zeroCheck = bottle("z0", 0, {
    name: "测试液 0 oz 0%",
    status: "finished",
    finishedDate: d(9),
    purchasePrice: 3000,
  });
  const zeroNext = bottle("z1", 10, {
    name: "测试液 8 oz 5%",
    reorderedFrom: "z0",
    purchasePrice: 6000,
  });
  expect(
    at(10, { items: [zeroCheck, zeroNext] }).buckets.consumable,
  ).toMatchObject({
    rawMinor: 200,
    sources: [{ id: "z1", sampleIds: [] }],
  });
  // Reverse refinement (removing a trailing annotation) keeps explicit reorder.
  const annotated = bottle("an0", 0, {
    name: "青禾清洁液 新版 500 mL",
    status: "finished",
    finishedDate: d(9),
    purchasePrice: 3000,
  });
  const simplified = bottle("an1", 10, {
    name: "青禾清洁液 0.5 L",
    reorderedFrom: "an0",
    purchasePrice: 6000,
  });
  expect(
    at(10, { items: [annotated, simplified] }).buckets.consumable,
  ).toMatchObject({
    rawMinor: 300,
    sources: [{ id: "an1", sampleIds: ["an0"] }],
  });
  // Qualitative quantity edits (non-count text) also block explicit reorder reuse.
  const largeQty = bottle("q0", 0, {
    name: "青禾清洁液",
    quantity: "大瓶",
    status: "finished",
    finishedDate: d(9),
    purchasePrice: 3000,
  });
  const smallQty = bottle("q1", 10, {
    name: "青禾清洁液",
    quantity: "小瓶",
    reorderedFrom: "q0",
    purchasePrice: 6000,
  });
  expect(
    at(10, { items: [largeQty, smallQty] }).buckets.consumable,
  ).toMatchObject({
    rawMinor: 200,
    sources: [{ id: "q1", sampleIds: [] }],
  });
});

it("keeps expired services and archived pools as zero evidence only for the matching base and observation", () => {
  const pool = {
    id: "p",
    ownerId: "self",
    status: "archived",
    baseCurrency: "CNY",
    startDate: d(0),
    asOfDate: d(30),
    through: d(30),
    mode: "closed",
    needsReview: false,
    overall: { days: 30, primaryConsumed: 5000 },
  } as const;
  const s = { ...fixed, items: [], pools: [pool] };
  expect(at(30, s).inactive).toEqual([
    { kind: "period", ownerId: "self", id: key },
    { kind: "pool", ownerId: "self", id: "p" },
  ]);
  expect(at(29, s).inactive).toEqual([]);
  expect(
    startupSummary(
      { asOfDate: d(30), ownerScope: "all", baseCurrency: "USD" },
      s,
    ).inactive,
  ).toEqual([]);
});
