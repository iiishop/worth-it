// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { StrictMode } from "react";
import { LiveEarningsHero } from "../src/components/LiveEarningsHero";
import {
  earningsAt,
  type EarningsSchedule,
} from "../src/components/earningsClock";
import { pulse } from "../src/services/haptics";
vi.mock("../src/services/haptics", () => ({ pulse: vi.fn() }));
const schedule: EarningsSchedule = {
  net: 1575000,
  calendar: {},
  payDay: 10,
  shifts: [
    [32400, 43200],
    [48600, 64800],
  ],
};
const at = (time: string) => Date.parse("2026-04-07T" + time + "+08:00");
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});
it("uses custom breaks, a distinct time fraction and unknown pricing", () => {
  const lunch = earningsAt(schedule, 40000, at("13:29:59"));
  expect(lunch.live.today).toBe(30000);
  expect(lunch.hours).toBe(0.4);
  expect(lunch.result).toMatchObject({ progress: 75, at: at("14:30:00") });
  expect(lunch.pay).toMatchObject({ days: 3, workdays: 3 });
  expect(earningsAt(schedule, null, at("14:30:00")).result.progress).toBeNull();
  expect(earningsAt(schedule, 0, at("14:30:00")).result.progress).toBe(100);
});
function mount(dayOffset = 0) {
  vi.useFakeTimers();
  vi.setSystemTime(at("14:29:59") + dayOffset * 86400000);
  const node = document.createElement("div"),
    root = createRoot(node);
  const render = (cost: number, masked = false) =>
    flushSync(() =>
      root.render(
        <StrictMode>
          <LiveEarningsHero
            schedule={{ ...schedule }}
            cost={cost}
            masked={masked}
            onConfigure={vi.fn()}
          />
        </StrictMode>,
      ),
    );
  const tick = () => flushSync(() => vi.advanceTimersByTime(1000));
  return { node, root, render, tick };
}
it("never catches up on reveal, foreground or a price edit", () => {
  const { node, root, render, tick } = mount();
  render(40000, true);
  tick();
  expect(node.innerHTML).not.toMatch(/¥|earnings-land|14:30|earnings-digit/);
  render(40000);
  expect(node.textContent).toContain("已覆盖");
  render(40002);
  const hidden = vi.spyOn(document, "hidden", "get");
  for (const value of [true, false]) {
    hidden.mockReturnValue(value);
    flushSync(() => document.dispatchEvent(new Event("visibilitychange")));
    tick();
  }
  render(42000);
  render(39000);
  expect(pulse).not.toHaveBeenCalled();
  root.unmount();
});
it("celebrates a real crossing just once even after raising the target", () => {
  const { node, root, render, tick } = mount();
  render(40000);
  tick();
  expect(node.querySelector(".earnings-flash")).toBeTruthy();
  expect(pulse).toHaveBeenCalledWith("Success", "earnings");
  expect(node.querySelector("[role=status]")?.textContent).toBe(
    "14:30 已覆盖今日成本",
  );
  render(40000, true);
  expect(node.innerHTML).not.toContain("earnings-flash");
  render(40002);
  tick();
  expect(pulse).toHaveBeenCalledTimes(1);
  root.unmount();
  expect(vi.getTimerCount()).toBe(0);
});
it("does not celebrate a wall clock correction that jumps past the target", () => {
  const { root, render, tick } = mount();
  vi.setSystemTime(at("14:29:59") + 86400000);
  render(40000);
  vi.setSystemTime(at("14:29:59") + 86400500);
  tick();
  root.unmount();
  expect(pulse).not.toHaveBeenCalled();
});
it("keeps the same exact second before and after crossing", () => {
  const { node, root, render, tick } = mount(2);
  render(40001);
  tick();
  const result = () => node.querySelector(".earnings-result")!.textContent;
  expect(result()).toContain("预计 14:30:01 回本");
  tick();
  expect(result()).toContain("14:30:01 已覆盖今日成本");
  root.unmount();
});
it("explains a changed same-day cost until masked", () => {
  const { node, root, render, tick } = mount(3);
  render(40000);
  expect(node.textContent).not.toContain("按新成本重算");
  tick();
  render(42000);
  expect(node.textContent).toContain("按新成本重算");
  tick();
  expect(node.textContent).toContain("按新成本重算");
  render(42000, true);
  expect(node.innerHTML).not.toContain("按新成本重算");
  render(42000);
  expect(node.textContent).not.toContain("按新成本重算");
  root.unmount();
});
