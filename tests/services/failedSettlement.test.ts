import { expect, it } from "vitest";
import { parseOrderScreenshot } from "../../src/services/orderScreenshotParser";
import { screenshotPrice } from "../../src/services/screenshotPrice";

function receipt(state: string[], reverse = false) {
  const lines = [
    ["付款凭证"],
    state,
    ["商户名称 野桥文具"],
    ["支付金额 49.30 元"],
    ["交易时间 2026-10-03 12:45"],
  ].flatMap((row, i) =>
    row.map((text, j) => ({
      text,
      box: {
        x: j ? 0.57 : 0.04,
        y: 0.06 + i * 0.1,
        width: row.length === 1 ? 0.85 : 0.4,
        height: 0.04,
      },
    })),
  );
  return parseOrderScreenshot({
    imageWidth: 940,
    imageHeight: 1500,
    lines: reverse ? lines.reverse() : lines,
  });
}
const failures = [
  "交易拒付",
  "付款被拒，请换卡",
  "支付被拒绝",
  "交易已经作废",
  "支付无效",
  "付款未通过",
  "扣款不通过",
  "交易遭驳回",
  "交易撤销",
  "支付已撤销",
  "订单已撤单",
  "交易冲正",
  "结算中止",
  "付款终止",
  "交易失败",
  "订单已取消",
  "订单关闭",
  "Payment declined by issuer",
  "Transaction was rejected",
  "Payment void",
  "Transaction voided",
  "Payment invalid",
  "Payment failed",
  "Payment cancelled",
  "Payment canceled",
  "Payment revoked",
];
for (const reverse of [true, false]) {
  it.each([
    ...failures.map((s) => [s]),
    ...[
      "已作废",
      "被拒",
      "无效",
      "不通过",
      "驳回",
      "已撤销",
      "冲正",
      "拒付",
      "撤单",
      "取消",
      "拒绝",
      "终止",
    ].map((s) => ["交易状态", s]),
    ["支付结果", "被拒，请联系发卡方"],
    ["Payment status", "DECLINED"],
    ["交易状态", "voided"],
  ])("vetoes %s reverse=" + reverse, (...state) => {
    const r = receipt(state, reverse);
    expect(r).toMatchObject({
      purchasePriceCents: null,
      name: "野桥文具",
      purchaseDate: "2026-10-03",
      evidence: { paymentStatus: "unpaid" },
    });
    expect(screenshotPrice(r, "CNY")).toBeNull();
    expect(r.evidence?.originalPaidCents).toBeUndefined();
    expect(
      r.fieldReviews?.find((x) => x.code === "unpaid")?.sourceBoxes,
    ).toContainEqual(
      expect.objectContaining({ y: 0.16, x: state.length === 1 ? 0.04 : 0.57 }),
    );
  });
}
it.each([
  "交易成功",
  "交易完成",
  "支付成功",
  "支付成功，如交易失败请联系银行",
  "商品名称 作废文件袋",
  "商户名称 Void Studio",
])("keeps successful payment distinct from %s", (text) => {
  const r = receipt([text]);
  expect(screenshotPrice(r, "CNY")).toBe(4930);
});
