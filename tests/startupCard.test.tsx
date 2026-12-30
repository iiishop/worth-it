// @vitest-environment jsdom
import { StartupLedger } from "../src/pages/StartupLedger";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import {
  StartupCard,
  type StartupReference,
} from "../src/components/StartupCard";
import { startupReader } from "../src/pages/startup";
import { salaryEstimate } from "../src/pages/pay/Today";
import { itemSchema, settingsSchema } from "../src/domain/model";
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

const host = document.createElement("main");
let root: ReturnType<typeof createRoot>;
const open = vi.fn();
const describe = (ref: StartupReference) =>
  "source" in ref ? "合成来源 " + ref.source.id : "核对原单";
function render(summary: ReturnType<typeof startupSummary>) {
  act(() =>
    root.render(
      <StartupCard
        summary={summary}
        ownerName="本人"
        describe={describe}
        onOpen={open}
      />,
    ),
  );
}
function click(text: string) {
  const button = [...document.querySelectorAll("button")].find((b) =>
    b.textContent?.includes(text),
  );
  expect(button, text).toBeDefined();
  act(() => {
    button!.focus();
    button!.click();
  });
}
const dialog = () => document.querySelector("[role=dialog]");
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  document.body.append(host);
  root = createRoot(host);
  open.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const pc = item("pc", 4, 1000000, { itemKind: "durable" });
it("traces all four aligned amounts to the original evidence and returns", () => {
  const summary = at(
    4,
    {
      ...fixed,
      items: [
        pc,
        item("sample", 0, 400, {
          itemKind: "consumable",
          status: "finished",
          finishedDate: d(3),
        }),
        item("active", 4, 1000, { itemKind: "consumable" }),
        item("a", 0),
        item("b", 4),
      ],
    },
    "self",
  );
  render(summary);
  expect(host.textContent).toContain("本人 · CNY");
  expect(host.querySelector(".startup-total .sr-only")?.textContent).toBe(
    "¥59.97",
  );
  expect(host.querySelector(".startup-chart")).toBeTruthy();
  for (const [title, amount, reason, kind] of [
    ["耐用品", "+¥18.97", "购入基数 ¥10,000.00", "durable"],
    ["消耗品及储值", "+¥1.00", "已完成周期 · ¥4.00 ÷ 4 天", "consumable"],
    ["固定开支", "+¥10.00", "服务 2024-02-15 至 2024-03-15", "fixed"],
    ["日常消费", "+¥30.00", "短窗 2024-02-15 至 2024-02-19（5 天）", "instant"],
  ] as const) {
    click(title + amount);
    expect(dialog()?.textContent).toContain(reason);
    click("合成来源");
    expect(open).toHaveBeenLastCalledWith({
      kind,
      source: summary.buckets[kind].sources[0],
    });
    click("返回总账");
    expect(dialog()).toBeNull();
  }
});
it("distinguishes no records, known zero, stale history and partial estimates", () => {
  render(at(4, {}));
  expect(host.textContent).toContain("还没有记录");
  render(
    at(4, {
      items: [
        item("gift", 4, 0, { itemKind: "durable", isReceivedGift: true }),
      ],
    }),
  );
  expect(host.textContent).toContain("¥0.00");
  click("耐用品");
  expect(dialog()?.textContent).toContain("收到礼物");
  click("返回总账");
  render(at(89, { items: [item("a", 0)] }));
  expect(host.textContent).toContain("¥0.25");
  render(at(90, { items: [item("a", 0)] }));
  expect(host.textContent).toContain("资料不足");
  expect(host.textContent).not.toContain("¥0.00");
  click("日常消费");
  expect(dialog()?.textContent).toContain("近期缺少日常记录");
  click("核对原单");
  expect(open).toHaveBeenCalledWith({
    kind: "instant",
    gap: expect.objectContaining({ id: "a", reason: "stale" }),
  });
  click("返回总账");
  render(
    at(4, { items: [pc, item("new", 4, 3000, { itemKind: "consumable" })] }),
  );
  expect(host.textContent).toContain("含可估部分");
  click("消耗品");
  expect(dialog()?.textContent).toContain("首次估算");
});
it("keeps resale negative and invalidates sources on owner change", () => {
  const summary = at(1460, {
    items: [
      item("old", 0, 800000, {
        itemKind: "durable",
        status: "sold",
        soldDate: d(1460),
        resalePrice: 200000,
      }),
    ],
  });
  render(summary);
  expect(host.textContent).toContain("净抵减");
  expect(host.querySelector(".startup-chart")).toBeNull();
  click("耐用品");
  expect(dialog()?.textContent).toContain("回血抵减 −¥2,000.00");
  click("返回总账");
  render(at(4, { items: [pc] }));
  click("耐用品");
  expect(dialog()?.textContent).toContain("¥10,000.00");
  render(at(4, { items: [pc] }, "other"));
  expect(dialog()).toBeNull();
  expect(host.textContent).not.toContain("¥");
});

