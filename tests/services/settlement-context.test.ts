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
for (const app of ["微信支付", "美团外卖"]) {
  it.each([
    ["失败单行", "当前状态：支付失败（银行卡余额不足）"],
    ["失败换行", "当前状态：支付失败", "银行卡余额不足"],
    ["失败分栏", "当前状态", "支付失败（银行卡余额不足）"],
    ["正常支付", "当前状态：支付成功（银行卡尾号 1234）"],
  ])(app + " %s", (kind, ...status) => {
    const r = parse(
      app,
      "示例餐厅",
      "支付金额 ¥36",
      ...status,
      "创建时间 2026-02-01 12:50",
    );
    expect(JSON.stringify(r)).not.toMatch(/银行|1234/);
    expect(r.purchasePriceCents).toBe(kind === "正常支付" ? 3600 : null);
    if (kind !== "正常支付") expect(r.warnings).toContain("partial");
  });
}
it.each([
  ["微信支付", "账单详情"],
  ["付款方式", "微信支付"],
])("partial bill %s", (a, b) => {
  const r = parse(
    a,
    b,
    "当前状态 支付失败",
    "商户全称 示例餐厅",
    "支付金额 ¥36",
    "创建时间 2026-02-01 12:50",
  );
  expect(r.purchasePriceCents).toBeNull();
  expect(r.warnings).toContain("partial");
});
