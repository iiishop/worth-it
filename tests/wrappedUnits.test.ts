import { expect, it } from "vitest";
import { parseOrderScreenshot } from "../src/services/orderScreenshotParser";
import { screenshotPrice } from "../src/services/screenshotPrice";
import { applyScan, startDraft } from "../src/pages/workflow";
it.each([
  ["实付款（日元）", "¥38", ""],
  ["实付款（USD）", "¥38", ""],
  ["实付款（人民币）", "¥38", "38.00"],
  ["实付款", "¥38", ""],
  ["实付款", "¥38 CNY", "38.00"],
  ["实付款", "¥38 日元", ""],
  ["实付款（日元） ¥38", "运费 ¥38", ""],
  ["实付款 JPY", "¥38", ""],
  ["实付款", "¥38.50 日元", ""],
] as const)("CNY draft %s / %s", (label, value, expected) => {
  const source = {
    imageWidth: 480,
    imageHeight: 800,
    lines: ["京东", "合成商品", label, value].map((text, i) => ({
      text,
      box: { x: 0.3, y: 0.1 + i * 0.055, width: 0.4, height: 0.03 },
    })),
  };
  const result = parseOrderScreenshot(source);
  const minor = screenshotPrice(source, result, "CNY");
  const draft = applyScan(startDraft("2026-12-25"), result, undefined, minor);
  expect({ minor, paid: draft.paid }).toEqual({
    minor: expected ? 3800 : null,
    paid: expected,
  });
});
