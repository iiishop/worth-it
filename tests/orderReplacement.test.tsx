// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Scanner } from "../src/pages/Scanner";
import { applyScan, edit, startDraft, type Draft } from "../src/pages/workflow";
import {
  entryTask,
  type EntryResult,
} from "../src/services/visionTasks/entryTask";
import { runVisionTask } from "../src/services/vision/client";
import { cropNormalizedRegion } from "../src/services/vision/crop";
vi.mock("../src/services/vision/client", () => ({ runVisionTask: vi.fn() }));
vi.mock("../src/services/vision/config", () => ({
  loadVisionConfig: () => ({
    baseUrl: "https://example.org",
    model: "fixture",
    apiKey: "synthetic",
  }),
}));
vi.mock("../src/services/vision/imagePrep", () => ({
  prepareVisionImage: async () => ({
    sourceDataUrl: "B",
    width: 480,
    height: 800,
  }),
}));
vi.mock("../src/services/vision/crop", async (original) => ({
  ...(await original<typeof import("../src/services/vision/crop")>()),
  cropNormalizedRegion: vi.fn(async (_: unknown, box: unknown) =>
    box ? "cover-B" : null,
  ),
}));
const sample = (names: string[]) =>
  entryTask.parseOutput(
    {
      kind: "order",
      items: names.map((name, i) => ({
        name,
        skuSpec: i ? "小号" : "长锋",
        imageRegion: { x: 0.05, y: 0.16, width: 0.2, height: 0.12 },
      })),
      sensitiveRegions: [],
      ...(names.length && {
        currency: "CNY" as const,
        paidAmount: "88",
        channel: "京东",
        orderDate: "2026-01-01",
      }),
    },
    { taskId: "entry", model: "fixture" },
  );
it.each([
  "switch twice",
  "stop",
  "failure",
  "empty",
  "review",
  "accepted",
  "edit during scan",
])("replace an existing automatic draft: %s", async (outcome) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: true }),
  );
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const first = applyScan(
    startDraft("2026-01-02"),
    sample(["合成耳机"]),
    "cover-A",
  );
  const a = { name: "合成耳机", paid: "88.00", image: "cover-A" };
  const node = document.createElement("div");
  const root = createRoot(node);
  let current: Draft = first;
  let resolve!: (r: EntryResult) => void, reject!: (e: Error) => void;
  const job = new Promise<EntryResult>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  vi.mocked(runVisionTask).mockReturnValueOnce(job);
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
          setSwitching={() => {}}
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
    expect(runVisionTask).not.toHaveBeenCalled();
    await click("发送并识别");
    expect(vi.mocked(runVisionTask)).toHaveBeenCalledTimes(1);
    expect.soft(current, "pending B").toMatchObject(a);
    if (outcome === "stop") await click("停止识别");
    if (outcome === "edit during scan") await click("edit");
    await act(async () => {
      if (outcome === "failure") reject(new Error("synthetic failure"));
      else
        resolve(
          sample(
            outcome === "switch twice"
              ? ["琉璃描笔", "硫化砚台"]
              : outcome === "empty"
                ? []
                : outcome === "review"
                  ? ["合成键盘", "其他"]
                  : ["合成键盘"],
          ),
        );
    });
    if (outcome === "switch twice") {
      expect(current).toMatchObject({
        name: "琉璃描笔",
        skuSpec: "长锋",
        paid: "",
        image: "cover-B",
      });
      const crop = vi.mocked(cropNormalizedRegion);
      let release!: () => void;
      crop.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = () => resolve("late");
          }),
      );
      await click("2 · 硫化砚台");
      await click("1 · 琉璃描笔");
      await act(async () => release());
      expect(current).toMatchObject({
        name: "琉璃描笔",
        skuSpec: "长锋",
        paid: "",
        image: "cover-B",
      });
      crop.mockResolvedValueOnce(null);
      await click("2 · 硫化砚台");
      expect(current).toMatchObject({
        name: "硫化砚台",
        skuSpec: "小号",
        paid: "",
        image: "",
      });
      await click("edit");
      await click("1 · 琉璃描笔");
      expect(current).toMatchObject({
        name: "琉璃描笔",
        skuSpec: "长锋",
        paid: "17",
        image: "manual",
      });
    } else if (outcome === "review") {
      expect(current).toMatchObject({
        paid: "",
        image: "cover-B",
        name: "合成键盘",
        channel: "京东",
        date: "2026-01-01",
      });
      expect(node.textContent).toContain("订单实付 ¥88.00");
      expect(node.textContent).toContain("微调裁剪");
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
});
