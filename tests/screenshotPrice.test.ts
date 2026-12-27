import { it, expect } from "vitest";
import { screenshotPrice } from "../src/services/screenshotPrice";
import { parseOrderScreenshot } from "../src/services/orderScreenshotParser";
import { applyScan, startDraft } from "../src/pages/workflow";

it.each([
  ["到手价 ¥15", "JPY", null],
  ["到手价 ¥15", "CNY", null],
  ["到手价 CNY 15", "CNY", 1500],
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
    expect(applyScan(draft, order).paid).toBe(
      expected === null ? "" : currency === "JPY" ? "15" : "15.00",
    );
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
      screenshotPrice(raw, { purchasePriceCents: 1500 }, target),
    ).toBeNull();
    expect(
      screenshotPrice(raw, { purchasePriceCents: null }, target),
    ).toBeNull();
  }
});
it.each(["微信支付", "支付宝", null])(
  "does not infer unsigned currency from a wallet debit %s",
  (channel) => {
    const order = receipt(
      ...(channel ? [channel] : []),
      "账单详情",
      "当前状态 支付成功",
      "-18.50",
      "付款时间 2026-02-03 09:05:30",
    );
    expect(order.purchasePriceCents).toBe(1850);
    expect(screenshotPrice(order, "CNY")).toBeNull();
    expect(order.fieldReviews?.[0].code).toBe("ambiguous_currency");
    expect(screenshotPrice(order, "JPY")).toBeNull();
  },
);

function receipt(...rows: string[]) {
  return parseOrderScreenshot({
    imageWidth: 480,
    imageHeight: 800,
    lines: rows.map((text, i) => ({
      text,
      box: { x: 0.3, y: 0.1 + i * 0.055, width: 0.4, height: 0.03 },
    })),
  });
}
it.each(["支付金额 ¥15", "运费 ¥15", "-¥15"])(
  "never borrows the unit of %s for an unmarked actual debit",
  (other) => {
    const result = receipt("账单详情", "当前状态 支付成功", other, "实付 15");
    expect(result.purchasePriceCents).toBe(1500);
    expect(screenshotPrice(result, "CNY")).toBeNull();
  },
);
it.each([
  ["实付 ¥15 JPY 运费 ¥15 CNY", "JPY"],
  ["实付 ¥15 日圆", "JPY"],
  ["实付 ¥15 日币", "JPY"],
  ["实付 CNY ¥15 JPY", undefined],
  ["实付 ¥15 KRW", undefined],
  ["实付 ¥15 运费 ¥15 JPY", undefined],
  ["实付 CNY 15 运费 ¥15 JPY", "CNY"],
] as const)("binds the price to its own value slot %s", (text, expected) => {
  const result = receipt("京东", "合成商品", text);
  expect(result.purchasePriceCents).toBe(1500);
  expect(result.priceCurrency).toBe(expected);
  expect(screenshotPrice(result, "CNY")).toBe(expected === "CNY" ? 1500 : null);
  expect(screenshotPrice(result, "JPY")).toBe(expected === "JPY" ? 15 : null);
});
it("does not consult the image after choosing the amount", () => {
  const result = receipt("京东", "合成商品", "实付款", "¥15 JPY", "运费 ¥15");
  const raw = {
    imageWidth: 480,
    imageHeight: 800,
    get lines(): never {
      throw Error("image revisited");
    },
  };
  expect(screenshotPrice(raw, result, "JPY")).toBe(15);
  expect(screenshotPrice(raw, result, "CNY")).toBeNull();
});
