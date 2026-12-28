// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { useState } from "react";
import {
  InfrequentTimeline,
  InfrequentPreview,
} from "../src/components/InfrequentTimeline";
import {
  previewPeriod,
  resumeUsage,
  weightedUsage,
  type InfrequentPeriod,
} from "../src/domain/infrequentWeight";

const observation = {
  purchaseDate: "2026-01-01",
  today: "2026-01-20",
  netCents: 80000,
  targetCents: 500,
};
const a: InfrequentPeriod = {
  id: "a",
  startDate: "2026-01-02",
  endDate: "2026-01-05",
  mode: "pause",
};
const b: InfrequentPeriod = {
  id: "b",
  startDate: "2026-01-12",
  endDate: null,
  mode: "decay",
};
const draft: InfrequentPeriod = {
  id: "new",
  startDate: "2026-01-05",
  endDate: "2026-01-12",
  mode: "log",
};
const history = [a, b];
const context = {
  history,
  observation,
  privateMode: false,
  formatAmount: (n: number) => "¥" + (n / 100).toFixed(2),
};
const host = document.createElement("div");
let root = createRoot(host);
function render(view: React.ReactNode) {
  flushSync(() => root.render(view));
}
afterEach(() => {
  root.unmount();
  root = createRoot(host);
});
function button(name: string) {
  const found = Array.from(host.querySelectorAll("button")).find((el) =>
    el.textContent.includes(name),
  );
  if (!found) throw Error(name);
  return found;
}
function click(name: string) {
  flushSync(() => button(name).click());
}

it("shows only intersections across rows, cancels cleanly and reopens with a fresh ID", () => {
  const confirm = vi.fn();
  const ids: string[] = [];
  function Harness() {
    const [edit, setEdit] = useState<InfrequentPeriod | null>(null);
    return edit ? (
      <InfrequentPreview
        {...context}
        draft={edit}
        onChange={setEdit}
        onCancel={() => setEdit(null)}
        onConfirm={confirm}
      />
    ) : (
      <InfrequentTimeline
        {...context}
        onAdd={(id) => {
          ids.push(id);
          setEdit({ ...draft, id });
        }}
        onEdit={setEdit}
        onApply={confirm}
      />
    );
  }
  render(<Harness />);
  const original = host.textContent;
  expect(original.indexOf(b.startDate)).toBeLessThan(
    original.indexOf(a.startDate),
  );
  click("补录时段");
  expect(
    Array.from(host.querySelectorAll("li"), (el) => el.textContent),
  ).toEqual(["2026-01-05 · 完全暂停", "2026-01-12 · 快速指数"]);
  expect(host.textContent).toContain(
    "本次选区 · 2026-01-05 至 2026-01-12 · 双曲对数",
  );
  click("完全暂停");
  expect(host.textContent).toContain("8 天 · 计入 0.0 天");
  click("取消");
  expect(host.textContent).toBe(original);
  expect(confirm).not.toHaveBeenCalled();
  click("补录时段");
  expect(ids[1]).toBeTruthy();
  expect(ids[1]).not.toBe(ids[0]);
  expect(host.textContent).not.toContain("合并");
  click("保存");
  expect(confirm).toHaveBeenCalledExactlyOnceWith(
    previewPeriod(history, { ...draft, id: ids[1] }).periods,
    history,
  );
});

it.each([b.startDate, observation.today])(
  "restores full weight including the recovery day for a segment starting %s",
  (startDate) => {
    const rows = [a, { ...b, startDate }];
    const resume = vi.fn();
    const view = (history: InfrequentPeriod[]) => (
      <InfrequentTimeline
        {...context}
        history={history}
        onApply={resume}
        onEdit={vi.fn()}
        onAdd={vi.fn()}
      />
    );
    render(view(rows));
    click("恢复常用");
    const after = resume.mock.calls[0][0];
    expect(after).toEqual(resumeUsage(rows, observation.today));
    expect(after).toHaveLength(startDate === observation.today ? 1 : 2);
    expect(after[0]).toEqual(a);
    render(view(after));
    expect(host.textContent).toContain("今日权重 1.00");
    expect(host.textContent).not.toContain("恢复常用");
  },
);

it("distinguishes zero days and unreachable goals and removes sensitive text on privacy change", () => {
  const props = {
    ...context,
    draft: {
      ...b,
      startDate: observation.purchaseDate,
      mode: "pause" as const,
    },
    history: [],
    onChange: vi.fn(),
    onCancel: vi.fn(),
    onConfirm: vi.fn(),
  };
  render(<InfrequentPreview {...props} />);
  expect(host.textContent).toContain("日均 待计算");
  expect(host.textContent).toContain("今日权重 0.00");
  expect(host.textContent).not.toMatch(/¥0\.00|Infinity|NaN/);
  render(<InfrequentPreview {...props} draft={b} />);
  const milestone = weightedUsage(observation, [b]).milestone;
  if (milestone?.status !== "resume_required")
    throw Error("fixture must be unreachable");
  expect(host.textContent).toContain(
    "维持现状无法达到，恢复常用后约 " + milestone.daysAfterResume + " 天可达",
  );
  render(<InfrequentPreview {...props} draft={b} privateMode />);
  expect(host.innerHTML).not.toMatch(/¥|目标|可达|日均/);
});

