import { expect, it, vi } from "vitest";
import { Capacitor, CapacitorHttp } from "@capacitor/core";
import { parseOrderScreenshot } from "../../src/services/orderScreenshotParser";

vi.mock(import("@capacitor/core"), async (load) => {
  const core = await load();
  return {
    ...core,
    CapacitorHttp: {
      get: vi.fn(),
      post: vi.fn(),
      patch: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
      request: vi.fn(),
    },
  };
});

it.each(["android", "web"])(
  "processes product photos and orders offline on %s",
  (platform) => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue(platform);
    const fetch = vi.fn();
    const xhr = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("XMLHttpRequest", xhr);
    try {
      const input = {
        imageWidth: 1000,
        imageHeight: 2000,
        imageLabels: [{ label: "Camera", confidence: 0.96 }],
      };
      expect(parseOrderScreenshot({ ...input, lines: [] })).toMatchObject({
        recognitionMode: "product_photo",
        name: "相机",
        suggestedCategoryId: "digital",
      });
      const lines = [
        "京东",
        "收货地址：合成小区",
        "测试相机",
        "实付款 ¥123",
        "下单时间 2026-01-01",
      ].map((text, i) => ({
        text,
        box: { x: 0.35, y: 0.1 + i * 0.12, width: 0.45, height: 0.03 },
      }));
      const result = parseOrderScreenshot({ ...input, lines });
      expect(result).toMatchObject({
        recognitionMode: "order_screenshot",
        name: "测试相机",
        purchasePriceCents: 12300,
      });
      expect(JSON.stringify(result)).not.toContain("合成小区");
      expect(fetch).not.toHaveBeenCalled();
      expect(xhr).not.toHaveBeenCalled();
      for (const fn of Object.values(CapacitorHttp))
        expect(fn).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  },
);
