import { completed } from "../../src/services/ocr/fields";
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
    ...state.split("\n"),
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
it.each(["支付状态：余额不足", "付款已撤回", "货到付款", "交易未完成"])(
  "unsettled %s",
  (s) => {
    const r = receipt(s, "实付 55 元");
    expect(r).toMatchObject({
      purchasePriceCents: null,
      evidence: { paymentStatus: "unpaid" },
    });
    expect(r.evidence?.originalPaidCents).toBeUndefined();
  },
);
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
  "交易成功（扣款失败）",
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

it.each([
  "支付中，请稍候",
  "扣款排队中",
  "支付受限",
  "付款暂停",
  "交易核验中",
  "资金冻结",
  "结算延期",
  "收款需线下查验",
  "款项留置",
  "订单转人工",
  "扣费等待回执",
  "Transaction quarantined",
  "Payment awaiting clearance",
  "核验中，请稍后",
  "待复核",
  "次日到账",
  "under review",
  "Processing",
  "on hold",
  "suspended",
  "not captured",
  "暂未扣款",
  "款项待扣",
  "支付|中，请稍候",
  "支付|异常",
  "交易|冻结中",
  "支付\n中，请稍候",
])("never uses wallet fallback for %s", (s) => {
  for (const reverse of [true, false]) {
    const r = receipt(s, undefined, "付款时间", reverse);
    expect(r.purchasePriceCents).toBeNull();
    expect(r.evidence?.originalPaidCents).toBeUndefined();
    expect(r.fieldReviews?.length).toBeGreaterThan(0);
  }
});
it.each([
  "交易成功（延迟入账）",
  "支付完成（次日扣款）",
  "交易状态：成功（待入账）",
  "交易成功|（暂未扣款）",
  "交易成功，暂未扣款",
  "交易状态：成功|（款项待扣）",
  "交易成功\n（暂未扣款）",
  "交易成功\n（人工校验）",
  "交易成功（免密）（资金冻结）",
  "支付成功（信用卡审核）",
  "已支付(转待办）",
  "交易成功（风控复核）",
  "付款成功，另行查验",
  "Payment successful (funds frozen)",
  "已完成（免密，延迟入账）",
  "交易成功（若失败请重试）（陌生批注）",
])("unverified qualification overrides completion %s", (s) => {
  expect(completed.test(s.replace(/[|\n]/g, ""))).toBe(false);
  for (const reverse of [true, false]) {
    const r = receipt(s, "实付 55 元", "支付时间", reverse);
    expect(r).toMatchObject({
      purchasePriceCents: null,
      evidence: { paymentStatus: "unknown" },
    });
    expect(r.evidence?.originalPaidCents).toBeUndefined();
  }
});
it.each([
  "付款成功（免密）",
  "已支付 (成功)",
  "交易完成 款项已由对方签收",
  "支付成功 电子凭单已生成",
  "交易状态:已完成 · 已同步",
  "支付结果 已支付 本笔交易已确认",
  "交易成功，若交易失败请联系客服",
  "交易成功（实时到账）",
  "交易成功（小额免密）",
  "Payment completed (thank you)",
])("verified statement %s", (s) => {
  expect(completed.test(s)).toBe(true);
  expect(receipt(s).purchasePriceCents).toBe(5500);
});
it.each([
  "",
  "支付宝",
  "交易回单",
  "订单编号",
  "支付安全",
  "收款方信息",
  "支付渠道",
  "Payment details",
])("retains corroborated wallet debit with metadata %s", (s) =>
  expect(receipt(s, undefined, "支付时间").purchasePriceCents).toBe(5500),
);

it.each([
  "交易成功|（免密）|（外部校验）",
  "交易成功|另行查验",
  "付款成功|（指纹）|（暂未扣款）",
  "付款成功（已确认），款项冻结",
  "支付成功|，待扣款",
  "支付结果|已完成|（未入账）",
  "交易|成功|（延期）",
  "交易成功（未生效）",
  "付款成功|（小额免密）|（后续核对）",
  "交易成功（****1234，待审核）",
  "支付成功（若有疑问请联系客服，资金冻结）",
])("requires every segment to be safe %s", (s) => {
  for (const reverse of [true, false]) {
    const r = receipt(s, undefined, "支付时间", reverse);
    expect(r).toMatchObject({
      purchasePriceCents: null,
      evidence: { paymentStatus: "unknown" },
    });
  }
});
it.each([
  "支付成功（尾号****1234）",
  "付款成功（信用卡尾号1234）",
  "交易状态|成功|（免密）",
  "交易成功（已确认）（实时到账）",
  "付款成功（指纹支付）",
])("recognizes benign remarks %s", (s) => {
  expect(receipt(s).purchasePriceCents).toBe(5500);
});
