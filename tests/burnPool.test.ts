import { expect, it, vi } from "vitest";
import * as fx from "../src/domain/currency";
import {
  analyzePool,
  burnPoolSchema,
  type BurnPool,
} from "../src/domain/burnPool";

const start = "2024-02-28",
  next = "2024-03-01";
const pool: BurnPool = {
  id: "p",
  name: "地铁",
  categoryId: "travel",
  ownerId: "me",
  status: "active",
  currency: "CNY",
  baseCurrency: "CNY",
  startDate: start,
  topUps: [],
  checkpoints: [],
};
function top(sequence: number, amount: number, date = next) {
  return {
    id: "t" + date + sequence,
    date,
    sequence,
    amount,
    currency: "CNY" as const,
    lockedRate: "1",
    primaryAmountCents: amount,
  };
}
function check(sequence: number, balance: number, date = next) {
  return {
    id: "c" + date + sequence,
    date,
    sequence,
    balance,
    primaryAmountCents: balance,
  };
}

it("orders both streams together and keeps later same-day credit out of both burn windows", () => {
  const input = {
    ...pool,
    topUps: [top(4, 300), top(1, 1000), top(3, 200)],
    checkpoints: [check(5, 700), check(2, 800)],
  };
  const before = analyzePool(input);
  expect(before).toMatchObject({
    mode: "checkpoint",
    overall: { consumed: 800, days: 2, daily: 400 },
    recent: null,
    trend: null,
    available: 700,
    remainingDays: 1,
    depletionDate: "2024-03-02",
  });
  const after = analyzePool({
    ...input,
    topUps: [top(6, 50000), ...input.topUps],
  });
  expect(after).toEqual({
    ...before,
    available: 50700,
    availablePrimary: 50700,
    estimatedBalance: 50700,
    remainingDays: 126,
    depletionDate: "2024-07-05",
  });
  expect(input.checkpoints[0].sequence).toBe(5);
});

it("waits for a closed cycle or checkpoint, even after a large first credit", () => {
  for (const topUps of [[], [top(1, 50000)]])
    expect(analyzePool({ ...pool, topUps })).toMatchObject({
      mode: "pending",
      overall: null,
      recent: null,
      remainingDays: null,
      depletionDate: null,
    });
});

it("excludes opening credit and the newest refill from irregular closed cycles", () => {
  const result = analyzePool({
    ...pool,
    opening: { balance: 900, primaryAmountCents: 900 },
    topUps: [top(1, 50000, "2024-03-09"), top(1, 3000, start), top(1, 2000)],
  });
  expect(result).toMatchObject({
    mode: "closed",
    overall: { consumed: 5000, primaryConsumed: 5000, days: 10, daily: 500 },
    available: 50000,
    remainingDays: 100,
    depletionDate: "2024-06-17",
  });
});

it("requires a cross-day refill cycle but accepts an explicit same-day balance", () => {
  const topUps = [top(2, 50000), top(1, 100)];
  expect(analyzePool({ ...pool, topUps })).toMatchObject({
    mode: "pending",
    overall: null,
    remainingDays: null,
  });
  expect(
    analyzePool({
      ...pool,
      startDate: next,
      topUps,
      checkpoints: [check(3, 0)],
    }),
  ).toMatchObject({
    overall: { days: 1, daily: 50100 },
    remainingDays: 0,
    depletionDate: next,
  });
});

it("anchors consumption to the checkpoint and new runway to the later refill", () => {
  const opening = { balance: 1000, primaryAmountCents: 1000 };
  expect(
    analyzePool({
      ...pool,
      opening,
      checkpoints: [check(1, 800)],
      topUps: [top(1, 200, "2024-03-10")],
    }),
  ).toMatchObject({
    overall: { days: 2, daily: 100 },
    available: 1000,
    estimatedBalance: 200,
    remainingDays: 2,
    depletionDate: "2024-03-12",
  });
});

it("uses only the last two snapshots for slowdown and distinguishes zero burn", () => {
  const input = {
    ...pool,
    topUps: [top(1, 1000, start)],
    checkpoints: [check(2, 900, start), check(1, 400)],
  };
  expect(
    analyzePool({
      ...input,
      checkpoints: [...input.checkpoints, check(1, 300, "2024-03-03")],
    }),
  ).toMatchObject({
    recent: { days: 2, daily: 50 },
    trend: "slower",
    remainingDays: 6,
  });
  expect(
    analyzePool({
      ...input,
      checkpoints: [...input.checkpoints, check(1, 400, "2024-03-03")],
    }),
  ).toMatchObject({
    recent: { daily: 0 },
    needsReview: false,
    remainingDays: null,
  });
});

it("keeps exact ratios even when the daily display rounds to zero", () => {
  expect(
    analyzePool({
      ...pool,
      topUps: [top(1, 1, start), top(1, 2, "2024-03-02")],
    }),
  ).toMatchObject({
    overall: { daily: 0 },
    remainingDays: 6,
    depletionDate: "2024-03-08",
  });
});