it.each(["", "2025-12-31", "2026-01-13"])(
  "blocks invalid start %s without submitting stale results",
  (startDate) => {
    const onConfirm = vi.fn();
    const props = {
      ...context,
      draft,
      onConfirm,
      onChange: vi.fn(),
      onCancel: vi.fn(),
    };
    render(<InfrequentPreview {...props} />);
    render(<InfrequentPreview {...props} draft={{ ...draft, startDate }} />);
    expect(host.querySelector('[role="alert"]')).toBeTruthy();
    expect(button("保存").disabled).toBe(true);
    expect(host.textContent).not.toContain("修改后");
    click("保存");
    expect(onConfirm).not.toHaveBeenCalled();
  },
);

it("keeps a one-day pause visible over years and freezes the timeline on disposal", () => {
  const closed = {
    ...observation,
    purchaseDate: "2020-01-01",
    endedOn: "2026-01-19",
  };
  render(
    <InfrequentTimeline
      {...context}
      observation={closed}
      history={[{ ...a, endDate: a.startDate }, b]}
      onApply={vi.fn()}
      onEdit={vi.fn()}
      onAdd={vi.fn()}
    />,
  );
  expect(host.querySelector("polyline")?.getAttribute("points")).toContain(
    ",46 ",
  );
  expect(host.textContent).toContain("2026-01-12 至 2026-01-19");
  expect(host.textContent).not.toMatch(/恢复常用|至今|目标/);
});

it("editing a period reports the covered dates and leaves adjacent history alone", () => {
  const onConfirm = vi.fn();
  const edited = { ...a, endDate: "2026-01-11" };
  render(
    <InfrequentPreview
      {...context}
      draft={edited}
      onChange={vi.fn()}
      onCancel={vi.fn()}
      onConfirm={onConfirm}
    />,
  );
  expect(host.textContent).not.toContain("合并");
  click("保存");
  expect(onConfirm).toHaveBeenCalledExactlyOnceWith([edited, b], history);
});

const january = { ...observation, today: "2026-01-30", netCents: 29000 };
const pause: InfrequentPeriod = {
  id: "patch",
  startDate: "2026-01-10",
  endDate: "2026-01-12",
  mode: "pause",
};

it("keeps the legacy 29 elapsed days and includes all three selected dates", () => {
  render(
    <InfrequentPreview
      {...context}
      observation={january}
      history={[]}
      draft={pause}
      onChange={vi.fn()}
      onCancel={vi.fn()}
      onConfirm={vi.fn()}
    />,
  );
  expect(host.textContent).toContain("有效 29.0 天 · 自然 29 天");
  expect(host.textContent).toContain("日均 ¥10.00/天");
  expect(host.textContent).toContain("3 天 · 计入 0.0 天");
  expect(host.textContent).toContain("有效 26.0 天 · 自然 29 天");
});

it.each(["2026-01-31", null])(
  "preserves daily weights, split IDs, curve origin and undo snapshot for end %s",
  (endDate) => {
    const input = { ...january, today: "2026-02-01" };
    const original: InfrequentPeriod = {
      id: "old",
      startDate: january.purchaseDate,
      endDate,
      mode: "log",
      scaleDays: 17,
    };
    const rows = [{ ...original }];
    const confirm = vi.fn();
    render(
      <InfrequentPreview
        {...context}
        observation={input}
        history={rows}
        draft={pause}
        onConfirm={confirm}
        onCancel={vi.fn()}
        onChange={vi.fn()}
      />,
    );
    expect(host.querySelector("li")?.textContent).toBe(
      "2026-01-10 至 2026-01-12 · 双曲对数",
    );
    click("保存");
    const [after, undo] = confirm.mock.calls[0] as [
      InfrequentPeriod[],
      InfrequentPeriod[],
    ];
    expect(after).toEqual(previewPeriod(rows, pause).periods);
    expect(after[2]).toMatchObject({
      startDate: "2026-01-13",
      curveStartDate: original.startDate,
      endDate,
      scaleDays: 17,
    });
    expect(new Set(after.map((p) => p.id)).size).toBe(3);
    for (let d = 1; d <= 31; d++) {
      const at = { ...input, today: "2026-01-" + String(d).padStart(2, "0") };
      const before = weightedUsage(at, [original]);
      expect(weightedUsage(at, after).currentWeight).toBe(
        d >= 10 && d <= 12 ? 0 : before.currentWeight,
      );
    }
    const [beforeText, afterText] = host.textContent.split("修改后");
    for (const [text, periods] of [
      [beforeText, rows],
      [afterText, after],
    ] as const) {
      const usage = weightedUsage(input, periods);
      expect(text).toContain("有效 " + usage.effectiveDays.toFixed(1) + " 天");
      expect(text).toContain(context.formatAmount(usage.dailyCents!));
    }
    const view = (history: InfrequentPeriod[]) => (
      <InfrequentTimeline
        {...context}
        observation={input}
        history={history}
        onApply={vi.fn()}
        onAdd={vi.fn()}
        onEdit={vi.fn()}
      />
    );
    render(view(after));
    const tail = weightedUsage(input, [after[2]]);
    expect(button("2026-01-13").textContent).toContain(
      "计入 " + (tail.effectiveDays - tail.normalDays).toFixed(1) + " 天",
    );
    expect(undo).toEqual([original]);
    render(view(undo));
    expect(host.querySelectorAll("li")).toHaveLength(1);
    expect(host.textContent).toContain(
      context.formatAmount(weightedUsage(input, [original]).dailyCents!),
    );
  },
);

