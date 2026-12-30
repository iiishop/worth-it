// @vitest-environment jsdom
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vitest";
import { Cycle } from "../src/pages/Journal";
import { item } from "./item";

it("keeps failed reorder input and refreshes defaults on reopening after an edit", async () => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const host = document.createElement("div");
  host.id = "root";
  document.body.append(host);
  const root = createRoot(host);
  const action = vi
    .fn()
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  const render = (price: number) =>
    flushSync(() =>
      root.render(
        <Cycle
          item={{
            ...item,
            itemKind: "consumable",
            status: "finished",
            finishedDate: "2024-03-01",
            purchasePrice: price,
            quantity: "一瓶",
          }}
          today="2024-03-02"
          items={[]}
          busy={false}
          open={vi.fn()}
          action={action}
        />,
      ),
    );
  const click = (name: string) =>
    flushSync(() =>
      [...document.querySelectorAll("button")]
        .find((b) => b.textContent === name)!
        .click(),
    );
  const inputs = () => [...document.querySelectorAll("input")];
  try {
    render(2000);
    click("改价");
    for (const [index, value] of ["32", "两瓶"].entries()) {
      const input = inputs()[index];
      flushSync(() => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    click("确认复购");
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("复购未保存"),
    );
    expect(inputs().map((i) => i.value)).toEqual(["32", "两瓶"]);
    click("取消");
    render(2800);
    click("改价");
    expect(inputs().map((i) => i.value)).toEqual(["28.00", "一瓶"]);
    click("确认复购");
    await vi.waitFor(() => expect(inputs()).toHaveLength(0));
    expect(action).toHaveBeenCalledTimes(2);
  } finally {
    root.unmount();
    host.remove();
    vi.unstubAllGlobals();
  }
});
