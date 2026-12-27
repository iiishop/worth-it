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

for (const app of ["支付宝", "微信支付"]) {
  for (const heading of ["支付成功", "账单详情"]) {
    it.each(["示例超市", "京东超市"])(
      `${app} ${heading} keeps merchant separate from page identity for %s`,
      (merchant) => {
        const result = parse(
          app,
          heading,
          "商户全称",
          merchant,
          "支付金额 ¥36",
          "实际支付金额",
          "¥30",
          "付款时间 2026-02-01 12:50",
          app === "支付宝" ? "支付宝交易号 SYNTH" : "商户单号 SYNTH",
        );
        expect(result).toMatchObject({
          channel: app,
          itemKind: "instant",
          storeName: merchant,
          purchasePriceCents: 3000,
          occurredTime: "12:50",
          thumbnailCropBox: null,
          modelHints: [],
          skuSpec: null,
        });
        expect(JSON.stringify(result)).not.toContain("SYNTH");
      },
    );
  }
}

for (const status of ["支付未成功", "付款未成功", "支付已撤销", "交易关闭"]) {
  it.each([
    ["before", "当前状态：" + status, "实付 ¥30"],
    ["after", "实付 ¥30", "当前状态", status],
  ])(`${status} vetoes the total %s`, (_, ...fields) => {
    const result = parse(
      "微信支付",
      "账单详情",
      "商户全称 示例餐厅",
      "支付金额 ¥36",
      ...fields,
      "创建时间 2026-02-01 12:50",
    );
    expect(result.purchasePriceCents).toBeNull();
    expect(result.warnings).toContain("partial");
  });
}

const totals: [string, number | null, ...string[]][] = [
  ["inline", 3000, "实际支付金额 ¥30", "支付金额 ¥36"],
  ["wrapped", 3000, "支付金额 ¥36", "实际支付金额", "¥30"],
  ["duplicate", 3000, "实付 ¥30", "实际支付金额 ¥30"],
  ["conflict", null, "实际支付金额 ¥30", "实付 ¥31", "支付金额 ¥36"],
  ["reverse conflict", null, "支付金额 ¥36", "实付 ¥31", "实际支付金额 ¥30"],
];
it.each(totals)("takeout total %s", (_, expected, ...fields) => {
  const result = parse("美团外卖", "示例餐厅", ...fields);
  expect(result.purchasePriceCents).toBe(expected);
});

it.each([
  ["JD", "京东", "微信支付", "支付成功"],
  ["订单详情", "淘宝", "支付宝", "支付宝交易号 SYNTH"],
])("preserves the original order for %s", (header, channel, ...fields) => {
  const result = parse(
    header,
    "示例相机",
    "实付 ¥80",
    ...fields,
    "下单时间 2026-02-01",
  );
  expect(result).toMatchObject({
    channel,
    name: "示例相机",
    purchasePriceCents: 8000,
  });
  expect(result.itemKind).not.toBe("instant");
});
