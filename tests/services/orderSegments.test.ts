import { expect, it } from "vitest";
import { parseOrderScreenshot } from "../../src/services/orderScreenshotParser";

function order(...rows: string[]) {
  return parseOrderScreenshot({
    imageWidth: 1000,
    imageHeight: 2000,
    lines: rows.map((text, i) => ({
      text,
      box: { x: 0.35, y: 0.1 + i * 0.04, width: 0.5, height: 0.025 },
    })),
  });
}
it("联系方式分行", () =>
  expect(
    JSON.stringify(
      order(
        "闲鱼",
        "联系方式",
        "幻星乙",
        "虚构市测试路",
        "合成相机",
        "成交价 ¥88",
      ),
    ),
  ).not.toContain("幻星乙"));
it("收货段内带楼号的自提点", () =>
  expect(
    JSON.stringify(order("闲鱼", "收货地址", "星云家居城3号楼", "成交价 ¥88")),
  ).not.toContain("星云家居城"));
it("订单标识首段同行", () =>
  expect(
    JSON.stringify(
      order("淘宝", "合成相机", "订单号: TEST", "SYNTHETIC", "实付款 ¥88"),
    ),
  ).not.toContain("SYNTHETIC"));
it("收货块后恢复渠道", () =>
  expect(
    order(
      "收货信息",
      "幻星乙",
      "虚构市测试路",
      "京东自营",
      "合成相机",
      "实付款 ¥88",
    ).channel,
  ).toBe("京东"));
it("收货块后恢复截断商品", () =>
  expect(
    order(
      "收货信息",
      "幻星乙",
      "虚构市测试路",
      "京东自营",
      "CUKTEC…",
      "数量 ×1，套装",
      "实付款 ¥88",
    ).name,
  ).toBe("CUKTEC…"));
it("合计和优惠共行", () =>
  expect(
    order("淘宝", "合成相机", "合计 ¥100 实付款 ¥88 优惠 -¥12")
      .purchasePriceCents,
  ).toBe(8800));
it("换行实付", () =>
  expect(
    order("淘宝", "合成相机", "合计 ¥100 实付款", "¥88 支付优惠 -¥12")
      .purchasePriceCents,
  ).toBe(8800));
it("收货段与明确边界", () =>
  expect(
    order("收货信息", "幻星乙", "商品信息", "京东自营", "合成相机", "实付 ¥88")
      .channel,
  ).toBe("京东"));
for (const marker of ["收货信息", "联系方式", "联 系 方 式"]) {
  it(`keeps contact fragments off the product card after ${marker}`, () => {
    const r = order(
      "闲鱼",
      marker,
      "幻星丙",
      "虚构市测试路",
      "合成相机",
      "成交价 ¥88",
    );
    expect(r).toMatchObject({
      name: "合成相机",
      suggestedCategoryId: "digital",
      purchasePriceCents: 8800,
    });
    if (r.thumbnailAnchor)
      expect(r.thumbnailAnchor.textBox.y).toBeCloseTo(0.26);
  });
}
for (const location of [
  "合成家居城３号楼",
  "合成家居城2号院",
  "合成家居城5号门",
]) {
  it(`does not turn a location into an item or a crop: ${location}`, () => {
    expect(order("闲鱼", "收货地址", location, "成交价 ¥88")).toMatchObject({
      name: null,
      storeName: null,
      skuSpec: null,
      suggestedCategoryId: null,
      modelHints: [],
      thumbnailCropBox: null,
      purchasePriceCents: 8800,
    });
  });
}
for (const id of ["订单编号", "交易号：SYN", "物流单号: SYN"]) {
  it(`keeps continuations out of SKU after ${id}`, () => {
    const r = order("淘宝", "合成相机", id, "SYN-TH", "ETIC", "实付款 ¥88");
    expect(r).toMatchObject({
      name: "合成相机",
      skuSpec: null,
      purchasePriceCents: 8800,
    });
    expect(JSON.stringify(r)).not.toContain("SYN");
  });
}
it("recovers the merchant and a numbered product after a destination", () => {
  const r = order(
    "收货信息",
    "幻星丙",
    "虚构市测试路",
    "京东自营",
    "合成 1号耳机",
    "实付 ¥88",
  );
  expect(r).toMatchObject({
    channel: "京东",
    name: "合成 1号耳机",
    purchasePriceCents: 8800,
  });
});
it("does not use a destination containing a platform name as a merchant", () => {
  const r = order(
    "收货信息",
    "京东家居体验店",
    "虚构市测试路",
    "合成相机",
    "实付 ¥88",
  );
  expect(r).toMatchObject({
    channel: null,
    storeName: null,
    name: "合成相机",
    purchasePriceCents: 8800,
  });
});