it("shows direction below one cent and refreshes the open list on correction", () => {
  render(at(4, { items: [item("pc", 4, 1, { itemKind: "durable" })] }));
  expect(host.textContent).toContain("+不足 ¥0.01");
  click("耐用品");
  expect(dialog()?.textContent).toContain("舍入前");
  render(at(4, { items: [pc] }));
  expect(dialog()?.textContent).not.toContain("舍入前");
  expect(dialog()?.textContent).toContain("+¥18.97");
});
it("routes refund evidence separately from the service and preserves both amounts", () => {
  const refund = cashFlowSchema.parse({
    ...lock,
    id: "credit",
    direction: "income",
    category: "refund",
    amountCents: 16000,
    date: d(15),
  });
  render(
    at(15, {
      ...fixed,
      flows: [cash, refund],
      adjustments: [{ flowId: "credit", periodKey: key, creditMinor: 15000 }],
    }),
  );
  click("固定开支");
  click("到账 ¥160.00 · 抵扣 ¥150.00");
  expect(open).toHaveBeenCalledWith({ kind: "fixed", refundId: "credit" });
  expect(dialog()).toBeTruthy();
});

it("uses self on the same day for partial, estimated-only, complete, zero and unavailable salary costs", () => {
  const base = {
    items: [pc, item("other", 4, 250000, { ownerId: "other" })],
    settings: settingsSchema.parse({
      currencySymbol: "¥",
      hapticsEnabled: false,
    }),
    cache: [],
    owners: [],
    categories: [],
    holdings: [],
    flows: [],
    postings: [],
    charges: [],
  };
  const first = item("new", 4, 3000, { itemKind: "consumable" });
  const stale = item("stale", -100, 200);
  for (const [items, expected, partial] of [
    [[pc, stale], 1897, true],
    [[first], 100, true],
    [[pc], 1897, false],
    [[item("zero", 4, 0)], 0, false],
    [[stale], null, true],
    [[], null, false],
    [
      [
        item("sold", -1460, 800000, {
          itemKind: "durable",
          status: "sold",
          soldDate: d(4),
          resalePrice: 200000,
        }),
      ],
      0,
      false,
    ],
  ] as const) {
    const data = { ...base, items: [...items, base.items[1]] };
    const reader = startupReader(data, d(4));
    const salary = salaryEstimate(data, reader);
    expect(salary.summary).toBe(reader("self"));
    expect(salary.cost).toBe(expected);
    expect(salary.partial).toBe(partial);
    expect(reader("").displayMinor).toBeGreaterThan(
      salary.summary.displayMinor,
    );
  }
});

it("opens only the requested comparison rows, routes originals and resets on a scope switch", () => {
  const data = {
    items: Array.from({ length: 45 }, (_, n) =>
      item("pc" + n, -100, 100000, { itemKind: "durable", name: "电脑" + n }),
    ),
    settings: settingsSchema.parse({
      currencySymbol: "¥",
      hapticsEnabled: false,
    }),
    cache: [],
    owners: [],
    categories: [],
    holdings: [],
    flows: [],
    postings: [],
    charges: [],
  };
  const routes = {
    item: vi.fn(),
    flow: vi.fn(),
    pool: vi.fn(),
    charge: vi.fn(),
  };
  function show(owner: string, items = data.items) {
    const library = { ...data, items };
    act(() =>
      root.render(
        <StartupLedger
          data={library}
          routes={routes}
          summary={startupReader(library, d(30))(owner)}
          showComparison
        />,
      ),
    );
  }
  show("self");
  expect(dialog()).toBeNull();
  click("比 30 天前");
  expect(dialog()?.textContent).toContain("自然衰减");
  expect(dialog()?.textContent).toContain(d(0));
  expect(dialog()?.querySelectorAll("article").length).toBeLessThan(45);
  click("展开其余");
  click("展开其余");
  expect(dialog()?.querySelectorAll("article")).toHaveLength(45);
  click("电脑9 ·");
  expect(routes.item).toHaveBeenCalledWith("pc9", "self");
  show("self", [...data.items]);
  expect(dialog()?.querySelectorAll("article")).toHaveLength(45);
  show("self", [...data.items, item("lunch", 30)]);
  expect(dialog()?.textContent).toContain("可比部分");
  expect(dialog()?.textContent).toContain("未纳入对比");
  show("other");
  expect(dialog()).toBeNull();
  click("暂无可比数据");
  expect(dialog()?.textContent).toContain("没有记录");
  expect(dialog()?.textContent).not.toContain("电脑");
});
