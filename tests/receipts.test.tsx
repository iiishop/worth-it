// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Receipts, type Receipt } from "../src/components/Receipts";

const host = document.createElement("main");
let root: ReturnType<typeof createRoot>;
const undo = vi.fn(async () => true),
  undoFlow = vi.fn(async () => true),
  view = vi.fn(),
  remove = vi.fn();
function deletion(key: number): Receipt {
  return {
    key,
    message: "已删除" + key,
    removed: { id: String(key) } as Receipt["removed"],
  };
}
function render(queue: Receipt[], paused = false) {
  act(() =>
    root.render(
      <Receipts
        key={queue[0].key}
        {...{ queue, paused, undo, undoFlow, view, remove }}
      />,
    ),
  );
}
function click(label: string, index = 0) {
  const button = [...host.querySelectorAll("button")].filter(
    (b) => b.textContent === label || b.ariaLabel === label,
  )[index];
  expect(button, label).toBeDefined();
  button.click();
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private cb: Function) {}
      observe() {
        this.cb([{ intersectionRatio: 1 }]);
      }
      disconnect() {}
      unobserve() {}
    },
  );
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
it("routes mixed undo by record and preserves remaining time across keyed heads", async () => {
  const a = deletion(1),
    flow = {
      key: 2,
      message: "已记",
      flow: {
        id: "flow",
        direction: "income",
        currency: "CNY",
        amountCents: 100,
      },
      view: "flow",
    } as Receipt;
  const item = { key: 3, message: "已保存", view: "item" };
  render([a]);
  act(() => vi.advanceTimersByTime(3200));
  render([flow, a, item]);
  act(() => click("展开通知"));
  expect(host.querySelectorAll(".toast")).toHaveLength(3);
  expect(host.querySelectorAll(".toast > small")[1].textContent).toBe("6 秒");
  expect(
    [...host.querySelectorAll("button")].filter(
      (b) => b.textContent === "查看",
    ),
  ).toHaveLength(1);
  await act(async () => {
    click("撤销", 1);
    click("撤销", 1);
  });
  expect(undo).toHaveBeenCalledExactlyOnceWith(a.removed, undefined);
  expect(undoFlow).not.toHaveBeenCalled();
  expect(remove).toHaveBeenCalledWith(a);
});
it("keeps fourth deletion accessible without consuming hidden time", () => {
  const rows = [1, 2, 3, 4].map(deletion);
  render(rows);
  act(() => click("展开通知"));
  expect(host.querySelectorAll(".toast")).toHaveLength(3);
  act(() => vi.advanceTimersByTime(3500));
  act(() => click("下一组"));
  expect(host.textContent).toContain("已删除4");
  act(() => vi.advanceTimersByTime(2000));
  render(rows.slice(3));
  expect(host.querySelector(".toast > small")?.textContent).toBe("7 秒");
});

it("pauses in a sheet and keeps a failed undo available for retry", async () => {
  const r = deletion(11);
  render([r]);
  act(() => vi.advanceTimersByTime(2000));
  render([r], true);
  act(() => vi.advanceTimersByTime(9500));
  render([r]);
  expect(host.querySelector(".toast > small")?.textContent).toBe("7 秒");
  undo.mockResolvedValueOnce(false);
  await act(async () => click("撤销"));
  act(() => vi.advanceTimersByTime(9500));
  expect(remove).not.toHaveBeenCalled();
  await act(async () => click("重试"));
  expect(remove).toHaveBeenCalledExactlyOnceWith(r);
});

it("keeps siblings painted and inert while a local undo is committing", async () => {
  const rows = [deletion(1), deletion(2)];
  let settle!: (ok: boolean) => void;
  undo.mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        settle = resolve;
      }),
  );
  render(rows);
  act(() => click("展开通知"));
  act(() => click("撤销", 1));
  render(rows, true);
  const stack = host.querySelector("aside")!;
  expect(stack.hidden).toBe(false);
  expect(stack.hasAttribute("inert")).toBe(true);
  await act(async () => settle(true));
  expect(remove).toHaveBeenCalledExactlyOnceWith(rows[1]);
  render(rows.slice(0, 1), true);
  expect(stack.hidden).toBe(true);
});

it("updates the undo bar and label only at countdown boundaries across pauses", () => {
  const row = deletion(19);
  const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));
  function check(seconds: number, left: number) {
    expect(host.querySelector(".toast > small")?.textContent).toBe(
      seconds + " 秒",
    );
    const transform =
      host.querySelector<HTMLElement>(".islandTrack i")!.style.transform;
    expect(Number(/^scaleX\((.+)\)$/.exec(transform)?.[1])).toBeCloseTo(
      left / 8500,
      5,
    );
  }
  render([row]);
  check(9, 8500);
  advance(499);
  check(9, 8500);
  advance(1);
  check(8, 8000);
  advance(315);
  render([row], true);
  advance(12000);
  render([row]);
  check(8, 7685);
  advance(684);
  check(8, 7685);
  advance(1);
  check(7, 7000);
  for (let n = 6; n >= 1; n--) {
    advance(999);
    check(n + 1, (n + 1) * 1000);
    advance(1);
    check(n, n * 1000);
  }
});