it.each(["配送信息", "配送地址", "联络人", "收件人", "自提点", "寄件信息"])(
  "does not promote %s fragments after a payment",
  (marker) => {
    const result = order(
      "淘宝",
      marker,
      "合成乙",
      "实付款 ¥88",
      "星河门店",
      "未知文字",
    );
    expect(result).toMatchObject({
      name: null,
      skuSpec: null,
      storeName: null,
      thumbnailCropBox: null,
      purchasePriceCents: 8800,
    });
  },
);
it.each([
  "京东家居城",
  "自提柜 1号耳机",
  "家居中心3栋",
  "鞋城三号院",
  "手机城 12 号 门",
  "合成家居城A座",
  "京东自营3号楼",
])("preserves address evidence in %s", (location) => {
  expect(order("收货信息", location, "实付 ¥88")).toMatchObject({
    name: null,
    channel: null,
    storeName: null,
    thumbnailCropBox: null,
    suggestedCategoryId: null,
    purchasePriceCents: 8800,
  });
});
it("retains geometry of a split identifier inside an otherwise valid card", () => {
  const rows = ["淘宝", "合成耳机…", "订单号: SYN", "AB123", "实付 ¥88"];
  const result = parseOrderScreenshot({
    imageWidth: 1000,
    imageHeight: 2000,
    lines: rows.map((text, i) => ({
      text,
      box: {
        x: i === 3 ? 0.05 : 0.35,
        y: 0.1 + i * 0.035,
        width: 0.15,
        height: 0.02,
      },
    })),
  });
  expect(result).toMatchObject({
    name: "合成耳机…",
    skuSpec: null,
    modelHints: [],
    thumbnailCropBox: null,
    purchasePriceCents: 8800,
  });
});
it("stops a wrapped ID at an explicit card even with a Latin title", () => {
  expect(
    order("物流单号: SYN", "ABC / 123", "京东自营", "Alpha Pro", "实付款 ¥88"),
  ).toMatchObject({
    channel: "京东",
    storeName: "京东自营",
    name: "Alpha Pro",
  });
});

it.each(["规格:黑色", "蓝色 XL"])(
  "recovers a product supported by %s",
  (spec) => {
    expect(
      order("联系方式", "合成乙", "合成相机", spec, "实付 ¥88"),
    ).toMatchObject({ name: "合成相机", purchasePriceCents: 8800 });
  },
);
it("does not reopen a private span for an unconfirmed merchant followed by a name", () => {
  expect(
    order(
      "收货信息",
      "京东自营",
      "幻星甲",
      "虚构市测试路",
      "合成相机",
      "实付 ¥88",
    ),
  ).toMatchObject({ name: "合成相机", channel: null, storeName: null });
});
it("keeps amount-only rows inside protected spans out of title and model inference", () => {
  expect(order("淘宝", "订单号: SYN", "CUKTEC", "实付", "88.00")).toMatchObject(
    { name: null, purchasePriceCents: 8800, modelHints: [] },
  );
});
it("recognizes a payment split from its value after sensitive data", () => {
  expect(order("闲鱼", "联系方式", "合成乙", "成交价", "88.00")).toMatchObject({
    name: null,
    purchasePriceCents: 8800,
  });
});