it("blocks moving a split row before its origin or outside its ID range until corrected", () => {
  const tail = previewPeriod([b], {
    ...pause,
    endDate: "2026-01-15",
  }).periods.at(-1)!;
  const onConfirm = vi.fn();
  const view = (draft: InfrequentPeriod) => (
    <InfrequentPreview
      {...context}
      history={[tail]}
      draft={draft}
      onChange={vi.fn()}
      onCancel={vi.fn()}
      onConfirm={onConfirm}
    />
  );
  for (const startDate of ["2026-01-11", "2026-01-13"]) {
    render(view({ ...tail, startDate, endDate: "2026-01-14" }));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("补录");
    expect(button("保存").disabled).toBe(true);
    click("保存");
  }
  expect(onConfirm).not.toHaveBeenCalled();
  render(view({ ...tail, mode: "log" }));
  click("保存");
  expect(onConfirm).toHaveBeenCalledExactlyOnceWith(
    [{ ...tail, mode: "log" }],
    [tail],
  );
});

it("previews through today with tomorrow's original clock and restores on the override day", () => {
  const open: InfrequentPeriod = {
    id: "clock",
    startDate: january.purchaseDate,
    endDate: null,
    mode: "log",
  };
  const input = { ...january, targetCents: 1000 };
  const confirm = vi.fn();
  render(
    <InfrequentPreview
      {...context}
      observation={input}
      history={[open]}
      draft={{ ...pause, startDate: "2026-01-29", endDate: input.today }}
      onChange={vi.fn()}
      onCancel={vi.fn()}
      onConfirm={confirm}
    />,
  );
  expect(host.textContent.split("修改后")[1]).toContain("维持现状约 23 天可达");
  click("保存");
  const rows = confirm.mock.calls[0][0];
  const resume = vi.fn();
  render(
    <InfrequentTimeline
      {...context}
      observation={input}
      history={rows}
      onApply={resume}
      onEdit={vi.fn()}
      onAdd={vi.fn()}
    />,
  );
  expect(host.textContent).not.toContain("2026-01-31 至今");
  expect(host.textContent).toContain("今日权重 0.00");
  click("恢复常用");
  expect(weightedUsage(input, resume.mock.calls[0][0]).currentWeight).toBe(1);
  expect(
    weightedUsage({ ...input, today: "2026-01-31" }, rows).currentWeight,
  ).toBe(0.5);
});

it("only saves the previewed regular days, preserving both sides and the decay clock", () => {
  const original: InfrequentPeriod = {
    id: "original",
    startDate: "2026-01-02",
    endDate: "2026-01-28",
    mode: "log",
    scaleDays: 17,
  };
  const confirm = vi.fn();
  const view = (startDate: string) => (
    <InfrequentPreview
      {...context}
      history={[original]}
      observation={january}
      draft={{ ...original, startDate, endDate: "2026-01-12" }}
      onChange={vi.fn()}
      onCancel={vi.fn()}
      onConfirm={confirm}
    />
  );
  render(view("2026-01-10"));
  click("按常用计");
  expect(confirm).not.toHaveBeenCalled();
  render(view("2026-01-01"));
  expect(button("保存").disabled).toBe(true);
  expect(host.textContent).not.toContain("修改后");
  render(view("2026-01-10"));
  click("保存");
  expect(confirm).toHaveBeenCalledOnce();
  const [rows, undo] = confirm.mock.calls[0] as [
    InfrequentPeriod[],
    InfrequentPeriod[],
  ];
  expect(undo).toEqual([original]);
  expect(rows).toHaveLength(2);
  expect(rows[0].endDate).toBe("2026-01-09");
  expect(rows[1]).toMatchObject({
    startDate: "2026-01-13",
    curveStartDate: original.startDate,
    scaleDays: 17,
  });
  for (let day = 2; day <= 28; day++) {
    const input = {
      ...january,
      today: "2026-01-" + String(day).padStart(2, "0"),
    };
    expect(weightedUsage(input, rows).currentWeight).toBe(
      day >= 10 && day <= 12 ? 1 : weightedUsage(input, undo).currentWeight,
    );
  }
});
