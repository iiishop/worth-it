import { cost } from "../src/domain/cost";
import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { item } from "./item";
import { milestone } from "../src/domain/milestone";
import { MilestoneProgress } from "../src/components/MilestoneProgress";
import type { ItemRecord } from "../src/domain/model";

const today = "2024-03-01"; // two days, including leap day
const active = { ...item, status: "active" as const };
const sold = { ...item, status: "sold" as const, soldDate: today };
const render = (value: ItemRecord, digits: 0 | 2 = 2) =>
  renderToStaticMarkup(
    <MilestoneProgress
      item={value}
      today={today}
      currencySymbol="¥"
      fractionDigits={digits}
    />,
  );
it("chooses a strictly lower target before rounding, including the leap day", () => {
  expect(milestone(active, today)).toMatchObject({
    nextTargetCents: 50,
    requiredDays: 3,
    daysRemaining: 1,
    estimatedDate: "2024-03-02",
    badgeCents: 100,
    targetResaleCents: 1,
    progress: 0.99,
  });
  expect(milestone({ ...active, purchasePrice: 100 }, today)).toMatchObject({
    nextTargetCents: 10,
    progress: 0,
    badgeCents: 50,
  });
  expect(
    milestone({ ...active, purchasePrice: 201 }, "2024-02-28"),
  ).toMatchObject({ estimatedDate: "2024-03-01", daysRemaining: 2 });
  expect(milestone({ ...active, purchasePrice: 20001 }, today)).toMatchObject({
    nextTargetCents: 10000,
    badgeCents: null,
  });
  expect(
    milestone({ ...active, purchasePrice: Number.MAX_SAFE_INTEGER }, today),
  ).toMatchObject({ requiredDays: 900719925475, estimatedDate: null });
});
it("distinguishes equality, sub-cent values, gifts, future purchases and retired goods", () => {
  expect(render({ ...active, purchasePrice: 2 })).toContain("已达成 ¥0.01/天");
  expect(render({ ...active, purchasePrice: 1 })).toContain("极致性价比");
  expect(render({ ...active, purchasePrice: 0 })).toBe("");
  expect(render({ ...active, purchaseDate: "2024-04-01" })).toBe("");
  expect(render({ ...active, status: "retired", retiredDate: today })).toBe("");
  expect(render({ ...active, purchasePrice: 201 }, 0)).toContain("¥100/天");
});
it("compares the minimum resale with the quote without changing the purchase target", () => {
  expect(milestone({ ...active, currentPrice: 21 }, today)).toMatchObject({
    targetResaleCents: 1,
    resaleGapCents: -20,
    depreciation: {
      net: 80,
      daily: 40,
      badgeCents: 50,
      nextTargetCents: 10,
      daysRemaining: 6,
    },
  });
  expect(render({ ...active, currentPrice: 21 })).toContain("高出 ¥0.20");
  expect(render({ ...active, currentPrice: 0 })).toContain("还差 ¥0.01");
  expect(render({ ...active, currentPrice: 1 })).toContain("正好达标");
  expect(render(active)).toContain("今日卖出 ≥ ¥0.01");
  expect(render({ ...active, currentPrice: 100 })).toContain("极致性价比");
  for (const currentPrice of [101, 102]) {
    expect(milestone({ ...active, currentPrice }, today)).toMatchObject({
      depreciation: { status: "already_profitable" },
    });
    expect(render({ ...active, currentPrice })).toContain("提前回本");
  }
});
it("freezes settlement on sale day and distinguishes missing, zero, equal and excess resale", () => {
  expect(milestone({ ...sold, resalePrice: 21 }, "2026-02-01")).toMatchObject({
    days: 2,
    net: 80,
    daily: 40,
    badgeCents: 50,
  });
  expect(render(sold)).toContain("未记录");
  expect(render({ ...sold, resalePrice: 0 })).toContain("回血 ¥0.00");
  expect(render({ ...sold, resalePrice: 101 })).toContain("持平");
  expect(render({ ...sold, resalePrice: 111 })).toContain("净赚 ¥0.10");
});
it("uses the default precision and omits unavailable badges before the first tier", () => {
  expect(
    render({ ...sold, purchasePrice: 20001, resalePrice: 0 }),
  ).not.toContain("已达成");
  expect(
    renderToStaticMarkup(
      <MilestoneProgress item={active} today={today} currencySymbol="¥" />,
    ),
  ).toContain("¥0.50/天");
});
it.each([10000, 5000, 2000, 1000, 500, 300, 200, 100, 50, 10, 1])(
  "needs exactly one cent more than the %i tier",
  (target) => {
    expect(
      milestone({ ...active, purchasePrice: 2 * target + 1 }, today),
    ).toMatchObject({
      nextTargetCents: target,
      targetResaleCents: 1,
      daysRemaining: 1,
    });
  },
);
it("excludes received gifts and non-durable kinds independently of the amount", () => {
  for (const value of [
    { ...active, itemKind: "consumable" as const },
    { ...active, itemKind: "instant" as const },
    { ...active, isReceivedGift: true },
  ])
    expect(render(value)).toBe("");
});

