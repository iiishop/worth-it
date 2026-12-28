// @vitest-environment jsdom
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { renderToStaticMarkup as render } from "react-dom/server";
import { expect, it } from "vitest";
import { BurnPoolCard, BurnPoolPreview } from "../src/components/BurnPoolCard";
import type { BurnPool } from "../src/domain/burnPool";

const start = "2026-12-02",
  middle = "2026-12-22",
  today = "2026-12-27";
const pool: BurnPool = {
  id: "metro",
  name: "地铁卡",
  ownerId: "me",
  categoryId: "travel",
  status: "active",
  currency: "CNY",
  baseCurrency: "CNY",
  startDate: start,
  checkpoints: [],
  topUps: [top(start)],
};
function top(date: string, sequence = 0) {
  return {
    id: date + sequence,
    sequence,
    date,
    amount: 10000,
    currency: "CNY" as const,
    lockedRate: "1",
    primaryAmountCents: 10000,
  };
}
const twice = { ...pool, topUps: [top(middle), top(start)] };
const checkpoint = {
  id: "balance",
  date: today,
  sequence: 0,
  balance: 5000,
  primaryAmountCents: 5000,
};
const card = (input: BurnPool, date = today) =>
  render(<BurnPoolCard pool={input} today={date} onOpen={() => {}} />);
it("labels the last credit separately from opening funds and avoids same-day extrapolation", () => {
  const html = card({
    ...pool,
    opening: { balance: 900, primaryAmountCents: 900 },
  });
  expect(html).toContain("地铁卡，CNY，上次充 ¥100.00");
  expect(html).toContain("待估算");
  expect(card({ ...pool, topUps: [top(start, 1), top(start)] })).toContain(
    "待估算",
  );
});
it("uses closed cycles in event order at the local observation date", () => {
  expect(card(twice, middle)).toContain(
    "预计剩 ¥100.00，约 20 天，日均 ¥5.00/天",
  );
  expect(card(twice)).toContain("预计剩 ¥75.00，约 15 天");
  expect(card(twice)).not.toContain("当时");
});
it("previews calibration without changing the source or carrying a previous draft forward", () => {
  const before = structuredClone(twice);
  const preview = (balance: number) =>
    render(
      <BurnPoolPreview
        today={today}
        pool={twice}
        draft={{ ...checkpoint, balance, primaryAmountCents: balance }}
      />,
    );
  expect(preview(5000)).toContain("累计消耗 ¥150.00");
  expect(preview(5000)).toContain("日均 ¥6.00");
  expect(preview(5000)).toContain("2027-01-04");
  expect(preview(0)).toContain("已见底");
  expect(preview(20000)).toContain("暂无消耗");
  expect(preview(20001)).toContain("待核对");
  expect(preview(20001)).not.toContain("见底");
  expect(twice).toEqual(before);
});
it("keeps USD overall daily on the card and uses the engine's recent forecast for the top-up", () => {
  const api: BurnPool = {
    ...pool,
    currency: "USD",
    name: "API",
    topUps: [
      {
        ...top(start),
        currency: "USD",
        lockedRate: "7.2",
        primaryAmountCents: 72000,
      },
    ],
    checkpoints: [
      {
        ...checkpoint,
        date: middle,
        id: "prev",
        balance: 6440,
        primaryAmountCents: 46368,
      },
      { ...checkpoint, primaryAmountCents: 36000 },
    ],
  };
  expect(card(api)).toContain("剩余 $50.00，约 17 天，日均 $2.00/天");
  const draft = {
    ...top(today, 1),
    currency: "USD" as const,
    amount: 2000,
    lockedRate: "7.2",
    primaryAmountCents: 14400,
  };
  const html = render(
    <BurnPoolPreview today={today} pool={api} draft={draft} />,
  );
  for (const label of [
    "折合 ¥144.00",
    "余额 $70.00",
    "日均 $2.00",
    "按近期日均 $2.88 估算",
    "约 24 天",
  ])
    expect(html).toContain(label);
  expect(api.topUps).toHaveLength(1);
  expect(
    render(
      <BurnPoolPreview
        today={today}
        pool={api}
        draft={{ ...draft, primaryAmountCents: 2000 }}
      />,
    ),
  ).not.toContain("$70.00");
});
it("distinguishes whole yen and rejects duplicate or zero top-ups", () => {
  expect(
    card({
      ...pool,
      currency: "JPY",
      baseCurrency: "JPY",
      topUps: [{ ...top(start), currency: "JPY" }],
    }),
  ).toContain("上次充 JP¥10000");
  for (const draft of [
    top(start),
    { ...top(today), amount: 0, primaryAmountCents: 0 },
  ])
    expect(
      render(<BurnPoolPreview today={today} pool={pool} draft={draft} />),
    ).toContain("无法预览");
});

it("opens from one button and replaces drafts without appending to the source", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  let opens = 0;
  const show = (draft: BurnPool["topUps"][number] | typeof checkpoint) =>
    flushSync(() =>
      root.render(
        <>
          <BurnPoolCard pool={pool} today={today} onOpen={() => opens++} />
          <BurnPoolPreview today={today} pool={pool} draft={draft} />
        </>,
      ),
    );
  try {
    show(top(middle));
    expect(host.querySelectorAll("button")).toHaveLength(1);
    host.querySelector("button")!.click();
    expect(opens).toBe(1);
    const output = () => host.querySelector("output")?.textContent;
    expect(output()).toContain("总体日均 ¥5.00");
    show(top(middle));
    expect(output()).toContain("预计剩 ¥75.00");
    show(checkpoint);
    expect(output()).toContain("累计消耗 ¥50.00");
    expect(output()).not.toContain("预计剩");
    show(top(start));
    expect(output()).toContain("无法预览");
    expect(output()).not.toContain("¥");
    show(top(middle));
    expect(output()).toContain("总体日均 ¥5.00");
    expect(pool.topUps).toHaveLength(1);
    expect(pool.checkpoints).toHaveLength(0);
  } finally {
    root.unmount();
  }
});
it("ignores future events and distinguishes a positive fraction of a day from depletion", () => {
  const history = {
    ...twice,
    checkpoints: [{ ...checkpoint, balance: 1, primaryAmountCents: 1 }],
  };
  expect(card(history, middle)).toContain("预计剩 ¥100.00，约 20 天");
  expect(card(history, today)).toContain("剩余 ¥0.01，不足 1 天");
  expect(card(history, "2026-12-28")).toContain("预计剩 ¥0.00，已见底");
  expect(card(twice, start)).toContain("上次充 ¥100.00");
});
