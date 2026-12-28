import { it, expect } from "vitest";
import { parseOrderScreenshot as parse } from "../../src/services/orderScreenshotParser";
function order(...rows: string[]) {
  return parse({
    imageWidth: 1000,
    imageHeight: 2000,
    lines: rows.map((text, i) => ({
      text,
      box: { x: 0.35, y: 0.1 + i * 0.04, width: 0.5, height: 0.025 },
    })),
  });
}
it("拆行收货信息", () => {
  const r = order(
    "感谢使用闲鱼",
    "收货信息",
    "幻星甲",
    "云朵花园",
    "合成相机",
    "成交价 ¥88",
    "下单时间 2026-02-03",
  );
  expect(r.name).toBe("合成相机");
});
it("拆行订单标识", () => {
  const r = order(
    "淘宝",
    "合成相机",
    "订单号",
    "TEST",
    "SYNTHETIC",
    "实付款 ¥88",
  );
  expect(JSON.stringify(r)).not.toContain("SYNTHETIC");
});
it("银行卡尾号独立行", () => {
  const r = order(
    "淘宝",
    "合成相机",
    "支付方式",
    "虚构银行",
    "(0000)",
    "实付款 ¥88",
  );
  expect(r.skuSpec).toBeNull();
});
it("同排合计与实付", () =>
  expect(
    order("淘宝", "合成相机", "合计 ¥100 实付款 ¥88").purchasePriceCents,
  ).toBe(8800));
it("拆行费用", () =>
  expect(
    order("京东", "合成相机", "运费", "¥6", "实付款", "¥88").purchasePriceCents,
  ).toBe(8800));
it("拼多多免运费", () =>
  expect(
    order("多多支付", "合成相机", "实付 ¥88 (免运费)", "来拼小圈", "实付 ¥99")
      .purchasePriceCents,
  ).toBe(8800));
it("京东带型号标题", () =>
  expect(order("京东自营", "星云 1号耳机", "实付款 ¥88").name).toBe(
    "星云 1号耳机",
  ));
it("交易号分行后商品仍正常", () =>
  expect(order("支付宝交易号", "TEST", "合成相机", "实付 ¥88").name).toBe(
    "合成相机",
  ));
it("收货人标签与店名同尾字", () =>
  expect(
    order("感谢使用闲鱼", "收货地址", "合成星云酒店", "合成相机", "成交价 ¥88")
      .storeName,
  ).toBeNull());
it("收货信息内手机号在姓名前", () =>
  expect(
    JSON.stringify(
      order(
        "感谢使用闲鱼",
        "收货信息",
        "10000000000",
        "幻星甲",
        "虚拟市银河路",
        "合成相机",
        "成交价 ¥88",
      ),
    ),
  ).not.toContain("幻星甲"));
it("同排实付与优惠", () =>
  expect(
    order("淘宝", "合成相机", "商品总价 ¥100", "实付款 ¥88 支付优惠 -¥12")
      .purchasePriceCents,
  ).toBe(8800));

it("keeps an ambiguous delivery block out of all output fields", () => {
  const result = order(
    "京东自营",
    "收 货 信 息",
    "10000000000",
    "幻星甲",
    "云朵花园",
    "合成星云酒店",
    "A123",
    "未知文字",
    "实付款 ¥88",
  );
  expect(result).toMatchObject({
    name: null,
    skuSpec: null,
    modelHints: [],
    thumbnailCropBox: null,
    // A bare heading before a private block has no item or explicit seller label.
    storeName: null,
    purchasePriceCents: 8800,
  });
  expect(JSON.stringify(result)).not.toMatch(/幻星|酒店|云朵|A123|未知文字/);
});
it("anchors the thumbnail only on the product after the entire contact block", () => {
  const result = order(
    "感谢使用闲鱼",
    "收货信息",
    "10000000000",
    "幻星甲",
    "虚拟市银河路",
    "合成相机",
    "成交价 ¥88",
  );
  expect(result.name).toBe("合成相机");
  expect(result.thumbnailCropBox?.y).toBeCloseTo(0.3);
});
it("does not treat contact or identifier fragments after the product as SKU", () => {
  for (const rows of [
    ["收货地址", "合成星云酒店", "幻星甲"],
    ["订单编号", "TEST", "SYNTHETIC", "MORE"],
  ]) {
    const result = order("淘宝", "合成相机", ...rows, "实付款 ¥88");
    expect(result).toMatchObject({
      name: "合成相机",
      skuSpec: null,
      storeName: null,
      purchasePriceCents: 8800,
    });
  }
});
it.each([
  "支付优惠 -¥12 实付款 ¥88 合计 ¥100",
  "原价¥100实付88元优惠12元",
  "合计 ¥100 实付：88.00 支付优惠 -12元",
  "到手 ¥95 实付 ¥88 -¥12",
])("associates labels and amounts independently: %s", (line) => {
  expect(order("淘宝", "合成相机", line).purchasePriceCents).toBe(8800);
});
it("does not use a discount as the value of an empty payment label", () => {
  expect(order("淘宝", "合成相机", "合计 ¥100 实付 优惠 ¥12")).toMatchObject({
    purchasePriceCents: null,
    evidence: { orderTotalCents: 10000, discountCents: 1200 },
  });
  expect(
    order("淘宝", "合成相机", "实付 优惠 ¥12").purchasePriceCents,
  ).toBeNull();
  expect(order("淘宝", "合成相机", "实付 -¥12").purchasePriceCents).toBeNull();
});

it("does not infer a sales channel or a product from the delivery destination", () => {
  const result = order(
    "收货地址",
    "京东家居体验店",
    "星云灯饰广场",
    "幻星甲",
    "合成相机",
    "实付 ¥88",
  );
  expect(result).toMatchObject({
    name: "合成相机",
    channel: null,
    storeName: null,
    skuSpec: null,
  });
});
it("keeps numbered product models with evidence but rejects address numbers", () => {
  expect(order("京东自营", "星云 2号键盘", "实付 ¥88").name).toBe(
    "星云 2号键盘",
  );
  expect(order("京东自营", "虚构路2号键盘", "实付 ¥88").name).toBeNull();
});
it("does not assign a prior total's rank to a later bare amount", () => {
  expect(
    order("淘宝", "测试相机", "合计 ¥100 实付", "¥88").purchasePriceCents,
  ).toBe(8800);
  expect(order("淘宝", "测试相机", "合计 ¥100 实付 -¥5", "¥55")).toMatchObject({
    purchasePriceCents: null,
    evidence: { orderTotalCents: 10000 },
  });
});
