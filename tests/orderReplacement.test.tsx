// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Scanner } from "../src/pages/Scanner";
import { applyScan, edit, startDraft, type Draft } from "../src/pages/workflow";
import { parseOrderScreenshot } from "../src/services/orderScreenshotParser";
import { recognizeText } from "../src/services/nativeScreenshot";
import type { OcrResult } from "../src/services/orderScreenshotTypes";

vi.mock("../src/services/nativeScreenshot", () => ({ recognizeText: vi.fn() }));
vi.mock("../src/services/thumbnailCropper", () => ({
  cropThumbnail: async () => ({ dataUrl: "cover-B" }),
}));

function sample(rows: string[]): OcrResult {
  return {
    imageWidth: 480,
    imageHeight: 800,
    lines: ["京东", ...rows, "实付款 CNY 88", "下单时间 2026-01-01"].map(
      (text, i) => ({
        text,
        box: { x: 0.32, y: 0.12 + i * 0.05, width: 0.52, height: 0.026 },
      }),
    ),
  };
}

// A product description must not change the disposition of the payment.
for (const name of [
  "合成耳机",
  "合成餐具3件套",
  "合成手机 vivo X200",
  "合成显示器 1920×1080",
]) {
  for (const info of [
    ["共1件"],
    ["型号 X200", "共1件"],
    ["蓝色 ×1", "共1件"],
  ]) {
    it("accepts " + [name, ...info].join(" / "), () => {
      const r = parseOrderScreenshot(sample([name, ...info]));
      expect(r.reviewReason).toBeFalsy();
      expect(r).toMatchObject({ name, purchasePriceCents: 8800 });
    });
  }
  for (const info of [
    ["合并付款"],
    ["合并支付"],
    ["蓝色 ×2"],
    ["¥44 ×2"],
    ["×", "2"],
    ["数量：2", "共1件"],
  ]) {
    it("requires review " + [name, ...info].join(" / "), () => {
      const r = parseOrderScreenshot(sample([name, ...info]));
      expect(r.reviewReason).toBeTruthy();
      expect(r).toMatchObject({
        purchasePriceCents: null,
        thumbnailCropBox: null,
      });
    });
  }
}

it.each([
  ["合成耳机", "合并", "支付"],
  ["合成耳机", "收货地址", "合并支付"],
  ["合成显示器 1920×1080", "×2"],
])(
  "does not bind a total when order evidence is fragmented or masked: %s / %s",
  (...rows: string[]) => {
    const r = parseOrderScreenshot(sample(rows));
    expect(r.reviewReason).toBeTruthy();
    expect(r).toMatchObject({
      purchasePriceCents: null,
      thumbnailCropBox: null,
    });
  },
);

it.each(["stop", "failure", "empty", "review", "accepted", "edit during scan"])(
  "replace an existing automatic draft: %s",
  async (outcome) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: true }),
    );
    vi.stubGlobal("requestAnimationFrame", () => 1);
    const first = applyScan(
      startDraft("2026-01-02"),
      parseOrderScreenshot(sample(["合成耳机", "蓝色 ×1"])),
      "cover-A",
    );
    const a = { name: "合成耳机", paid: "88.00", image: "cover-A" };
    const node = document.createElement("div");
    const root = createRoot(node);
    let current: Draft = first;
    let resolve!: (r: OcrResult) => void, reject!: (e: Error) => void;
    const job = new Promise<OcrResult>((ok, fail) => {
      resolve = ok;
      reject = fail;
    });
    vi.mocked(recognizeText).mockReturnValueOnce(job);
    const cancelRef = { current: () => {} };
    function Host() {
      const [d, set] = useState(first);
      current = d;
      return (
        <>
          <button
            onClick={() =>
              set((old) => edit(old, { paid: "17", image: "manual" }))
            }
          >
            edit
          </button>
          <Scanner
            d={d}
            set={set}
            cover={null}
            linkEntry={null}
            cancelRef={cancelRef}
            replace={() => {}}
            inbox={{
              waiting: { id: "B", dataUrl: "B" },
              failed: false,
              clearError() {},
              release() {},
              take() {},
            }}
          />
        </>
      );
    }
    async function click(text: string) {
      const button = Array.from(node.querySelectorAll("button")).find(
        (b) => b.textContent === text,
      );
      expect(button).toBeDefined();
      await act(async () => {
        button!.click();
      });
    }
    try {
      await act(async () => {
        root.render(<Host />);
      });
      expect(current).toMatchObject(a);
      await click("用于当前草稿");
      expect(vi.mocked(recognizeText)).toHaveBeenCalledTimes(1);
      expect.soft(current, "pending B").toMatchObject(a);
      if (outcome === "stop") await click("停止识别");
      if (outcome === "edit during scan") await click("edit");
      await act(async () => {
        if (outcome === "failure") reject(new Error("synthetic failure"));
        else if (outcome === "empty")
          resolve({ lines: [], imageWidth: 480, imageHeight: 800 });
        else
          resolve(
            sample(["合成键盘", outcome === "review" ? "蓝色 ×2" : "蓝色 ×1"]),
          );
      });
      if (outcome === "review") {
        expect(current).toMatchObject({
          paid: "",
          image: "",
          name: "合成键盘",
          channel: "京东",
          date: "2026-01-01",
        });
        expect(node.textContent).toContain("订单实付 ¥88.00");
        expect(node.textContent).toContain("确认首件封面");
        expect(node.textContent).toContain("核对单件实付");
      } else if (outcome === "accepted")
        expect(current).toMatchObject({
          name: "合成键盘",
          paid: "88.00",
          image: "cover-B",
        });
      else if (outcome === "edit during scan")
        expect(current).toMatchObject({ paid: "17", image: "manual" });
      else expect(current).toEqual(first);
    } finally {
      await act(async () => {
        root.unmount();
      });
      vi.clearAllMocks();
      vi.unstubAllGlobals();
    }
  },
);
