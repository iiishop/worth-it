import { expect, it } from "vitest";
import { parseOrderScreenshot } from "../../src/services/orderScreenshotParser";
function parse(...texts: string[]) {
  return parseOrderScreenshot({
    imageWidth: 800,
    imageHeight: 1600,
    lines: texts.map((text, i) => ({
      text,
      box: { x: 0.3, y: 0.08 + i * 0.05, width: 0.5, height: 0.03 },
    })),
  });
}
it.each([
  ["JD", "JD", "支付成功"],
  ["订单详情", "", "支付宝", "支付宝交易号 TEST"],
  ["闲鱼", "闲鱼", "支付成功"],
] as const)("keeps product channel %s", (header, channel, ...details) => {
  const r = parse(
    header,
    "示例相机",
    "实付 ¥80",
    ...details,
    "下单时间 2026-01-01",
  );
  expect(r).toMatchObject({
    channel: channel || null,
    name: "示例相机",
    purchasePriceCents: 8000,
  });
  expect(r.itemKind).not.toBe("instant");
});
it.each([
  [
    "微信支付",
    "当前状态 支付失败",
    "示例咖啡店",
    "支付金额 ¥80",
    "付款时间 2026-01-01 08:00",
  ],
  [
    "支付宝",
    "当前状态 交易关闭",
    "示例餐厅",
    "订单金额",
    "¥80",
    "创建时间 2026-01-01 08:00",
  ],
])("does not attribute an unpaid bill to spending %s", (channel, ...lines) => {
  expect(parse(channel, "账单详情", ...lines).purchasePriceCents).toBeNull();
});
it("does not treat a dish price as the final bill", () => {
  expect(
    parse(
      "美团外卖",
      "示例餐厅",
      "牛肉面 ×1",
      "¥20",
      "配送费",
      "¥3",
      "下单时间 2026-01-01 12:00",
    ).purchasePriceCents,
  ).toBeNull();
});
it.each([
  ["付款金额 ¥15", "实付 ¥12"],
  ["实付 ¥12", "付款金额 ¥15"],
])("uses final payment with %s first", (a, b) => {
  expect(
    parse(
      "微信支付",
      "账单详情",
      "商户全称：示例咖啡店",
      a,
      b,
      "付款时间 2026-01-01 08:00",
    ).purchasePriceCents,
  ).toBe(1200);
});
