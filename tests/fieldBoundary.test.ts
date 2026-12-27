import { it, expect } from "vitest";
import {
  parseHoldingScreenshot,
  parseOrderScreenshot,
} from "../src/services/orderScreenshotParser";
import { screenshotPrice } from "../src/services/screenshotPrice";
function raw(...texts: string[]) {
  return {
    imageWidth: 480,
    imageHeight: 800,
    lines: texts.map((text, i) => ({
      text,
      box: { x: 0.3, y: 0.1 + i * 0.055, width: 0.4, height: 0.03 },
    })),
  };
}
it.each([
  "姓名：合成甲",
  "客户姓名：合成甲",
  "账户姓名：合成甲",
  "股东姓名：合成甲",
  "资金账号：123456",
])("complete %s", (label) => {
  expect(
    parseHoldingScreenshot(
      raw(label, "600519 持仓 20", "美股 AAPL 持仓 2"),
    ).map((r) => r.symbol),
  ).toEqual(["600519", "AAPL"]);
});
it.each([
  "客户姓名：合成甲 | 资金账号：",
  "资金账号： | 股东姓名：合成甲",
  "客户号：１２３４５６；资金账号：",
  "投 资者：",
  "客户号 123456 投 资者：",
  "客户姓名 合成乙 | 资金账号：",
  "客户姓名 合成乙 资金账号：",
  "客户号 123456 投 资者",
  "投 资者 客户号 123456",
])("incomplete %s", (label) => {
  expect(
    parseHoldingScreenshot(
      raw(label, "600123 持仓 20", "美股 AAPL 持仓 2"),
    ).map((r) => r.symbol),
  ).toEqual(["AAPL"]);
});
it.each([
  ["到手价 ¥15 JPY", "JPY", 15],
  ["到手价 ¥15.01 JPY", "JPY", null],
  ["到手价 ¥15 人民币", "CNY", 1500],
  ["到手价 ¥15 日币", "CNY", null],
  ["到手价 ¥15 日圆", "CNY", null],
] as const)("unit %s", (label, target, expected) => {
  const source = raw("京东", "合成商品", label);
  const order = parseOrderScreenshot(source);
  expect(order.purchasePriceCents).not.toBeNull();
  expect(screenshotPrice(source, order, target)).toEqual(expected);
});
it("a different field with the same number does not supply the currency", () => {
  const source = raw("京东", "合成商品", "到手价 ¥15", "运费 15 JPY");
  const order = parseOrderScreenshot(source);
  expect(order.purchasePriceCents).toBe(1500);
  expect(screenshotPrice(source, order, "JPY")).toBeNull();
});
