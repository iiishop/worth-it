import { expect, it } from "vitest";
import { parseOrderScreenshot } from "../../src/services/orderScreenshotParser";
import { screenshotPrice } from "../../src/services/screenshotPrice";

function receipt(state: string[], reverse = false, settled = false) {
  const lines = [
    ["付款凭证"],
    state,
    ...(settled ? [["交易成功"]] : []),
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
  const r = receipt([text], false, true);
  expect(screenshotPrice(r, "CNY")).toBe(4930);
});

const events = [
  ["授权", "未通过"],
  ["支付", "未生效"],
  ["扣款", "未成功"],
  ["交易", "被发卡行拒付"],
  ["交易状态", "渠道拒绝"],
  ["支付结果", "因风控被拒"],
  ["扣费", "没有获得批准"],
  ["付款", "没能付清"],
  ["订单", "尚未成立"],
  ["结算", "未经核准"],
  ["扣款", "未能到账"],
  ["交易", "已被受理方驳回"],
  ["授权", "不予通过"],
  ["支付", "无授权"],
  ["交易", "因余额不足扣款失败"],
  ["交易状态", "银行拒绝"],
  ["支付", "未被批准"],
  ["Payment ", "declined by bank"],
  ["Transaction ", "voided"],
  ["Authorization result: ", "not approved"],
  ["Settlement ", "never completed"],
  ["Debit ", "unsuccessful"],
  ["Payment ", "was not authorized"],
  ["Charge ", "not processed"],
  ["Order ", "unaccepted"],
];
it.each(events)(
  "uses the same status evidence for %s%s in any segmentation",
  (subject, predicate) => {
    for (const reverse of [true, false])
      for (const row of [[subject + predicate], [subject.trim(), predicate]]) {
        const r = receipt(row, reverse);
        expect(r, JSON.stringify(row)).toMatchObject({
          purchasePriceCents: null,
          storeName: "野桥文具",
          purchaseDate: "2026-10-03",
          evidence: { paymentStatus: "unpaid" },
        });
        expect(r.evidence?.originalPaidCents).toBeUndefined();
        expect(
          r.fieldReviews?.find((x) => x.code === "unpaid")?.sourceBoxes,
        ).toContainEqual(
          expect.objectContaining({
            y: 0.16,
            x: row.length === 1 ? 0.04 : 0.57,
          }),
        );
      }
  },
);
it.each([
  "因余额不足扣款失败",
  "被发卡行拒付",
  "因风控被拒",
  "扣费结果:未获批准",
  "支付还未入账",
  "交易没有成功",
  "结算未缴清",
  "订单未结清",
  "支付未能完成",
  "支付未授权",
  "交易不成功，请咨询客服",
  "交易未获银行批准",
  "Payment status: never succeeded",
  "Transaction not settled",
  "payment unpaid",
])("blocks %s", (state) => {
  expect(receipt([state]).purchasePriceCents).toBeNull();
});
it.each([
  ["失败学笔记 ×1"],
  ["商户名称", "不成功茶馆"],
  ["商品名称", "拒付专题"],
  ["交易完成，若扣款失败请咨询"],
  ["支付成功", "若支付不成功请重试"],
  ["交易成功，若支付失败请重试"],
  ["Payment successful, if payment failed contact support"],
  ["支付失败怎么办？"],
  ["如何处理交易不成功"],
  ["付款未成功处理指南"],
])("ignores content and support %s", (...row) => {
  expect(receipt(row, false, true).purchasePriceCents).toBe(4930);
});
it.each([
  "交易失败，若支付异常请联系客服",
  "渠道拒绝",
  "授权结果：被发卡机构拒绝",
  "交易已被银行拒绝",
  "订单状态：未被批准，详情见帮助",
  "Transaction was not successful",
  "Payment has never been processed",
  "扣款被拒（尾号 1234）",
])("prioritises the outcome over secondary text %s", (state) => {
  const r = receipt([state]);
  expect(r.purchasePriceCents).toBeNull();
  const review = r.fieldReviews?.find((x) => x.code === "unpaid");
  expect(review).toBeDefined();
  if (state.includes("尾号")) expect(review?.sourceBoxes).toEqual([]);
  else
    expect(review?.sourceBoxes).toContainEqual(
      expect.objectContaining({ y: 0.16 }),
    );
});
it.each([
  "支付失败指南",
  "交易失败常见问题",
  "支付不成功帮助",
  "支付成功若付款失败请咨询",
  "支付成功，如有疑问请咨询客服",
  "交易成功，若支付失败可申请退款",
  "交易完成，若扣款被拒请重试",
  "商品名称 不成功日记",
  "交易成功，支付金额未到账前请勿重复付款",
])("does not turn guidance or names into a veto %s", (state) => {
  expect(receipt([state], false, true).purchasePriceCents).toBe(4930);
});
it.each([
  "交易未成功，若已退款请查收",
  "扣款失败，若未退款可重试",
  "付款失败，已退款",
  "授权未通过，若未扣款请重试",
])("never invents an original payment for %s", (state) => {
  const r = receipt([state]);
  expect(r.evidence?.paymentStatus).toBe("unpaid");
  expect(r.evidence?.originalPaidCents).toBeUndefined();
  expect(r.purchasePriceCents).toBeNull();
});
