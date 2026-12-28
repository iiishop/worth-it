import { it, expect } from "vitest";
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

// A trusted metadata label grants only the corresponding fact, never the
// ability to copy a neighbouring fragment into a free-text field.
for (const label of [
  "多多支付",
  "再次拼单",
  "拼单时间 2026-04-02",
  "来拼小圈",
]) {
  for (const marker of ["订单编号: SYN", "物流单号", "收货地址"]) {
    it(`isolates platform evidence: ${marker} / ${label}`, () => {
      const r = order(
        "合成相机",
        "实付 ¥88",
        marker,
        label,
        "SYNTHETIC",
        "合成乙",
      );
      expect(r).toMatchObject({
        channel: "拼多多",
        name: "合成相机",
        skuSpec: null,
        storeName: null,
        purchasePriceCents: 8800,
        modelHints: [],
      });
      if (label.startsWith("拼单时间"))
        expect(r.purchaseDate).toBe("2026-04-02");
    });
  }
}

// Replacing one synthetic destination by another cannot create a merchant,
// category, platform or crop, even if the destination contains product words.
for (const brand of ["京东", "天猫", "拼多多", "淘宝", "闲鱼"]) {
  for (const place of ["家居配送中心", "手机服务站", "家居中转仓"]) {
    it(`ignores destination: ${brand}${place}`, () => {
      const r = order("收货地址", brand + place, "实付 ¥88");
      expect(r).toMatchObject({
        name: null,
        channel: null,
        storeName: null,
        skuSpec: null,
        thumbnailCropBox: null,
        modelHints: [],
        suggestedCategoryId: null,
        purchasePriceCents: 8800,
      });
    });
  }
}

// Formatting or wrapping the same synthetic contact must not change whose
// row is used for the title, category or crop.
for (const phone of [
  ["10000000000"],
  ["+86 10000000000"],
  ["(+86) 100-0000-0000"],
  ["＋８６ １００ ００００ ００００"],
  ["+86", "100", "0000", "0000"],
  ["电话：10000000000"],
  ["100****0000"],
]) {
  it(`keeps the title after the contact: ${phone.join("/")}`, () => {
    const r = order(
      "感谢使用闲鱼",
      "幻星丁",
      ...phone,
      "虚构市测试路",
      "合成相机",
      "成交价 ¥88",
    );
    expect(r).toMatchObject({
      name: "合成相机",
      channel: "闲鱼",
      purchasePriceCents: 8800,
      suggestedCategoryId: "digital",
      storeName: null,
      skuSpec: null,
    });
    if (r.thumbnailAnchor)
      expect(r.thumbnailAnchor.textBox.y).toBeCloseTo(
        0.1 + 0.04 * (phone.length + 3),
      );
  });
}

it("allows a verified merchant following a destination without borrowing its platform", () => {
  const r = order(
    "收货地址",
    "天猫家居配送中心",
    "京东自营",
    "合成 1号耳机",
    "实付 ¥88",
  );
  expect(r).toMatchObject({
    channel: "京东",
    storeName: "京东自营",
    name: "合成 1号耳机",
    purchasePriceCents: 8800,
  });
});
for (const marker of [
  "多多支付",
  "拼单时间 2026-04-02",
  "再次拼单",
  "来拼小圈",
]) {
  it("订单编号后识别 " + marker, () =>
    expect(order("合成相机", "实付 ¥88", "订单编号: SYN", marker).channel).toBe(
      "拼多多",
    ),
  );
}
it("收货地址中含平台和类别", () =>
  expect(order("收货地址", "京东家居配送中心", "实付 ¥88")).toMatchObject({
    name: null,
    channel: null,
    thumbnailCropBox: null,
    purchasePriceCents: 8800,
  }));
it("联系方式后保留商户", () =>
  expect(
    order("联系方式", "幻星丁", "京东超市", "合成耳机", "实付 ¥88"),
  ).toMatchObject({ name: "合成耳机", channel: "京东" }));
it("区号与手机同行", () =>
  expect(
    JSON.stringify(
      order(
        "感谢使用闲鱼",
        "幻星丁",
        "+86 10000000000",
        "虚构市测试路",
        "合成相机",
        "成交价 ¥88",
      ),
    ),
  ).not.toContain("幻星丁"));
it("普通手机同行", () =>
  expect(
    JSON.stringify(
      order(
        "感谢使用闲鱼",
        "幻星丁",
        "10000000000",
        "虚构市测试路",
        "合成相机",
        "成交价 ¥88",
      ),
    ),
  ).not.toContain("幻星丁"));
it("地址后金额", () =>
  expect(
    order("收货信息", "幻星丁", "合计 ¥100 实付款", "¥88 支付优惠 -¥12")
      .purchasePriceCents,
  ).toBe(8800));

