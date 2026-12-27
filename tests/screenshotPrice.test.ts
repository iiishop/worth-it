import { it, expect } from "vitest";
import { screenshotPrice } from "../src/services/screenshotPrice";
import { parseOrderScreenshot } from "../src/services/orderScreenshotParser";
import { applyScan, startDraft } from "../src/pages/workflow";

it.each([
  ["到手价 ¥15", "JPY", null],
  ["到手价 ¥15", "CNY", 1500],
  ["到手价 ¥15 JPY", "CNY", null],
  ["到手价 ¥15 JPY", "JPY", 15],
  ["到手价 ¥15.50 JPY", "JPY", null],
  ["到手价 ¥15 USD", "USD", null],
  ["到手价 ¥15 JPY CNY", "JPY", null],
  ["到手价 15", "CNY", null],
] as const)(
  "checks %s against %s before filling the draft",
  (label, currency, expected) => {
    const raw = {
      imageWidth: 480,
      imageHeight: 800,
      lines: ["京东", "合成商品", label].map((text, i) => ({
        text,
        box: { x: 0.3, y: 0.1 + i * 0.055, width: 0.4, height: 0.03 },
      })),
    };
    const order = parseOrderScreenshot(raw);
    const price = screenshotPrice(raw, order, currency);
    expect(price).toBe(expected);
    const draft = startDraft(
      "2026-01-01",
      undefined,
      "other",
      "durable",
      currency,
    );
    expect(
      applyScan(
        draft,
        { ...order, purchasePriceCents: price },
        undefined,
        currency,
      ).paid,
    ).toBe(expected === null ? "" : currency === "JPY" ? "15" : "15.00");
  },
);
it("leaves ambiguous currency and unattached prices empty", () => {
  for (const [text, target] of [
    ["¥15", "CNY"],
    ["JPY", "JPY"],
    ["JPY 25 实付 ¥15", "JPY"],
    ["¥15 JPY", "USD"],
  ] as const) {
    const raw = {
      imageWidth: 480,
      imageHeight: 800,
      lines: [{ text, box: { x: 0.1, y: 0.2, width: 0.6, height: 0.04 } }],
    };
    expect(
      screenshotPrice(raw, { purchasePriceCents: 1500, channel: null }, target),
    ).toBeNull();
    expect(
      screenshotPrice(raw, { purchasePriceCents: null, channel: null }, target),
    ).toBeNull();
  }
});
it.each(["微信支付", "支付宝", null])(
  "retains an unsigned currency only for a known wallet debit %s",
  (channel) => {
    const raw = {
      imageWidth: 480,
      imageHeight: 800,
      lines: [
        { text: "-18.50", box: { x: 0.1, y: 0.1, width: 0.5, height: 0.05 } },
      ],
    };
    const order = {
      itemKind: "instant" as const,
      channel,
      purchasePriceCents: 1850,
    };
    expect(screenshotPrice(raw, order, "CNY")).toBe(channel ? 1850 : null);
    expect(screenshotPrice(raw, order, "JPY")).toBeNull();
  },
);
