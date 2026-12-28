import { it, expect } from "vitest";
import { parseOrderScreenshot } from "../../src/services/orderScreenshotParser";

function parse(...rows: string[]) {
  return parseOrderScreenshot({
    imageWidth: 1000,
    imageHeight: 2000,
    lines: rows.map((text, i) => ({
      text,
      box: { x: 0.35, y: 0.1 + i * 0.04, width: 0.5, height: 0.025 },
    })),
  });
}
// Same synthetic number, varying punctuation and OCR line breaks.
for (const sep of ["·", "•", "・", "‐", "‑", "—", ".", "/", " ", "\u200b"]) {
  const num = ["100", "0000", "0000"].join(sep);
  it.each([
    ["inline", ["幻星戊 " + num]],
    ["separate", ["幻星戊", num]],
    ["wrapped", ["幻星戊", "+86", "100" + sep, "0000" + sep + "0000"]],
    ["mixed", ["幻星戊 100" + sep, "0000" + sep + "0000"]],
  ] as const)(`contact ${JSON.stringify(sep)} %s`, (_, contact) => {
    const r = parse(
      "感谢使用闲鱼",
      ...contact,
      "虚构市测试路",
      "合成相机",
      "成交价 ¥88",
    );
    expect(r).toMatchObject({
      name: "合成相机",
      channel: "闲鱼",
      suggestedCategoryId: "digital",
      purchasePriceCents: 8800,
    });
    expect(JSON.stringify(r)).not.toMatch(/幻星|0000/);
    if (r.thumbnailAnchor)
      expect(r.thumbnailAnchor.textBox.y).toBeCloseTo(
        0.1 + (contact.length + 2) * 0.04,
      );
  });
}
// A contact prefix outside a complete card cannot change its fields.
for (const name of [
  "合成手机",
  "合成笔记本电脑",
  "合成雨伞",
  "星云随行杯 Pro",
  "便携风扇…",
]) {
  it.each(["规格:蓝色", "颜色:蓝色", "数量 ×1，套装"])(
    "complete card " + name + " %s",
    (spec) => {
      const card = ["京东自营", name, spec, "实付款 ¥88"];
      const r = parse("收货信息", "虚构市测试路", ...card);
      const { skuSpec, suggestedCategoryId, titleTruncated } = parse(...card);
      expect(r).toMatchObject({
        name,
        channel: "京东",
        storeName: "京东自营",
        skuSpec,
        suggestedCategoryId,
        titleTruncated,
        purchasePriceCents: 8800,
      });
    },
  );
}
it.each([
  "收货人 合成甲",
  "虚构市测试路",
  "合成乙 100·0000·0000",
  "订单号 SYN",
  "京东家居配送中心",
])("never grants a rejected row a title: %s", (text) => {
  const r = parse("收货信息", "京东自营", text, "规格:蓝色", "实付款 ¥88");
  expect(r).toMatchObject({
    name: null,
    skuSpec: null,
    thumbnailCropBox: null,
    purchasePriceCents: 8800,
  });
});
