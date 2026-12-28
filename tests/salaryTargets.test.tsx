// @vitest-environment jsdom
import { type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { it, expect, vi, afterEach } from "vitest";
import { SalaryTargets } from "../src/components/SalaryTargets";
import {
  earningsAt,
  type EarningsSchedule,
} from "../src/components/earningsClock";
import { startupSummary } from "../src/domain/startupSummary";
import { itemSchema } from "../src/domain/model";
import { plusDays } from "../src/domain/civil";

import {
  chargeSchema,
  postingSchema,
  periodKey,
} from "../src/domain/recurring";
import { cashFlowSchema } from "../src/domain/cashflow";
import { automaticId } from "../src/domain/settlement";
import type { PoolObservation } from "../src/domain/startupUsage";

const date = "2026-04-07";
function item(n: number, amount: number, patch = {}) {
  return itemSchema.parse({
    id: "i" + n,
    ownerId: "self",
    purchaseDate: plusDays(date, n),
    purchasePrice: amount,
    categoryId: "c",
    channel: "s",
    name: "A",
    status: "active",
    createdAt: 0,
    updatedAt: 0,
    currency: "CNY",
    baseCurrency: "CNY",
    fxRateToBase: "1",
    tags: [],
    itemKind: "instant",
    ...patch,
  });
}
function estimate(
  items = [item(-1, 18000), item(0, 18000)],
  ownerScope: "all" | { ownerId: string } = { ownerId: "self" },
) {
  return startupSummary(
    { asOfDate: date, ownerScope, baseCurrency: "CNY" },
    { items, charges: [], flows: [], postings: [] },
  );
}
function observation(
  calendar: EarningsSchedule["calendar"] = {},
  time = "18:00",
  net = 42680 * 22,
  day = date,
) {
  const schedule: EarningsSchedule = {
    calendar: { years: { 2026: { off: [], work: [] } }, ...calendar },
    net,
    shifts: [
      [32400, 43200],
      [46800, 64800],
    ],
  };
  return {
    schedule,
    frame: earningsAt(
      schedule,
      null,
      Date.parse(day + "T" + time + ":00+08:00"),
    ),
  };
}
const host = document.createElement("div");
let root = createRoot(host);
afterEach(() => {
  root.unmount();
  root = createRoot(host);
});
const bars = () =>
  Array.from(host.querySelectorAll("progress"), (bar) => bar.value);
function render(patch: Partial<ComponentProps<typeof SalaryTargets>> = {}) {
  const props = {
    salary: observation(),
    summary: estimate(),
    expanded: true,
    masked: false,
    onExpandedChange: vi.fn(),
    onEstimate: vi.fn(),
    onAttendance: vi.fn(),
    onConfigure: vi.fn(),
    ...patch,
  };
  flushSync(() => root.render(<SalaryTargets {...props} />));
  return props;
}
it("uses the personal estimate and a single live observation for both targets", () => {
  const props = render({ expanded: false });
  expect(bars()).toEqual([100]);
  expect(host.textContent).not.toContain("245.45");
  host.querySelector("button")!.click();
  expect(props.onEstimate).toHaveBeenCalledOnce();
  host.querySelector<HTMLButtonElement>("[aria-expanded]")!.click();
  expect(props.onExpandedChange).toHaveBeenCalledWith(true);
  render();
  expect(bars()).toEqual([100, 100]);
  expect(host.textContent).toContain("¥180.00 × 30 ÷ 22 ≈ ¥245.45");
  expect(host.textContent).toContain("预估余量 ¥246.80");
  expect(host.textContent).toContain("预估余量 ¥181.35");
  expect(host.textContent).toContain("实际结余请看账本");
});
it("replaces covered states on edit, hides all derived values and restores only current inputs", () => {
  render();
  const summary = estimate([item(-1, 50000), item(0, 50000)]);
  render({ summary, recalculated: true });
  expect(host.textContent).toContain("按新成本重算");
  expect(bars().every((n) => n < 100)).toBe(true);
  expect(host.textContent).toContain("今天工时不够");
  expect(host.textContent).toContain("还差 ¥73.20");
  expect(host.textContent).not.toMatch(/已覆盖|预估余量/);
  render({ masked: true });
  expect(host.innerHTML).toBe("");
  render();
  expect(bars()).toEqual([100, 100]);
  expect(host.querySelector("[aria-live]")).toBeNull();
});
it("uses the engine's lunch gap, seconds and actual makeup days", () => {
  const salary = observation(
    {
      overrides: { [date]: "work" },
      years: { 2026: { work: [date], off: [] } },
    },
    "12:30",
    40000 * 22,
  );
  expect(salary.frame.label).toContain("调休补班 · 午休中");
  render({ salary });
  expect(host.textContent).toContain("预计 13:36");
  expect(host.textContent).toContain("预计 14:54:33");
  render({ salary: observation({ overrides: { "2026-04-11": "work" } }) });
  expect(host.textContent).toContain("30 ÷ 23");
});
it("never divides by zero or duplicates a matching target", () => {
  render({ salary: observation({ weekdays: [] }) });
  expect(host.textContent).toContain("没有应出勤日，无法分摊");
  expect(bars()).toEqual([]);
  render({ salary: observation({ weekdays: [0, 1, 2, 3, 4, 5, 6] }) });
  expect(host.textContent).toContain("两道目标相同");
  expect(bars()).toHaveLength(1);
});
it.each(["leave", "paidLeave", "rest"] as const)(
  "suppresses progress for %s",
  (kind) => {
    render({ salary: observation({ overrides: { [date]: kind } }) });
    expect(host.textContent).toContain("今天不计回本");
    expect(bars()).toEqual([]);
  },
);
it("rejects wrong scope, stale day, missing salary and empty estimates", () => {
  render({ summary: estimate(undefined, "all") });
  expect(host.textContent).toContain("等待本人");
  render({ salary: observation({}, "09:00", 100000, plusDays(date, 1)) });
  expect(host.innerHTML).not.toContain("¥");
  render({ summary: estimate([]) });
  expect(host.textContent).toContain("暂无记录");
  const props = render({ salary: null });
  host.querySelector("button")!.click();
  expect(props.onConfigure).toHaveBeenCalledOnce();
});
it("keeps known zero and resale credits out of progress", () => {
  render({
    summary: estimate([
      item(0, 0, { isReceivedGift: true, itemKind: "durable" }),
    ]),
  });
  expect(host.textContent).toContain("今天无需覆盖");
  expect(bars()).toEqual([]);
  render({
    summary: estimate([
      item(-1460, 800000, {
        itemKind: "durable",
        status: "sold",
        soldDate: date,
        resalePrice: 200000,
      }),
    ]),
  });
  expect(host.textContent).toContain("净抵减，今天无需覆盖");
  expect(bars()).toEqual([]);
});
it("uses the cutoff across months and delegates the attendance drilldown", () => {
  const schedule = { ...observation().schedule, cutoff: 15 };
  const props = render({
    salary: {
      schedule,
      frame: earningsAt(schedule, null, observation().frame.now),
    },
  });
  expect(host.textContent).toContain("2026-03-16 至 2026-04-15");
  expect(host.textContent).toContain("31 ÷ 23");
  host.querySelector<HTMLButtonElement>("button:last-child")!.click();
  expect(props.onAttendance).toHaveBeenCalledOnce();
});
it("does not show a foreign estimate or another person's target", () => {
  render({
    summary: startupSummary(
      { asOfDate: date, ownerScope: { ownerId: "self" }, baseCurrency: "USD" },
      { items: [], charges: [], flows: [], postings: [] },
    ),
  });
  expect(host.textContent).toContain("缺少同币种估算");
  render({
    summary: estimate(
      [
        item(0, 18000, { ownerId: "other" }),
        item(-1, 18000, { ownerId: "other" }),
      ],
      { ownerId: "other" },
    ),
  });
  expect(host.textContent).toContain("等待本人");
  expect(bars()).toEqual([]);
});

const pool: PoolObservation = {
  id: "card",
  ownerId: "self",
  startDate: plusDays(date, -10),
  status: "active",
  baseCurrency: "CNY",
  asOfDate: date,
  through: date,
  mode: "pending",
  needsReview: false,
  overall: null,
};
function mixed(pools: PoolObservation[], withCosts = true) {
  const payment = {
    currency: "CNY",
    shareBps: 10000,
    amountMinor: 1000,
  } as const;
  const key = periodKey("charge", "rent", date);
  const rent = chargeSchema.parse({
    ...payment,
    id: "rent",
    name: "日租",
    ownerId: "self",
    firstDue: date,
    unit: "days",
    step: 1,
    autoPost: true,
    active: true,
    skip: [],
  });
  const post = postingSchema.parse({
    ...payment,
    kind: "charge",
    sourceId: "rent",
    date,
    end: plusDays(date, 1),
    amount: 1000,
    periodKey: key,
    skipped: false,
    fx: {
      baseCurrency: "CNY",
      fxRateToBase: "1",
      source: "s",
      date,
      manual: true,
    },
  });
  const flow = cashFlowSchema.parse({
    currency: "CNY",
    shareBps: 10000,
    ownerId: "self",
    baseCurrency: "CNY",
    fxRateToBase: "1",
    tags: [],
    id: automaticId(key),
    periodKey: key,
    date,
    amountCents: 1000,
    direction: "living",
    category: "recurring",
  });
  return startupSummary(
    { asOfDate: date, ownerScope: { ownerId: "self" }, baseCurrency: "CNY" },
    {
      pools,
      items: withCosts
        ? [item(0, 3990, { itemKind: "consumable", name: "洗发水" })]
        : [],
      charges: withCosts ? [rent] : [],
      postings: withCosts ? [post] : [],
      flows: withCosts ? [flow] : [],
    },
  );
}
it("counts first use and rent while a pool is pending, then updates without remount", () => {
  const summary = mixed([pool]);
  expect(summary.buckets.fixed.displayMinor).toBe(1000);
  expect(summary.buckets.consumable.displayMinor).toBe(133);
  expect(summary.displayMinor).toBe(1133);
  render({ summary, salary: observation({}, "09:00") });
  expect(host.textContent).toContain("¥11.33 × 30 ÷ 22 ≈ ¥15.45");
  expect(host.textContent).toContain("仅按已知和估算部分");
  expect(host.textContent).toContain("储值卡待估");
  expect(host.textContent).toContain("首次估算");
  expect(host.textContent?.match(/预计 /g)).toHaveLength(2);
  expect(bars()).toEqual([0, 0]);
  render({ summary });
  expect(bars()).toEqual([100, 100]);
  expect(host.textContent?.match(/估算部分达标时间/g)).toHaveLength(2);
  expect(host.textContent).not.toContain("已覆盖于");
  render({ summary: mixed([]) });
  expect(host.textContent).not.toContain("储值卡待估");
  expect(host.textContent).toContain("¥11.33");
  render({
    summary: mixed([
      {
        ...pool,
        mode: "checkpoint",
        overall: { days: 10, primaryConsumed: 1000 },
      },
    ]),
  });
  expect(host.textContent).not.toContain("储值卡待估");
  expect(host.textContent).toContain("¥12.33 × 30 ÷ 22 ≈ ¥16.81");
});
it("does not infer zero from a pending pool alone", () => {
  render({ summary: mixed([pool], false) });
  expect(host.textContent).toContain("储值卡待估");
  expect(host.textContent).not.toMatch(/无需覆盖|¥|暂无记录/);
  expect(bars()).toEqual([]);
});
it("uses a single day of spending despite the history warning", () => {
  render({ summary: estimate([item(0, 18000)]) });
  expect(host.textContent).toContain("¥180.00");
  expect(host.textContent).toContain("仅按已知和估算部分");
  expect(bars()).toEqual([100, 100]);
});
it("keeps the daily line when the attendance period is unconfirmed", () => {
  const day = "2028-04-07";
  const summary = startupSummary(
    { asOfDate: day, ownerScope: { ownerId: "self" }, baseCurrency: "CNY" },
    {
      items: [item(0, 3990, { purchaseDate: day, itemKind: "consumable" })],
      flows: [],
      charges: [],
      postings: [],
    },
  );
  const salary = observation({}, "09:00", 100000, day);
  expect(salary.frame.live.known).toBe(false);
  render({ summary, salary });
  expect(host.textContent).toContain("本人今日估算 ¥1.33");
  expect(host.textContent).toContain("分摊待估");
  expect(bars()).toEqual([0]);
  expect(host.textContent).toContain("预计");
});