it("uses elapsed calendar days for both purchase and depreciation countdowns", () => {
  const row = { ...active, purchasePrice: 201, currentPrice: 100 };
  for (const [date, daysRemaining] of [
    ["2024-02-28", 2],
    ["2024-02-29", 1],
  ] as const) {
    const result = milestone(row, date);
    if (
      result?.kind !== "active" ||
      result.status !== "tracking" ||
      !result.estimatedDate
    )
      throw Error("expected a target");
    const reached = cost(row, result.estimatedDate);
    expect(reached.net).toBeLessThanOrEqual(
      reached.days * result.nextTargetCents,
    );
    expect(result).toMatchObject({
      days: 1,
      daysRemaining,
      estimatedDate: "2024-03-01",
      depreciation: { daysRemaining, nextTargetCents: 100 },
    });
  }
});

it("keeps resale in its own unit and compares quotes against converted net in yen", () => {
  const foreign = {
    ...active,
    baseCurrency: "JPY" as const,
    currency: "USD" as const,
    fxRateToBase: "150",
    purchasePrice: 200,
  };
  expect(
    renderToStaticMarkup(
      <MilestoneProgress
        item={{ ...foreign, currentPrice: 100 }}
        today={today}
        currencySymbol="¥"
      />,
    ),
  ).toContain("净成本 JPY 150 · JPY 75/天");
  expect(
    renderToStaticMarkup(
      <MilestoneProgress
        item={{
          ...foreign,
          status: "sold",
          soldDate: today,
          resalePrice: 100,
          resaleCurrency: "EUR",
          resaleFxRateToBase: 160,
        }}
        today={today}
        currencySymbol="¥"
      />,
    ),
  ).toContain("回血 EUR 1.00 · 定格 JPY 70/天");
});

it("inherits the purchase currency when the resale unit is unset", () => {
  expect(
    render({
      ...sold,
      currency: "USD",
      fxRateToBase: "7",
      resaleCurrency: undefined,
      resalePrice: 100,
    }),
  ).toContain("回血 USD 1.00");
});

it("renders pending, recovery, and frozen fractional usage without a false completion date", () => {
  const paused = {
    ...active,
    infrequentPeriods: [
      {
        id: "p",
        startDate: item.purchaseDate,
        endDate: null,
        mode: "pause" as const,
      },
    ],
  };
  expect(render({ ...paused, currentPrice: 50 })).toContain(
    "恢复常用后还需 1 天",
  );
  expect(render({ ...paused, currentPrice: 50 })).toContain("待计算");
  const log = {
    ...paused,
    infrequentPeriods: [
      { ...paused.infrequentPeriods[0], mode: "log" as const, scaleDays: 1 },
    ],
  };
  expect(
    render({ ...log, status: "sold", soldDate: today, resalePrice: 1 }),
  ).toContain("定格 ¥0.91/天");
  expect(
    render({ ...log, purchasePrice: 1000000, currentPrice: 10 }),
  ).toContain("恢复常用后还需");
});