it.each([
  ["+86", "1", "00", "00", "00", "00", "00"],
  ["0086", "100", "****", "0000"],
  ["电话：", "+86", "100", "xxxx", "0000"],
  ["（＋８６）１００－００００－００００"],
  ["086", "100••••0000"],
  ["100", "*", "***", "0000"],
])("handles wrapped contact %s", (...parts: string[]) => {
  const r = order("感谢使用闲鱼", "样本甲", ...parts, "合成相机", "成交价 ¥88");
  expect(r).toMatchObject({
    name: "合成相机",
    skuSpec: null,
    channel: "闲鱼",
    purchasePriceCents: 8800,
  });
  expect(JSON.stringify(r)).not.toContain("样本甲");
});
it.each(["京东", "天猫", "淘宝", "闲鱼", "拼多多", "云朵"])(
  "does not reopen a contact card based on a category embedded in %s destination",
  (brand) => {
    for (const location of [
      "数码相机体验馆",
      "耳机交接处",
      "家居",
      "手机维修部",
      "键盘工作室",
    ]) {
      const r = order("收件信息", brand + location, "实付 ¥88");
      expect(r).toMatchObject({
        name: null,
        channel: null,
        storeName: null,
        skuSpec: null,
        thumbnailCropBox: null,
        suggestedCategoryId: null,
        purchasePriceCents: 8800,
      });
    }
  },
);
it("keeps an unlabelled fragment private after a platform and a payment", () => {
  const r = order(
    "订单编号：SY",
    "多多支付",
    "拼单时间",
    "2026-04-02",
    "合成乙",
    "实付 ¥88",
    "京东家居服务点",
    "来拼小圈",
    "再次拼单",
    "手机",
    "¥99",
  );
  expect(r).toMatchObject({
    name: null,
    channel: "拼多多",
    purchaseDate: "2026-04-02",
    purchasePriceCents: 8800,
    thumbnailCropBox: null,
  });
});
it("does not read markers below a feed", () => {
  expect(
    order(
      "收货信息",
      "品牌特卖",
      "拼单时间 2026-04-02",
      "多多支付",
      "实付 ¥88",
    ),
  ).toMatchObject({
    channel: null,
    purchaseDate: null,
    purchasePriceCents: null,
  });
});
it("blocks every phone fragment intersecting the thumbnail", () => {
  const rows = ["淘宝", "合成相机", "实付 ¥88", "+86", "100", "****", "0000"];
  const r = parseOrderScreenshot({
    imageWidth: 1000,
    imageHeight: 2000,
    lines: rows.map((text, i) => ({
      text,
      box: {
        x: i === 3 ? 0.05 : 0.35,
        y: 0.1 + i * 0.03,
        width: 0.15,
        height: 0.02,
      },
    })),
  });
  expect(r).toMatchObject({
    name: "合成相机",
    thumbnailCropBox: null,
    purchasePriceCents: 8800,
  });
});

it("does not treat an isolated platform as authorization for neighbouring free text", () => {
  expect(order("收货地址", "淘宝", "样本相机", "")).toMatchObject({
    channel: "淘宝",
    name: null,
    thumbnailCropBox: null,
  });
});
it("keeps one confirmed card from authorizing later fragments", () => {
  expect(
    order(
      "收件人",
      "未知",
      "合成耳机",
      "实付 ¥88",
      "京东家居配送点",
      "星云旗舰店",
      "幻星甲",
    ),
  ).toMatchObject({
    name: "合成耳机",
    channel: null,
    storeName: null,
    skuSpec: null,
  });
});
it("protects a spaced name before a labelled masked number", () => {
  expect(
    order(
      "感谢使用闲鱼",
      "幻 星 丁",
      "联系电话：＋８６（１００）＊＊＊＊００００",
      "合成相机",
      "成交价 ¥88",
    ),
  ).toMatchObject({ name: "合成相机" });
});
it("rejects a masked contact even if the name is separated from the number by an empty row", () => {
  expect(
    order(
      "感谢使用闲鱼",
      "幻星丁",
      " ",
      "＋８６",
      "100",
      "••••",
      "0000",
      "合成相机",
      "成交价 ¥88",
    ),
  ).toMatchObject({ name: "合成相机" });
});
it("does not use a generic payment fragment as a title or merchant", () => {
  expect(
    order("订单编号: SYN", "多多支付", "合成乙", "实付 ¥88"),
  ).toMatchObject({
    name: null,
    skuSpec: null,
    storeName: null,
    channel: "拼多多",
  });
});
it("does not recover an unsupported final fragment even after blank OCR lines", () => {
  expect(order("", "收货人", "样本耳机")).toMatchObject({
    name: null,
    thumbnailCropBox: null,
    channel: null,
  });
});

it("preserves the same purchase across independent changes to private metadata", () => {
  for (const phone of [
    ["10000000000"],
    ["＋８６", "１００", "＊＊＊＊", "００００"],
    ["电话：(+86)100-0000-0000"],
  ]) {
    for (const destination of [
      "合成厂房",
      "京东家居枢纽",
      "天猫手机售后处",
      "闲鱼耳机分拣点",
    ]) {
      for (const identifier of [
        [],
        ["订单编号: SYN", "THETIC"],
        ["物流单号", "SYN", "123"],
      ]) {
        const r = order(
          "样本甲",
          ...phone,
          "收货地址",
          destination,
          "合成相机",
          "实付 ¥88",
          ...identifier,
          "拼单时间 2026-04-02",
          "来拼小圈",
          "实付 ¥99",
        );
        expect(r).toMatchObject({
          name: "合成相机",
          storeName: null,
          channel: "拼多多",
          purchasePriceCents: 8800,
          purchaseDate: "2026-04-02",
          skuSpec: null,
          suggestedCategoryId: "digital",
          modelHints: [],
        });
        expect(r.thumbnailAnchor?.textBox.y).toBeCloseTo(
          0.1 + 0.04 * (phone.length + 3),
        );
      }
    }
  }
});
