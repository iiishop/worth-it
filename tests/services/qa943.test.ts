import { expect, it } from "vitest";
import { parseOrderScreenshot as order } from "../../src/services/orderScreenshotParser";
import { parseHoldingScreenshot as holdings } from "../../src/services/holdingScreenshotParser";
function image(rows: string[]) {
  return {
    imageWidth: 1000,
    imageHeight: 1600,
    lines: rows.flatMap((line, i) =>
      line.split("|").map((text, j) => ({
        text,
        box: {
          x: 0.08 + j * 0.18,
          y: 0.05 + i * 0.12,
          width: line.includes("|") ? 0.16 : 0.45,
          height: 0.04,
        },
      })),
    ),
  };
}
it.each(["等待买家付款", "扣款失败", "剩余支付时间 03:26", "待付款"])(
  "does not fill a purchase from a request for payment (%s)",
  (state) => {
    const result = order(
      image([
        "订单详情",
        state,
        "青岚方盘",
        "应付 73 元",
        "下单时间 2026-05-01",
      ]),
    );
    expect(result.purchasePriceCents).toBeNull();
  },
);
it("keeps a completed purchase", () => {
  expect(
    order(
      image([
        "订单详情",
        "已付款",
        "青岚方盘",
        "实付 73 元",
        "下单时间 2026-05-01",
      ]),
    ),
  ).toMatchObject({
    name: "青岚方盘",
    purchasePriceCents: 7300,
    priceCurrency: "CNY",
  });
});
it("keeps an unambiguous paid unit and date even without an app heading", () => {
  expect(
    order(
      image([
        "交易完成",
        "南陌茶坊",
        "付款时间 2026-04-20 11:30",
        "已付 36 元",
      ]),
    ),
  ).toMatchObject({
    purchasePriceCents: 3600,
    priceCurrency: "CNY",
    purchaseDate: "2026-04-20",
  });
});
it("reads a position card with security identity preceding its labelled measures", () => {
  expect(
    holdings(
      image([
        "持仓明细",
        "蓝山器件 600851",
        "份额 100",
        "成本价 4.50",
        "市值 500",
      ]),
    ),
  ).toMatchObject([
    {
      symbol: "600851",
      name: "蓝山器件",
      shares: "100",
      avgCost: "4.50",
      marketValue: "500",
    },
  ]);
});
it("keeps a table row and excludes following suggestions", () => {
  expect(
    holdings(
      image([
        "持仓明细",
        "名称|代码|市值|份额|成本价",
        "蓝山器件|600851|500|100|4.50",
        "关注列表",
        "紫纳器件|600981|500|100|4.50",
      ]),
    ),
  ).toMatchObject([
    {
      symbol: "600851",
      name: "蓝山器件",
      shares: "100",
      avgCost: "4.50",
      marketValue: "500",
    },
  ]);
});
it("rejects a worked example on a help page", () => {
  expect(
    order(image(["常见问题", "示例：实付 32 元", "请打开订单页查看"]))
      .purchasePriceCents,
  ).toBeNull();
});
