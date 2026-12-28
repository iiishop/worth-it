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
it.each(["账单详情", "支付成功"])(
  "keeps a wallet receipt with reference %s",
  (header) => {
    const r = parse(
      "支付宝",
      header,
      "商户全称 示例餐厅",
      "支付金额 ¥13",
      "支付宝交易号 TEST",
      "付款时间 2026-01-01 08:00",
    );
    expect(r).toMatchObject({
      itemKind: "instant",
      channel: "支付宝",
      storeName: "示例餐厅",
      purchasePriceCents: header === "支付成功" ? 1300 : null,
      occurredTime: "08:00",
    });
  },
);
it.each(["示例超市", "京东超市"])("keeps payment channel for %s", (store) => {
  const r = parse(
    "微信支付",
    "支付成功",
    "商户全称 " + store,
    "支付金额 ¥30",
    "付款时间 2026-01-01 08:00",
  );
  expect(r).toMatchObject({
    itemKind: "instant",
    channel: "微信支付",
    storeName: store,
    purchasePriceCents: 3000,
  });
});
it.each(["支付失败", "支付未成功", "付款未成功", "交易失败", "支付已撤销"])(
  "unsettled %s",
  (status) => {
    const r = parse(
      "微信支付",
      "账单详情",
      "示例餐厅",
      "支付金额 ¥36",
      "当前状态",
      status,
      "创建时间 2026-02-01 12:50",
    );
    expect(r.purchasePriceCents).toBeNull();
  },
);
it.each(["实付金额", "实际支付金额"])("settled %s", (label) => {
  const r = parse(
    "美团外卖",
    "示例餐厅",
    "支付金额 ¥36",
    label + " ¥30",
    "下单时间 2026-02-01 12:50",
  );
  expect(r.purchasePriceCents).toBe(3000);
});
