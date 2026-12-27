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

it("shows every touched period and the open union before confirmation, cancels cleanly and reopens", () => {
  const confirm = vi.fn();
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
        onAdd={() => setEdit(draft)}
        onEdit={setEdit}
        onResume={confirm}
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
  ).toEqual([
    "2026-01-02 至 2026-01-05 · 完全暂停",
    "2026-01-12 至今 · 快速指数",
  ]);
  expect(host.textContent).toContain("合并后 · 2026-01-02 至今 · 双曲对数");
  click("完全暂停");
  expect(host.textContent).toContain("19 天 · 计入 0.0 天");
  click("取消");
  expect(host.textContent).toBe(original);
  expect(confirm).not.toHaveBeenCalled();
  click("补录时段");
  click("合并并保存");
  expect(confirm).toHaveBeenCalledExactlyOnceWith(
    previewPeriod(history, draft).periods,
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
        onResume={resume}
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
    expect(host.textContent).not.toContain("合并后");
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
      onResume={vi.fn()}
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

it("editing a period excludes itself and leaves adjacent history alone", () => {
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
  expect(onConfirm).toHaveBeenCalledExactlyOnceWith([edited, b]);
});
