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
import { LiveEarningsHero } from "../src/components/LiveEarningsHero";
import { schedule as shiftTimes } from "../src/pages/pay/plan";
import { Display } from "../src/components/Parts";
import { pulse } from "../src/services/haptics";
import { salaryEstimate } from "../src/pages/pay/Today";
import { startupReader } from "../src/pages/startup";
import type { Snapshot } from "../src/pages/Home";
import { itemSchema, settingsSchema } from "../src/domain/model";
import { plusDays } from "../src/domain/civil";

import {
  chargeSchema,
  postingSchema,
  periodKey,
} from "../src/domain/recurring";
import { cashFlowSchema } from "../src/domain/cashflow";
import { automaticId } from "../src/domain/settlement";
import type { BurnPool } from "../src/domain/burnPool";

vi.mock("../src/services/haptics", () => ({ pulse: vi.fn() }));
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
  vi.useRealTimers();
  vi.clearAllMocks();
  root = createRoot(host);
});
const bars = () =>
  Array.from(host.querySelectorAll("progress"), (bar) => bar.value);
function render(patch: Partial<ComponentProps<typeof SalaryTargets>> = {}) {
  const props = {
    salary: observation(),
    summary: estimate(),
    expanded: true,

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
  expect(bars()).toEqual([100, 100]);
  expect(host.textContent).toContain("含休息日的工作日目标 ¥245.45");
  expect(host.textContent).toContain("预估余量 ¥181.35");
  expect(host.textContent).not.toContain("× 30 ÷ 22");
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
it("replaces covered states on edit, clears stale values and restores only current inputs", () => {
  render();
  const summary = estimate([item(-1, 50000), item(0, 50000)]);
  render({ summary, recalculated: true });
  expect(host.textContent).toContain("按新成本重算");
  expect(bars().every((n) => n < 100)).toBe(true);
  expect(host.textContent).toContain("今天工时不够");
  expect(host.textContent).toContain("还差 ¥73.20");
  expect(host.textContent).not.toMatch(/已覆盖|预估余量/);
  render({ summary: null });
  expect(host.innerHTML).not.toMatch(/¥|progress|预估余量/);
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
  expect(host.textContent).toContain("今天无需回本");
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

const pool: BurnPool = {
  name: "合成储值卡",
  categoryId: "c",
  currency: "CNY",
  id: "card",
  ownerId: "self",
  startDate: plusDays(date, -10),
  status: "active",
  baseCurrency: "CNY",
  topUps: [
    {
      id: "first",
      date: plusDays(date, -10),
      sequence: 1,
      amount: 5000,
      primaryAmountCents: 5000,
      currency: "CNY",
      lockedRate: "1",
    },
  ],
  checkpoints: [],
};
function mixed(burnPools: BurnPool[], withCosts = true) {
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
      burnPools,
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
        checkpoints: [
          {
            id: "balance",
            date,
            sequence: 2,
            balance: 4000,
            primaryAmountCents: 4000,
          },
        ],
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

it("uses one salary clock for an afternoon purchase, undo, remount and day rollover", () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse(date + "T14:29:59+08:00"));
  const schedule = observation({}, "09:00", 32000 * 22).schedule;
  const base = [item(-1, 18000), item(0, 18000)];
  const pc = item(0, 1000000, { id: "pc", name: "电脑", itemKind: "durable" });
  function draw(items = base) {
    const summary = estimate(items);
    const targets = {
      summary,
      expanded: true,
      onEstimate: vi.fn(),
      onAttendance: vi.fn(),
      onExpandedChange: vi.fn(),
    };
    flushSync(() =>
      root.render(
        <LiveEarningsHero
          schedule={schedule}
          cost={summary.displayMinor}
          onConfigure={vi.fn()}
          targets={targets}
        />,
      ),
    );
  }
  draw();
  expect(host.textContent).toContain("预计 14:30");
  flushSync(() => vi.advanceTimersByTime(1000));
  expect(bars()[0]).toBe(100);
  expect(pulse).toHaveBeenCalledWith("Success", "earnings");
  draw([...base, pc]);
  expect(host.textContent).toContain("还差 ¥18.97");
  expect(host.textContent).toContain("按新成本重算");
  expect(bars()[0]).toBeLessThan(100);
  draw();
  expect(bars()[0]).toBe(100);
  flushSync(() => root.render(null));
  draw();
  expect(host.querySelector("[role=status]")?.textContent).toBe("");
  vi.setSystemTime(Date.parse(date + "T23:59:59+08:00"));
  flushSync(() => vi.advanceTimersByTime(1000));
  expect(host.textContent).toContain("等待本人今日估算");
  expect(bars()).toEqual([]);
  expect(pulse).toHaveBeenCalledTimes(1);
});
it("does not count weekend rest or celebrate paid leave while earnings continue", () => {
  const weekend = "2026-04-11";
  const summary = startupSummary(
    { asOfDate: weekend, ownerScope: { ownerId: "self" }, baseCurrency: "CNY" },
    { items: [item(0, 18000)], flows: [], postings: [], charges: [] },
  );
  render({ summary, salary: observation({}, "12:00", 100000, weekend) });
  expect(host.textContent).toContain("今天休息");
  expect(bars()).toEqual([]);
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse(date + "T14:29:59+08:00"));
  const schedule = observation(
    { overrides: { [date]: "paidLeave" } },
    "09:00",
    32000 * 22,
  ).schedule;
  const targets = {
    summary: estimate(),
    expanded: true,
    onEstimate: vi.fn(),
    onAttendance: vi.fn(),
    onExpandedChange: vi.fn(),
  };
  flushSync(() =>
    root.render(
      <LiveEarningsHero
        schedule={schedule}
        cost={18000}
        onConfigure={vi.fn()}
        targets={targets}
      />,
    ),
  );
  flushSync(() => vi.advanceTimersByTime(1000));
  expect(host.textContent).toContain("04-07 带薪休假");
  expect(host.textContent).toContain("21 个应出勤日");
  expect(bars()).toEqual([]);
  expect(pulse).not.toHaveBeenCalled();
});
it("uses the same salary conversion for both lines and drops unavailable FX", () => {
  const data: Snapshot = {
    items: [
      item(-1, 1800, { baseCurrency: "USD", currency: "USD" }),
      item(0, 1800, { baseCurrency: "USD", currency: "USD" }),
    ],
    settings: settingsSchema.parse({
      baseCurrency: "USD",
      currencySymbol: "¥",
      hapticsEnabled: false,
    }),
    cache: [
      {
        currency: "CNY",
        baseCurrency: "USD",
        date,
        checkedOn: date,
        rateToBase: "0.1",
      },
    ],
    holdings: [],
    charges: [],
    postings: [],
    owners: [],
    categories: [],
    flows: [],
  };
  const schedule = observation().schedule;
  vi.useFakeTimers();
  vi.setSystemTime(observation().frame.now);
  function draw(data: Snapshot) {
    const { cost, summary } = salaryEstimate(data, startupReader(data, date));
    const targets = {
      summary,
      expanded: true,
      onEstimate: vi.fn(),
      onAttendance: vi.fn(),
      onExpandedChange: vi.fn(),
    };
    flushSync(() =>
      root.render(
        <Display.Provider
          value={{
            baseCurrency: "USD",
            currencySymbol: "¥",
            owners: [],
            categories: [],
          }}
        >
          <LiveEarningsHero
            schedule={schedule}
            cost={cost}
            onConfigure={vi.fn()}
            targets={targets}
          />
        </Display.Provider>,
      ),
    );
  }
  draw(data);
  expect(host.textContent).toContain("¥180.00 × 30 ÷ 22 ≈ ¥245.45");
  draw({ ...data, cache: [] });
  expect(host.textContent).toContain("缺人民币汇率");
  expect(bars()).toEqual([]);
});

function nightShift(
  day: string,
  time: string,
  calendar: EarningsSchedule["calendar"] = {},
  dailyCost = 10000,
  pause?: [string, string],
  net = 880000,
) {
  const plan: EarningsSchedule = {
    net,
    calendar: { years: { 2026: { off: [], work: [] } }, ...calendar },
    shifts: shiftTimes("22:00", "06:00", pause),
  };
  const summary = startupSummary(
    { asOfDate: day, ownerScope: { ownerId: "self" }, baseCurrency: "CNY" },
    {
      items: [-1, 0].map((offset) =>
        item(offset, dailyCost, { purchaseDate: plusDays(day, offset) }),
      ),
      flows: [],
      postings: [],
      charges: [],
    },
  );
  const targets = {
    summary,
    expanded: true,
    onEstimate: vi.fn(),
    onAttendance: vi.fn(),
    onExpandedChange: vi.fn(),
  };
  const now = Date.parse(day + "T" + time + "+08:00");
  vi.useFakeTimers();
  vi.setSystemTime(now);
  flushSync(() =>
    root.render(
      <LiveEarningsHero
        schedule={plan}
        cost={summary.displayMinor}
        targets={targets}
        onConfigure={vi.fn()}
      />,
    ),
  );
  return earningsAt(plan, summary.displayMinor, now);
}

it("keeps Friday's overnight work on the Saturday daily line only", () => {
  const frame = nightShift("2026-04-11", "03:00:00");
  expect(frame.live.parts).toEqual([[0, 21600]]);
  expect(frame.live.today).toBe(15000);
  expect(frame.breakEvenTime).toBe("02:00");
  expect(host.textContent).toContain("工作中");
  expect(host.textContent).not.toMatch(
    /今天休息|不计回本|含休息日的工作日目标/,
  );
  expect(host.textContent).toContain("预估余量 ¥50.00 · 已覆盖于 02:00");
  expect(bars()).toEqual([100]);
  expect(host.querySelector("[aria-expanded]")).toBeNull();
  expect(pulse).not.toHaveBeenCalled();
});
it("celebrates the real overnight crossing once and never on reopen", () => {
  nightShift("2026-04-11", "01:59:59");
  flushSync(() => vi.advanceTimersByTime(1000));
  expect(pulse).toHaveBeenCalledWith("Success", "earnings");
  expect(host.querySelector("[role=status]")?.textContent).toBe(
    "02:00 已覆盖今日成本",
  );
  flushSync(() => root.render(null));
  nightShift("2026-04-11", "02:00:01");
  expect(host.querySelector("[role=status]")?.textContent).toBe("");
  expect(pulse).toHaveBeenCalledTimes(1);
});
it("keeps both lines on the scheduled night and neither on a full rest day", () => {
  nightShift("2026-04-10", "23:00:00");
  expect(bars()).toHaveLength(2);
  expect(host.textContent).toContain("已覆盖于 02:00");
  const sunday = nightShift("2026-04-12", "03:00:00");
  expect(sunday.live.today).toBe(0);
  expect(host.textContent).toContain("今天休息");
  expect(bars()).toEqual([]);
});
it("does not treat overnight paid leave as work", () => {
  const frame = nightShift("2026-04-11", "01:59:59", {
    overrides: { "2026-04-10": "paidLeave" },
  });
  expect(frame.live.parts).toEqual([[0, 21600]]);
  flushSync(() => vi.advanceTimersByTime(1000));
  expect(bars()).toEqual([]);
  expect(pulse).not.toHaveBeenCalled();
});

it("retains the morning work result when the evening shift is paid leave", () => {
  const day = "2026-04-10";
  const calendar = { overrides: { [day]: "paidLeave" } } as const;
  const frame = nightShift(day, "03:00:00", calendar);
  expect(frame.live.today).toBe(15000);
  expect(frame.label).toBe("工作中");
  expect(host.textContent).toContain("预估余量 ¥50.00 · 已覆盖于 02:00");
  expect(bars()).toEqual([100]);
  expect(host.querySelector("[aria-expanded]")).toBeNull();
  vi.setSystemTime(Date.parse(day + "T21:59:59+08:00"));
  flushSync(() => vi.advanceTimersByTime(1000));
  expect(host.querySelector(".earnings-meta")?.textContent).toContain(
    "带薪休假",
  );
  expect(host.querySelector(".earnings")?.getAttribute("data-working")).toBe(
    "false",
  );
  expect(bars()).toEqual([100]);
});
it("does not celebrate a paid crossing before the real evening shift", () => {
  const day = "2026-04-10";
  const calendar = { overrides: { "2026-04-09": "paidLeave" } } as const;
  const frame = nightShift(day, "01:59:59", calendar);
  expect(frame.label).toBe("带薪休假");
  expect(frame.working).toBe(false);
  flushSync(() => vi.advanceTimersByTime(1000));
  expect(pulse).not.toHaveBeenCalled();
  expect(host.querySelector("[role=status]")?.textContent).toBe("");
  expect(host.textContent).not.toMatch(/工作中|已覆盖于/);
  expect(host.textContent).toContain("02:00（含带薪休假计薪）");
  vi.setSystemTime(Date.parse(day + "T21:59:59+08:00"));
  flushSync(() => vi.advanceTimersByTime(1000));
  expect(host.querySelector(".earnings-meta")?.textContent).toContain("工作中");
  expect(host.querySelector(".earnings")?.getAttribute("data-working")).toBe(
    "true",
  );
  expect(bars()).toHaveLength(2);
  expect(pulse).not.toHaveBeenCalled();
});
it("attributes a crossing at exactly 06:00 to the segment ending then", () => {
  const day = "2026-04-10";
  for (const leave of ["2026-04-09", day]) {
    const frame = nightShift(
      day,
      "05:59:59",
      { overrides: { [leave]: "paidLeave" } },
      30000,
    );
    expect(frame.breakEvenTime).toBe("06:00");
    flushSync(() => vi.advanceTimersByTime(1000));
    expect(pulse).toHaveBeenCalledTimes(leave === day ? 1 : 0);
    flushSync(() => root.render(null));
  }
});
it("keeps overnight work and paid leave attribution after an in-shift midnight break", () => {
  const prev = "2026-04-16";
  const day = "2026-04-17";
  const pause: [string, string] = ["01:00", "01:30"];

  // Thu work + Fri paidLeave: post-break morning stays work, crosses at 02:22:30.
  const workBreak = nightShift(
    day,
    "01:15:00",
    { overrides: { [day]: "paidLeave" } },
    10000,
    pause,
  );
  expect(workBreak.label).toBe("休息中 · 01:30 继续");
  flushSync(() => root.render(null));

  const workMorning = nightShift(
    day,
    "03:00:00",
    { overrides: { [day]: "paidLeave" } },
    10000,
    pause,
  );
  expect(workMorning.working).toBe(true);
  expect(workMorning.label).toBe("工作中");
  expect(workMorning.breakEvenTime).toBe("02:22:30");
  expect(host.textContent).toContain("已覆盖于 02:22:30");
  expect(bars()).toEqual([100]);
  expect(host.querySelector("[aria-expanded]")).toBeNull();
  flushSync(() => root.render(null));

  // Reverse: Thu paidLeave + Fri work: post-break morning stays paidLeave with no pulse.
  const leaveBreak = nightShift(
    day,
    "01:15:00",
    { overrides: { [prev]: "paidLeave" } },
    10000,
    pause,
  );
  expect(leaveBreak.label).toBe("带薪休假");
  flushSync(() => root.render(null));

  nightShift(
    day,
    "02:22:29",
    { overrides: { [prev]: "paidLeave" } },
    10000,
    pause,
  );
  flushSync(() => vi.advanceTimersByTime(1000));
  expect(pulse).not.toHaveBeenCalled();
  expect(host.querySelector("[role=status]")?.textContent).toBe("");
  expect(host.querySelector(".earnings-meta")?.textContent).toContain(
    "带薪休假",
  );
  expect(host.textContent).toContain("02:22:30（含带薪休假计薪）");
  expect(bars()).toHaveLength(2);
  flushSync(() => root.render(null));

  // Real work crossing after the break celebrates once.
  nightShift(
    day,
    "02:22:29",
    { overrides: { [day]: "paidLeave" } },
    10000,
    pause,
  );
  flushSync(() => vi.advanceTimersByTime(1000));
  expect(pulse).toHaveBeenCalledTimes(1);
  expect(host.querySelector("[role=status]")?.textContent).toBe(
    "02:22:30 已覆盖今日成本",
  );
});
it("keeps Saturday earnings and daily target after midnight-boundary breaks and preserves paid-leave rest", () => {
  for (const pause of [
    ["00:00", "00:30"],
    ["23:30", "00:30"],
    ["23:30", "00:00"],
  ] as [string, string][]) {
    const frame = nightShift("2026-04-11", "03:00:00", {}, 10000, pause);
    expect(frame.working).toBe(true);
    expect(frame.label).toBe("工作中");
    expect(frame.live.today).toBeGreaterThan(10000);
    expect(bars()).toEqual([100]);
    expect(host.querySelector("[aria-expanded]")).toBeNull();
    flushSync(() => root.render(null));
  }
  const satLeaveBreak = nightShift(
    "2026-04-11",
    "01:15:00",
    { overrides: { "2026-04-10": "paidLeave" } },
    10000,
    ["01:00", "01:30"],
  );
  expect(satLeaveBreak.label).toBe("带薪休假");
  expect(host.textContent).toContain("带薪休假，今天不计回本");
  expect(bars()).toEqual([]);
});
