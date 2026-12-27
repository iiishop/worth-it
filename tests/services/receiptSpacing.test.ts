import { it, expect } from "vitest";
import { parseOrderScreenshot } from "../../src/services/orderScreenshotParser";

function sparse(rows: string[], gap = 0) {
  return parseOrderScreenshot({
    imageWidth: 480,
    imageHeight: 800,
    lines: rows.map((text, i) => ({
      text,
      box: {
        x: 0.35,
        y: 0.1 + i * 0.12 + (i >= 5 ? gap : 0),
        width: 0.45,
        height: 0.03,
      },
    })),
  });
}
const wallet = [
  "微信支付",
  "账单详情",
  "当前状态 支付成功",
  "-18.50",
  "商户全称",
  "示例咖啡店",
  "付款时间：2026年2月3日 09:05:30",
];
it("retains the merchant on the regular grid of a shared wallet image", () => {
  expect(sparse(wallet)).toMatchObject({
    storeName: "示例咖啡店",
    quickPreset: "coffee",
    purchasePriceCents: 1850,
    occurredTime: "09:05",
  });
});
it("retains a final wrapped timestamp in the same column", () => {
  expect(
    sparse([
      "美团外卖",
      "店铺：示例餐厅",
      "招牌牛肉面 ×1",
      "优惠 ¥5",
      "实付 ¥22.50",
      "下单时间",
      "2026-02-03 12:15",
    ]),
  ).toMatchObject({
    quickPreset: "lunch",
    purchasePriceCents: 2250,
    occurredTime: "12:15",
  });
});
it("stops at a section break or masked value and preserves the settlement veto", () => {
  expect(sparse(wallet, 0.06).storeName).toBeNull();
  expect(
    sparse(wallet.map((s, i) => (i !== 5 ? s : "银行卡尾号 1234"))).storeName,
  ).toBeNull();
  expect(
    sparse(wallet.map((s, i) => (i !== 5 ? s : "已退款"))).purchasePriceCents,
  ).toBeNull();
});
