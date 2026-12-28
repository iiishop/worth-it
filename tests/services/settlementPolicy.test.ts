import { expect, it } from "vitest";
import { parseOrderScreenshot } from "../../src/services/orderScreenshotParser";

function receipt(
  state: string,
  amount = "交易金额 55 元",
  date = "交易时间",
  reverse = false,
  merchant = "商户名称 雨澄纸品",
) {
  const lines = [
    "消费凭证",
    state,
    merchant,
    amount,
    date + " 2026-08-05 15:22",
  ].flatMap((s, i) =>
    s
      .split("|")
      .filter(Boolean)
      .map((text, j, row) => ({
        text,
        box: {
          x: 0.03 + (0.93 * j) / row.length,
          y: 0.05 + 0.12 * i,
          width: 0.9 / row.length,
          height: 0.04,
        },
      })),
  );
  return parseOrderScreenshot({
    imageWidth: 900,
    imageHeight: 1400,
    lines: reverse ? lines.reverse() : lines,
  });
}
it.each([
  "交易状态：风控审核中",
  "支付结果|授权成功",
  "订单状态|待确认",
  "当前状态：已挂起",
  "付款状态：--",
  "支付状态",
  "交易结果：等待复核",
  "结算状态：流转至下一阶段",
  "授权结果：成功",
  "Status: On hold",
  "Result|In review",
  "支付状态：预授权",
  "预授权成功",
  "交易待确认",
  "交易已挂起",
  "授权成功",
  "Payment status: Pending",
  "支付结果：支付成功（审核中）",
])("withholds even explicit cash on unresolved %s", (s) => {
  const r = receipt(s, "实付 55 元", "付款时间");
  expect(r).toMatchObject({
    purchasePriceCents: null,
    evidence: { paymentStatus: "unknown" },
  });
  expect(r.evidence?.originalPaidCents).toBeUndefined();
  expect(
    r.fieldReviews?.some(
      (v) => v.reason.includes("状态") && v.sourceBoxes.length,
    ),
  ).toBe(true);
});
it.each([
  "支付状态：余额不足",
  "付款已撤回",
  "货到付款",
  "交易未完成",
  "交易成功（扣款失败）",
])("unsettled %s", (s) => {
  const r = receipt(s, "实付 55 元");
  expect(r).toMatchObject({
    purchasePriceCents: null,
    evidence: { paymentStatus: "unpaid" },
  });
  expect(r.evidence?.originalPaidCents).toBeUndefined();
});
it.each(["已签收", "已发货", "已送达", "发货", "订单状态：已签收"])(
  "fulfilment %s is independent",
  (s) => {
    for (const label of ["应付", "交易金额", "支付金额"])
      expect(
        receipt(s, label + " 55 元", "支付时间").purchasePriceCents,
      ).toBeNull();
    expect(receipt(s, "实际支付 55 元")).toMatchObject({
      purchasePriceCents: 5500,
      evidence: { paymentStatus: "paid" },
    });
  },
);
it.each([
  "支付已被新桥银行（尾号9631）拒绝",
  "支付已被新桥银行|（尾号9631）|拒绝",
  "支付已被新桥银行拒绝（尾号9631）",
  "支付已被新桥银行拒绝",
])("semantic continuity without disclosing %s", (s) => {
  for (const reverse of [true, false]) {
    const r = receipt(s, undefined, undefined, reverse);
    expect(r).toMatchObject({
      purchasePriceCents: null,
      evidence: { paymentStatus: "unpaid" },
    });
    expect(JSON.stringify(r)).not.toMatch(/9631|新桥银行/);
    expect(r.evidence?.originalPaidCents).toBeUndefined();
    expect(
      r.fieldReviews
        ?.flatMap((f) => f.sourceBoxes)
        .some((b) => b.y === 0.17 && b.x < 0.6),
    ).toBe(false);
  }
});
it.each([
  "已全部退款",
  "全部退款",
  "全额退款",
  "部分退款",
  "退货款已入账",
  "原路退回",
])("records only attested credit %s", (s) => {
  const r = receipt("交易结果：" + s);
  expect(r).toMatchObject({
    purchasePriceCents: null,
    evidence: {
      paymentStatus: s.includes("部分") ? "partial_refund" : "refunded",
      originalPaidCents: 5500,
    },
  });
  expect(r.evidence?.refundCents).toBeUndefined();
  expect(r.evidence?.netCents).toBeUndefined();
});
it.each([
  "支付成功（若付款失败请重试）",
  "交易成功，若交易失败请咨询客服",
  "支付成功|退款规则",
  "交易成功|申请退款",
  "已成交",
  "已入账",
  "Status: Paid",
  "Payment completed",
  "Transaction successful",
])("completed %s", (s) => expect(receipt(s).purchasePriceCents).toBe(5500));
it.each(["交易金额", "支付金额", "付款金额", "消费金额"])(
  "requires independent proof for %s",
  (label) => {
    const amount = label + " 55 元";
    for (const key of ["交易时间", "下单时间", "订单时间"])
      expect(receipt("", amount, key).purchasePriceCents).toBeNull();
    for (const key of ["付款时间", "支付时间", "paid date", "payment date"])
      expect(receipt("", amount, key).purchasePriceCents).toBe(5500);
    expect(
      receipt("", amount, "付款时间", false, "").purchasePriceCents,
    ).toBeNull();
    expect(
      receipt("", label + " ¥55", "付款时间").purchasePriceCents,
    ).toBeNull();
    expect(
      receipt("应付 55 元", amount, "付款时间").purchasePriceCents,
    ).toBeNull();
  },
);
it.each([
  "授权结果：已授权",
  "已授权",
  "支付中",
  "交易状态：已完成，已挂起",
  "交易成功（交易状态未知）",
  "交易状态：退款审核中",
  "退款处理中",
  "交易状态：已完成，退款未完成",
  "退款申请处理中",
  "已申请退款",
  "交易状态：复核退款依据",
  "支付状态：待确认|支付成功",
  "订单状态：已提交",
  "支付状态：只读",
  "支付成功|支付结果：被拒",
  "交易结果：已支付|交易结果：已作废",
])("unresolved or conflicting %s does not prove a debit or refund", (s) => {
  const r = receipt(s, "实际支付 55 元", "付款时间");
  expect(r).toMatchObject({
    purchasePriceCents: null,
    evidence: { paymentStatus: "unknown" },
  });
  expect(r.evidence?.originalPaidCents).toBeUndefined();
});
it.each(["实际支付", "实付", "实收", "实扣"])(
  "an independent charge %s stands without a status slot",
  (label) =>
    expect(receipt("", label + " 55 元").purchasePriceCents).toBe(5500),
);
it("accepts a signed debit independently", () =>
  expect(receipt("", "-CNY 55").purchasePriceCents).toBe(5500));
