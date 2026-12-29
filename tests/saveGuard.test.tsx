// @vitest-environment jsdom
import { it, expect, vi, afterEach } from "vitest";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { SaveGuard, useSaveGuard } from "../src/components/SaveGuard";
import { Add, Quick, quickDraft } from "../src/pages/Quick";
import { Display } from "../src/components/Parts";

vi.mock("../src/components/Layer", () => ({
  Layer: ({ children }: { children: React.ReactNode }) => children,
  useBack: () => {},
}));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("consumes a second gesture beyond the sheet exit and through release", () => {
  vi.useFakeTimers();
  const clear = vi.fn(),
    leak = vi.fn();
  const node = document.createElement("div");
  const root = createRoot(node);
  flushSync(() =>
    root.render(
      <div
        onPointerDown={leak}
        onPointerUp={leak}
        onTouchStart={leak}
        onClick={leak}
      >
        <SaveGuard clear={clear} rect={new DOMRect(100, 420, 100, 50)} />
      </div>,
    ),
  );
  const guard = node.querySelector<HTMLElement>(".saveGuard")!;
  guard.setPointerCapture = vi.fn();
  vi.advanceTimersByTime(449);
  expect(clear).not.toHaveBeenCalled();
  for (const type of ["pointerdown", "touchstart", "pointerup", "click"]) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    guard.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    if (type === "pointerdown") vi.advanceTimersByTime(200);
  }
  expect(leak).not.toHaveBeenCalled();
  vi.runAllTimers();
  expect(clear).toHaveBeenCalledOnce();
  root.unmount();
});

it("locks quick submit before busy renders, releasing only on failure", async () => {
  for (const name of ["ResizeObserver", "IntersectionObserver"])
    vi.stubGlobal(
      name,
      class {
        observe() {}
        disconnect() {}
        unobserve() {}
      },
    );
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const node = document.createElement("div");
  const root = createRoot(node);
  const draft = {
    ...quickDraft([]),
    scene: "lunch" as const,
    expression: "18",
  };
  const save = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  flushSync(() =>
    root.render(
      <Display.Provider
        value={{
          baseCurrency: "CNY",
          currencySymbol: "¥",
          owners: [
            {
              id: "self",
              name: "我的",
              isBuiltIn: true,
              icon: "user",
              colorToken: "blue",
              order: 0,
            },
          ],
          categories: [],
        }}
      >
        <Quick
          initial={draft}
          today={draft.date}
          refreshDay={vi.fn()}
          busy={false}
          error=""
          waiting={false}
          close={vi.fn()}
          saveFlow={vi.fn()}
          save={save}
        />
      </Display.Provider>,
    ),
  );
  const button =
    node.querySelector<HTMLButtonElement>('[aria-label="记一笔"]')!;
  button.click();
  button.click();
  expect(save).toHaveBeenCalledTimes(1);
  await Promise.resolve();
  button.click();
  await Promise.resolve();
  button.click();
  expect(save).toHaveBeenCalledTimes(2);
  root.unmount();
});

it("consumes the long press release but lets a new touch reach the note", () => {
  vi.useFakeTimers();
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  const long = vi.fn(),
    short = vi.fn(),
    focus = vi.fn();
  flushSync(() => root.render(<Add label="加号" short={short} long={long} />));
  const add = node.querySelector("button")!;
  add.setPointerCapture = vi.fn();
  const pointer = (type: string) =>
    Object.assign(new MouseEvent(type, { bubbles: true }), {
      isPrimary: true,
      pointerId: 1,
    });
  add.dispatchEvent(pointer("pointerdown"));
  vi.advanceTimersByTime(700);
  expect(long).toHaveBeenCalledOnce();
  const input = document.createElement("input");
  input.onclick = focus;
  node.append(input);
  add.dispatchEvent(pointer("pointerup"));
  const tap = () =>
    input.dispatchEvent(
      new MouseEvent("click", { detail: 1, bubbles: true, cancelable: true }),
    );
  expect(tap()).toBe(false);
  expect(focus).not.toHaveBeenCalled();
  input.dispatchEvent(pointer("pointerdown"));
  tap();
  expect(focus).toHaveBeenCalledOnce();
  expect(short).not.toHaveBeenCalled();
  root.unmount();
  node.remove();
});

it("expires a burst relative to its first press, even with another pointer held", () => {
  vi.useFakeTimers();
  const clear = vi.fn();
  const node = document.createElement("div");
  const root = createRoot(node);
  flushSync(() =>
    root.render(<SaveGuard clear={clear} rect={new DOMRect()} />),
  );
  const guard = node.querySelector<HTMLElement>(".saveGuard")!;
  guard.setPointerCapture = vi.fn();
  vi.advanceTimersByTime(441);
  guard.dispatchEvent(new Event("pointerdown"));
  guard.dispatchEvent(new Event("pointerup"));
  vi.advanceTimersByTime(314);
  guard.dispatchEvent(new Event("pointerdown"));
  vi.advanceTimersByTime(85);
  expect(clear).not.toHaveBeenCalled();
  expect(guard.style.pointerEvents).toBe("");
  vi.advanceTimersByTime(1);
  expect(guard.style.pointerEvents).toBe("none");
  expect(clear).not.toHaveBeenCalled();
  guard.dispatchEvent(new Event("pointercancel"));
  expect(clear).toHaveBeenCalledOnce();
  root.unmount();
});

it("blocks only the opening tap's footprint until the original menu deadline", () => {
  vi.useFakeTimers();
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  function Fixture() {
    const { guard, protect, clear } = useSaveGuard(false);
    return (
      <>
        <button onClick={() => protect(new DOMRect())}>save</button>
        {guard && <SaveGuard rect={guard} clear={clear} />}
        <div className="dock">
          <button className="add" />
        </div>
        <div className="layer">
          <button>cancel</button>
          <div className="createMenu">
            <button />
          </div>
        </div>
      </>
    );
  }
  flushSync(() => root.render(<Fixture />));
  const add = node.querySelector<HTMLElement>(".add")!;
  add.getBoundingClientRect = () => new DOMRect(300, 800, 56, 56);
  const choice = node.querySelector(".createMenu button")!;
  const click = (el: Element, x = 328, detail = 1) =>
    el.dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        detail,
        clientX: x,
        clientY: 828,
      }),
    );
  const open = () => {
    flushSync(() => node.querySelector("button")!.click());
    flushSync(() => vi.advanceTimersByTime(520));
    expect(click(add)).toBe(true);
  };
  try {
    open();
    expect(click(node.querySelector(".layer")!)).toBe(false);
    expect(click(node.querySelector(".layer > button")!)).toBe(false);
    vi.advanceTimersByTime(450);
    expect(click(choice, 331)).toBe(false);
    vi.advanceTimersByTime(70);
    expect(click(choice)).toBe(true);
    open();
    expect(click(choice, 120)).toBe(true);
    open();
    expect(click(choice, 328, 0)).toBe(true);
    open();
    flushSync(() => window.dispatchEvent(new Event("pagehide")));
    expect(click(choice)).toBe(true);
  } finally {
    root.unmount();
    node.remove();
  }
});
