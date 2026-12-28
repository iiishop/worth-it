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
    date && date + " 2026-08-05 15:22",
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
it.each(["实际支付", "实付", "实收", "实扣"])(
  "an independent charge %s stands without a status slot",
  (label) =>
    expect(receipt("", label + " 55 元").purchasePriceCents).toBe(5500),
);
it("accepts a signed debit independently", () =>
  expect(receipt("", "-CNY 55").purchasePriceCents).toBe(5500));
function wallet(
  statement: string,
  amount = "支付金额",
  reverse = false,
  scale = 1,
) {
  const lines = [
    "账单详情",
    statement,
    "商戶名称|沉舟工坊",
    amount + "|49.20 元",
    "付款时间|2026-07-05 10:20",
  ]
    .filter(Boolean)
    .flatMap((r, i) =>
      r.split("|").map((text, j, cells) => ({
        text,
        box: {
          x: 0.07 + scale * (0.06 + 0.46 * j),
          y: 0.1 + scale * 0.12 * i,
          width: scale * (cells.length === 1 ? 0.8 : 0.38),
          height: scale * 0.035,
        },
      })),
    );
  return parseOrderScreenshot({
    imageWidth: 960,
    imageHeight: 1600,
    lines: reverse ? lines.reverse() : lines,
  });
}
it.each([
  "收款万",
  "收款户",
  "订单共2件",
  "Order items",
  "Order subtotal",
  "交易类型",
  "订单配送信息",
])("metadata cannot veto a posting %s", (s) => {
  for (const [state, amount] of [
    [s, "实付 55 元"],
    ["交易完成\n" + s, "支付金额 55 元"],
  ]) {
    expect(receipt(state, amount)).toMatchObject({
      purchasePriceCents: 5500,
      evidence: { paymentStatus: "paid" },
    });
  }
});
it.each([
  "",
  "已扣款",
  "支付成功（小额免密）",
  "交易成功，若交易失败请联系客服",
  "备注 自用",
  "账单分类 日常",
  "商品说明 文具",
  "支付方式 零钱",
  "交易类型 消费",
  "积分 3",
  "交易单号 SYN123",
])("corroborated two column receipt %s", (s) => {
  expect(wallet(s)).toMatchObject({
    storeName: "沉舟工坊",
    purchasePriceCents: 4920,
    evidence: { paymentStatus: "paid" },
  });
});
it.each([
  "交易类型|线下",
  "商品说明|文具",
  "附言|礼物",
  "支付方式|储蓄卡",
  "帮助",
  "如何申请退款",
  "人民币",
  "币种|CNY",
])("bound statement context %s", (s) => {
  expect(wallet(s)).toMatchObject({ purchasePriceCents: 4920 });
});
it.each([
  "",
  "已签收",
  "已送达",
  "已发货",
  "交易状态：",
  "周末到店领取赠品",
  "收款户",
  "Order items",
])("reads a completed receipt without payment proof %s", (note) => {
  for (const reverse of [true, false]) {
    for (const [amount, date] of [
      ["交易金额", "下单时间"],
      ["支付金额", "交易时间"],
      ["消费金额", "订单时间"],
      ["付款金额", "交易时间"],
    ]) {
      expect(receipt(note, amount + " 55 元", date, reverse)).toMatchObject({
        storeName: "雨澄纸品",
        purchasePriceCents: 5500,
        priceCurrency: "CNY",
        purchaseDate: "2026-08-05",
        occurredTime: "15:22",
      });
    }
    expect(wallet(note, "支付金额", reverse, 0.8)).toMatchObject({
      storeName: "沉舟工坊",
      purchasePriceCents: 4920,
    });
  }
});
it("reads the amount independently of missing merchant and date", () => {
  expect(receipt("", "支付金额 55 元", "", false, "").purchasePriceCents).toBe(
    5500,
  );
});
it("keeps arithmetic and redacts references", () => {
  const r = receipt("原价 60 元\n优惠 5 元\n交易单号 SYN123");
  expect(r.evidence).toMatchObject({
    originalCents: 6000,
    discountCents: 500,
    arithmeticVerified: true,
  });
  expect(JSON.stringify(r)).not.toContain("SYN123");
});
it("reviews contradictory totals", () => {
  expect(receipt("原价 60 元\n优惠 8 元").purchasePriceCents).toBeNull();
});
it("leaves a bare yen sign ambiguous", () => {
  const r = receipt("已签收", "支付金额 ¥55");
  expect(r.priceCurrency).toBeFalsy();
  expect(r.fieldReviews?.some((v) => v.code === "ambiguous_currency")).toBe(
    true,
  );
});
it("keeps an unallocated order total separate from its product", () => {
  const r = receipt(
    "订单详情\n订单共2件\n商品名称|羊毛披肩",
    "实付 55 元",
    "下单时间",
  );
  expect(r).toMatchObject({ purchasePriceCents: null, orderTotalCents: 5500 });
});
it("uses the value beside a damaged payee label", () => {
  expect(
    receipt("", "支付金额|55 元", "交易时间", true, "收款万|青禾商行"),
  ).toMatchObject({ storeName: "青禾商行", purchasePriceCents: 5500 });
});