it.each(["交易状态：部分退款", "已部分退款"])(
  "checks the returned part for %s",
  (state) => {
    const r = receipt(state, "支付金额 55 元|退款金额 12 元");
    expect(r).toMatchObject({
      purchasePriceCents: null,
      evidence: {
        paymentStatus: "partial_refund",
        originalPaidCents: 5500,
        refundCents: 1200,
        netCents: 4300,
      },
    });
  },
);
it.each([
  "支付金额",
  "付款金额",
  "付款方式",
  "预计支付时间",
  "订单支付截止时间",
])("rejects unrelated timestamps %s", (label) => {
  expect(receipt("", "消费金额 55 元", label).purchasePriceCents).toBeNull();
});
it.each(["支付状态：未知", "支付状态：待确认", "收款状态：未知", "Status: --"])(
  "an unresolved event stays unknown despite a payable %s",
  (s) => {
    expect(receipt(s, "应付 55 元")).toMatchObject({
      purchasePriceCents: null,
      evidence: { paymentStatus: "unknown" },
    });
  },
);
it.each(["授权成功", "发货", "订单已完成", "订单完成", "已签收"])(
  "does not settle a payable solely from %s",
  (s) => {
    expect(receipt(s, "应付 55 元").purchasePriceCents).toBeNull();
  },
);