it("uses independent locked primary amounts and native runway for USD", () => {
  const input: BurnPool = {
    ...pool,
    currency: "USD",
    topUps: [
      {
        ...top(1, 100, start),
        currency: "USD",
        lockedRate: "7.125",
        primaryAmountCents: 713,
        accountId: "a",
        potId: "b",
        note: "API",
      },
      {
        ...top(1, 200),
        currency: "USD",
        lockedRate: "7.5",
        primaryAmountCents: 1500,
        accountId: "c",
      },
    ],
  };
  expect(analyzePool(input)).toMatchObject({
    overall: { primaryDaily: 357 },
    remainingDays: 4,
  });
  expect(
    analyzePool({
      ...input,
      checkpoints: [{ ...check(2, 200), primaryAmountCents: 1400 }],
    }),
  ).toMatchObject({
    overall: { consumed: 100, primaryConsumed: 813, primaryDaily: 407 },
    remainingDays: 4,
  });
});

it("clamps impossible overall or interval amounts and flags reconciliation", () => {
  expect(analyzePool({ ...pool, checkpoints: [check(1, 50)] })).toMatchObject({
    needsReview: true,
    overall: { daily: 0, primaryDaily: 0 },
    remainingDays: null,
  });
  expect(
    analyzePool({
      ...pool,
      topUps: [top(1, 1000, start)],
      checkpoints: [check(2, 100, start), check(1, 200)],
    }),
  ).toMatchObject({
    needsReview: true,
    overall: { consumed: 800 },
    recent: { consumed: 0 },
    trend: null,
    remainingDays: null,
  });
});

it("keeps archived history without a live prediction", () => {
  expect(
    analyzePool({
      ...pool,
      status: "archived",
      topUps: [top(1, 100, start), top(1, 100)],
    }),
  ).toMatchObject({ overall: { daily: 50 }, remainingDays: null });
});

it.each([
  { topUps: [top(1, 10)], checkpoints: [check(1, 10)] },
  { topUps: [top(1, 10), { ...top(1, 10, start), id: top(1, 10).id }] },
  { topUps: [top(1, 0)] },
  { topUps: [top(1, -1)] },
  { topUps: [top(1, 0.1)] },
  { topUps: [top(1, 10, "2024-02-27")] },
  { checkpoints: [check(1, 0, "2024-02-30")] },
  { checkpoints: [check(1, -1)] },
  { opening: { balance: 1, primaryAmountCents: 2 } },
  { topUps: [{ ...top(1, 10), lockedRate: "2", primaryAmountCents: 20 }] },
  { topUps: [{ ...top(1, 10), primaryAmountCents: 20 }] },
  { topUps: [{ ...top(1, 10), currency: "USD" as const }] },
  { topUps: [top(1, Number.MAX_SAFE_INTEGER), top(2, 1)] },
])("rejects ambiguous, invalid or unsafe input %#", (patch) => {
  expect(() => analyzePool({ ...pool, ...patch })).toThrow();
});

it("reports an unchanged pace across equal intervals", () => {
  expect(
    analyzePool({
      ...pool,
      topUps: [top(1, 300, start)],
      checkpoints: [check(1, 200, "2024-02-29"), check(1, 100)],
    }),
  ).toMatchObject({ trend: "steady", remainingDays: 1 });
});

it("does not emit invalid ISO dates or unsafe day counts", () => {
  const project = (amount: number) =>
    analyzePool({ ...pool, topUps: [top(1, 1, start), top(1, amount)] });
  expect(project(2000000)).toMatchObject({
    remainingDays: 4000000,
    depletionDate: null,
  });
  expect(project(Number.MAX_SAFE_INTEGER - 1)).toMatchObject({
    remainingDays: null,
    depletionDate: null,
  });
});

it("rejects residual primary credit on a zero USD balance and overflowing conversions at parse time", () => {
  expect(
    burnPoolSchema.safeParse({
      ...pool,
      currency: "USD",
      opening: { balance: 0, primaryAmountCents: 1 },
    }).success,
  ).toBe(false);
  expect(
    burnPoolSchema.safeParse({
      ...pool,
      currency: "USD",
      topUps: [
        {
          ...top(1, Number.MAX_SAFE_INTEGER),
          currency: "USD",
          lockedRate: "7",
        },
      ],
    }).success,
  ).toBe(false);
});

it("does not hide unexpected conversion failures as invalid user data", () => {
  const failure = new Error("unexpected conversion failure");
  const conversion = vi.spyOn(fx, "convert").mockImplementationOnce(() => {
    throw failure;
  });
  try {
    expect(() =>
      burnPoolSchema.safeParse({ ...pool, topUps: [top(1, 10)] }),
    ).toThrow(failure);
  } finally {
    conversion.mockRestore();
  }
});
