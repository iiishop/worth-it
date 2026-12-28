// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { Editor } from "../src/pages/Editor";
import { ScanReview } from "../src/pages/Scanner";
import {
  startDraft,
  applyScan,
  commit,
  type Draft,
} from "../src/pages/workflow";
import { library } from "../src/data/library";
import { parseOrderScreenshot } from "../src/services/orderScreenshotParser";
import type { ItemRecord } from "../src/domain/model";
let root: ReturnType<typeof createRoot>, node: HTMLDivElement;
const today = "2026-06-18";
function parse(...rows: string[]) {
  return parseOrderScreenshot({
    imageHeight: 1400,
    imageWidth: 850,
    lines: rows.map((text, i) => ({
      text,
      box: { x: 0.1, y: 0.05 + i * 0.07, height: 0.033, width: 0.7 },
    })),
  });
}
beforeEach(async () => {
  await library.initialize();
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
  node = document.body.appendChild(document.createElement("div"));
  root = createRoot(node);
});
afterEach(async () => {
  await act(async () => root.unmount());
  node.remove();
  await library.items.clear();
  vi.unstubAllGlobals();
});
it.each(["name", "purchasePriceCents"] as const)(
  "opens the cropped source for missing %s",
  async (field) => {
    const r =
      field === "name"
        ? parse("付款凭证", "结算全称", "实际支付 53 元", "持有人 合成甲")
        : parse("订单详情", "青瓷台灯", "原价 72 元", "优惠 19 元");
    const missing = r.fieldReviews?.find((v) => v.field === field);
    expect(missing?.code).toBe("missing");
    expect(missing!.sourceBoxes.length).toBeGreaterThan(0);
    expect(
      missing!.sourceBoxes.some((b) => b.y === 0.26 && field === "name"),
    ).toBe(false);
    await act(async () =>
      root.render(
        <ScanReview
          result={r}
          url="data:image/png;base64,AA"
          currency="CNY"
          select={vi.fn()}
          confirmed={field === "name"}
        />,
      ),
    );
    expect(node.textContent).toContain(field === "name" ? "名称" : "实付");
    const buttons = Array.from(node.querySelectorAll("button")).filter(
      (b) => b.textContent === "查看原图位置",
    );
    expect(buttons).toHaveLength(1);
    await act(async () => buttons[0].click());
    expect(node.querySelectorAll("canvas").length).toBe(
      missing!.sourceBoxes.length,
    );
    expect(node.textContent).toContain("原图 · 距顶部");
  },
);
async function mount(draft: Draft) {
  const write = vi.fn(async (row: ItemRecord) => {
    await commit(library, draft.base, row);
    return true;
  });
  await act(async () =>
    root.render(
      <Editor
        key={draft.base ? "edit" : "add"}
        draft={draft}
        save={write}
        inbox={{
          failed: false,
          take: vi.fn(),
          clearError: vi.fn(),
          release: vi.fn(),
        }}
        today={today}
        categories={[]}
        busy={false}
        error=""
        close={vi.fn()}
        saveFlow={vi.fn()}
      />,
    ),
  );
  return write;
}
it.each(["雨溪工坊", ""])(
  "persists the merchant correction %j and reopens the stored record",
  async (value) => {
    const parsed = parse("交易凭证", "收款商户 山岭文房", "实付 53 元");
    const draft = applyScan(startDraft(today), parsed);
    const write = await mount(draft);
    const input = () =>
      document.querySelector<HTMLInputElement>('input[name="storeName"]');
    expect(input()?.value).toBe("山岭文房");
    expect(input()?.closest("label")?.textContent).toContain("商户/店铺");
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input(), value);
      input()!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(input()?.value).toBe(value);
    expect(write).not.toHaveBeenCalled();
    await act(async () => {
      Array.from(document.querySelectorAll("button"))
        .find((b) => b.textContent === "记一笔")!
        .click();
      await write.mock.results[0]?.value;
    });
    expect(write).toHaveBeenCalledTimes(1);
    const row = await library.items.get(draft.id);
    expect(row?.storeName).toBe(value || undefined);
    expect(row).toMatchObject({ name: "山岭文房", purchasePrice: 5300 });
    await mount(startDraft(today, row));
    expect(input()?.value ?? "").toBe(value);
  },
);
it("keeps the optional merchant field out of unscanned new drafts", async () => {
  await mount(startDraft(today));
  expect(document.querySelector('input[name="storeName"]')).toBeNull();
});
