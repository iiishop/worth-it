import { it, expect } from "vitest";
import { calculate, quickDraft } from "../src/pages/Quick";
import { edit, startDraft, validate, applyScan } from "../src/pages/workflow";
import { parseOrderScreenshot } from "../src/services/orderScreenshotParser";
const today = "2026-12-27";
it("sums safe integer cents, including explicit zero, never evaluates text", () => {
  expect(calculate("0")).toBe(0);
  expect(calculate("0.10+0.20")).toBe(30);
  expect(calculate("18+5-20")).toBe(300);
  expect(calculate("18-20")).toBe(-200);
  for (const input of [
    "",
    "18+",
    "18.",
    "1.222",
    "90071992547409.91+0.01",
    "2*3",
  ])
    expect(calculate(input)).toBeUndefined();
});
it("separates kind-specific fields, restores a finished draft and preserves hand edits", () => {
  const pack = edit(startDraft(today, undefined, "daily", "consumable"), {
    status: "finished",
    quantity: "3 盒",
    name: "抽纸",
    paid: "10",
    current: "invalid",
  });
  const meal = edit(pack, { kind: "instant", scene: "lunch" });
  const { item, errors } = validate(meal, today);
  expect(errors).toEqual({});
  expect(item.status).toBe("active");
  expect(item.quantity).toBeUndefined();
  expect(item.currentPrice).toBeUndefined();
  expect(quickDraft([item]).order[0]).toBe("lunch");
  expect(
    validate(edit(meal, { kind: "consumable" }), today).item,
  ).toMatchObject({
    status: "finished",
    quantity: "3 盒",
    finishedDate: today,
  });
  const payment = parseOrderScreenshot({
    imageWidth: 320,
    imageHeight: 480,
    lines: ["微信支付", "账单详情", "-18.50", "商户全称", "示例咖啡店"].map(
      (text, i) => ({
        text,
        box: { x: 0.2, y: 0.1 + i * 0.1, width: 0.5, height: 0.05 },
      }),
    ),
  });
  expect(applyScan(meal, payment)).toMatchObject({
    scene: "lunch",
    paid: "10",
    name: "抽纸",
  });
});
it("keeps the opening base in quick drafts and rejects fractional yen", () => {
  expect(quickDraft([], "JPY").baseCurrency).toBe("JPY");
  expect(calculate("20+5", "JPY")).toBe(25);
  expect(calculate("20.01", "JPY")).toBeUndefined();
});
