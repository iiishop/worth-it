// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Detail } from "../src/pages/Detail";
import { library } from "../src/data/library";
import { recordPrice } from "../src/services/priceTracker";
import { recognizeText } from "../src/services/nativeScreenshot";
import { uprightSource } from "../src/services/photo";
import { item } from "./item";

vi.mock("../src/components/detailFlight", () => ({
  useDetailFlight: () => {},
}));
vi.mock("../src/services/nativeScreenshot", () => ({ recognizeText: vi.fn() }));
vi.mock(import("../src/services/photo"), async (original) => ({
  ...(await original()),
  ocrInput: async () => "input",
  uprightSource: vi.fn(async () => "upright"),
}));

const unit = "岚纹花器",
  kit = unit + "套装";
const first = { ...item, name: kit, currentPrice: 3000 };
const second = { ...first, id: "other", name: unit };
function offers(price = "71 元", other = unit) {
  return {
    imageWidth: 900,
    imageHeight: 1500,
    lines: [
      [other, kit],
      ["当前售价", "当前售价"],
      ["26 元", price],
    ].flatMap((row, i) =>
      row.map((text, j) => ({
        text,
        box: {
          x: 0.03 + 0.47 * j,
          y: 0.1 + 0.08 * i,
          width: 0.4,
          height: 0.035,
        },
      })),
    ),
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((ok) => {
    resolve = ok;
  });
  return { promise, resolve };
}

const write = vi.fn<ComponentProps<typeof Detail>["write"]>(
  async (before, after, source) => {
    if (!after || after.currentPrice === undefined || !source)
      throw Error("expected a price edit");
    return (
      (
        await recordPrice(
          before,
          after.currentPrice,
          source,
          after.currentPriceUpdatedAt,
        )
      ).status === "success"
    );
  },
);
let root: ReturnType<typeof createRoot>, node: HTMLDivElement;
function render(current = first) {
  return act(async () => {
    root.render(
      <Detail
        items={[first, second]}
        item={current}
        action={async () => false}
        today="2026-10-14"
        category="陶器"
        busy={false}
        error=""
        hasDraft={false}
        close={vi.fn()}
        openEditor={vi.fn()}
        write={write}
      />,
    );
  });
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  class Observer {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", Observer);
  vi.stubGlobal("IntersectionObserver", Observer);
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: true }),
  );
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  HTMLElement.prototype.scrollIntoView = vi.fn();
  await library.items.bulkPut([first, second]);
  node = document.body.appendChild(document.createElement("div"));
  root = createRoot(node);
  await render();
});
afterEach(async () => {
  await act(async () => root.unmount());
  node.remove();
  await library.items.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
function button(label: string) {
  return Array.from(node.querySelectorAll("button")).find(
    (b) => b.textContent === label,
  );
}
async function click(label: string) {
  expect(button(label)).toBeDefined();
  await act(async () => {
    button(label)!.click();
    if (write.mock.calls.length) await write.mock.results.at(-1)!.value;
  });
}
async function upload(response: Promise<ReturnType<typeof offers>>) {
  vi.mocked(recognizeText).mockReturnValueOnce(response);
  await click("截图识别");
  const input = node.querySelector<HTMLInputElement>(
    '[aria-label="选择商品截图"]',
  )!;
  Object.defineProperty(input, "files", {
    configurable: true,
    value: [new File(["synthetic"], "quote.png")],
  });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
const selected = () =>
  node.querySelector('.scanReview button[aria-pressed="true"]');
it("previews the named offer, persists only on confirmation and preserves acquisition cost", async () => {
  await upload(Promise.resolve(offers()));
  expect(selected()?.textContent).toContain(kit);
  const preview = node.querySelector(".pricePreview")!.textContent;
  expect(preview).toContain(kit + " · 现价 CNY 71.00");
  expect(write).not.toHaveBeenCalled();
  expect(await library.items.get(first.id)).toEqual(first);
  await click("采用现价");
  expect(write).toHaveBeenCalledTimes(1);
  const saved = await library.items.get(first.id);
  expect(saved).toMatchObject({
    name: kit,
    currentPrice: 7100,
    purchasePrice: first.purchasePrice,
  });
  expect(saved?.priceHistory?.at(-1)).toMatchObject({
    priceCents: 7100,
    source: "screenshot_ocr",
  });
  expect(await library.items.get(second.id)).toEqual(second);
});
it.each(["USD 71", "¥71", "duplicate", "no match"])(
  "retains choices without adoption for %s",
  async (value) => {
    if (value === "no match") await render({ ...first, name: "花器" });
    await upload(
      Promise.resolve(
        value === "duplicate"
          ? offers("71 元", kit)
          : offers(value === "no match" ? "71 元" : value),
      ),
    );
    expect(
      node.querySelectorAll(".scanReview button[aria-pressed]"),
    ).toHaveLength(2);
    expect(selected()).toBeNull();
    expect(button("采用现价")).toBeUndefined();
    expect(write).not.toHaveBeenCalled();
  },
);
it("cancels a preview without writing", async () => {
  await upload(Promise.resolve(offers()));
  await click("取消");
  expect(node.querySelector(".scanReview")).toBeNull();
  expect(button("采用现价")).toBeUndefined();
  expect(write).not.toHaveBeenCalled();
});
it("drops a ready preview on an unkeyed item change", async () => {
  await upload(Promise.resolve(offers()));
  expect(selected()).not.toBeNull();
  await render(second);
  expect(node.querySelector(".scanReview")).toBeNull();
  expect(button("采用现价")).toBeUndefined();
  expect(write).not.toHaveBeenCalled();
});
it.each(["recognition", "orientation"])(
  "ignores late %s after A to B to A",
  async (stage) => {
    const ocr = deferred<ReturnType<typeof offers>>(),
      image = deferred<string>();
    if (stage === "orientation")
      vi.mocked(uprightSource).mockReturnValueOnce(image.promise);
    await upload(
      stage === "recognition" ? ocr.promise : Promise.resolve(offers()),
    );
    const signal = vi.mocked(recognizeText).mock.calls.at(-1)![2]!;
    await render(second);
    expect(signal.aborted).toBe(true);
    await render();
    await upload(Promise.resolve(offers("82 元")));
    await act(async () => {
      ocr.resolve(offers());
      image.resolve("late");
    });
    expect(selected()?.textContent).toContain("82.00");
    expect(write).not.toHaveBeenCalled();
  },
);
it("stopping a scan invalidates a late response even on the same item", async () => {
  const task = deferred<ReturnType<typeof offers>>();
  await upload(task.promise);
  await click("停止");
  await upload(Promise.resolve(offers("58 元")));
  await act(async () => task.resolve(offers("99 元")));
  expect(selected()?.textContent).toContain("58.00");
  expect(write).not.toHaveBeenCalled();
  await click("取消");
  expect(await library.items.get(first.id)).toEqual(first);
});
