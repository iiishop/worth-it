// @vitest-environment jsdom
import { it, expect, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Capacitor } from "@capacitor/core";
import { Haptics } from "@capacitor/haptics";
import { setHaptics } from "../src/services/haptics";
import type { PricePoint } from "../src/domain/priceHistory";
vi.mock(import("@capacitor/haptics"), async (original) => ({
  ...(await original()),
  Haptics: { ...(await original()).Haptics, impact: vi.fn() },
}));
it("keeps the purchase baseline, tracks a finger across points and respects live motion and vibration preferences", async () => {
  const query = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", () => query);
  const { PriceTrendChart } = await import("../src/components/PriceTrendChart");
  vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
  const impact = vi.spyOn(Haptics, "impact").mockResolvedValue();
  const node = document.createElement("div");
  const root = createRoot(node);
  const points: PricePoint[] = [
    { source: "purchase", priceCents: 200, recordedAt: "2026-01-01T00:00:00Z" },
    { source: "manual", priceCents: 100, recordedAt: "2026-01-01T01:00:00Z" },
    {
      source: "screenshot_ocr",
      priceCents: 300,
      recordedAt: "2026-01-02T00:00:00Z",
    },
  ];
  try {
    for (const n of [0, 1, 3]) {
      flushSync(() =>
        root.render(
          <PriceTrendChart
            history={Object.freeze(points.slice(0, n))}
            purchasePriceCents={200}
          />,
        ),
      );
      if (n < 2) expect(node.textContent).toContain("再记一次");
    }
    expect(node.querySelector("output")?.textContent).toContain(
      "截图识别 · ¥3.00 · 比购入高 ¥1.00",
    );
    expect(
      node.querySelector("line[stroke-dasharray]")?.getAttribute("y1"),
    ).toBe("50");
    expect(node.querySelector(".trendDraw")).toBeTruthy();
    query.matches = true;
    flushSync(() => query.dispatchEvent(new Event("change")));
    expect(node.querySelector(".trendDraw")).toBeNull();
    const plot = node.querySelector<HTMLElement>(".trendPlot")!;
    plot.setPointerCapture = vi.fn();
    plot.hasPointerCapture = () => true;
    plot.getBoundingClientRect = () => new DOMRect(10, 0, 200, 100);
    function finger(type: string, clientX: number, isPrimary = true) {
      flushSync(() =>
        plot.dispatchEvent(
          new PointerEvent(type, {
            pointerType: "touch",
            isPrimary,
            bubbles: true,
            clientX,
            pointerId: 1,
          }),
        ),
      );
    }
    setHaptics(false);
    finger("pointerdown", 10);
    expect(node.querySelector("output")?.textContent).toContain("与购入价持平");
    expect(impact).not.toHaveBeenCalled();
    setHaptics(true);
    finger("pointermove", 110);
    await vi.waitFor(() =>
      expect(node.querySelector("input")?.value).toBe("1"),
    );
    expect(node.querySelector("output")?.textContent).toContain(
      "手动 · ¥1.00 · 比购入低 ¥1.00",
    );
    expect(impact).toHaveBeenCalledOnce();
    finger("pointerdown", 110);
    finger("pointerdown", 10, false);
    plot.hasPointerCapture = () => false;
    finger("pointermove", 210);
    const range = node.querySelector("input")!;
    expect(range.value).toBe("1");
    flushSync(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(range, "2");
      range.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(node.querySelector("output")?.textContent).toContain("截图识别");
    const flat = points.map((p) => ({ ...p, priceCents: 200 }));
    flushSync(() =>
      root.render(<PriceTrendChart history={flat} purchasePriceCents={200} />),
    );
    expect(node.querySelector("circle")?.getAttribute("cy")).toBe("50");
    expect(node.querySelector("output")?.textContent).toContain("与购入价持平");
  } finally {
    root.unmount();
    setHaptics(false);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
