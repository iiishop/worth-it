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
for (const sep of [" ", "-", "·", "."]) {
  it("同一行姓名和分组电话 " + sep, () => {
    const r = order(
      "感谢使用闲鱼",
      "幻星戊 " + ["100", "0000", "0000"].join(sep),
      "虚构市测试路",
      "合成相机",
      "成交价 ¥88",
    );
    expect(r.name).toBe("合成相机");
  });
}
for (const rows of [[], ["收货地址", "虚构市测试路"]]) {
  it("京东明确商户与截断商品 " + rows.length, () =>
    expect(
      order(...rows, "京东自营", "CUKTEC…", "数量 ×1，套装", "实付款 ¥88"),
    ).toMatchObject({
      channel: rows.length ? null : "京东自营",
      name: "CUKTEC…",
      titleTruncated: true,
      purchasePriceCents: 8800,
    }),
  );
  it("京东明确商户与中文商品 " + rows.length, () =>
    expect(
      order(...rows, "京东自营", "合成手机", "颜色:蓝色", "实付款 ¥88"),
    ).toMatchObject({
      channel: rows.length ? null : "京东自营",
      name: "合成手机",
      purchasePriceCents: 8800,
    }),
  );
}
it("拼单时间隔离", () =>
  expect(
    order(
      "纯棉短袖",
      "实付 ¥88",
      "交易号: SYN",
      "拼单时间",
      "2026-04-02",
      "来拼小圈",
      "实付 ¥99",
    ),
  ).toMatchObject({
    name: "纯棉短袖",
    channel: null,
    purchasePriceCents: 8800,
    purchaseDate: "2026-04-02",
  }));
for (const sep of ["·", " ", "-", ".", "—"]) {
  it("姓名独立行的分组电话 " + sep, () => {
    const r = order(
      "感谢使用闲鱼",
      "幻星戊",
      ["100", "0000", "0000"].join(sep),
      "虚构市测试路",
      "合成相机",
      "成交价 ¥88",
    );
    expect(r.name).toBe("合成相机");
  });
}
for (const title of [
  "合成耳机",
  "合成手机",
  "合成笔记本电脑",
  "合成无线鼠标",
]) {
  it("商户标题规格金额齐全 " + title, () => {
    const r = order(
      "收货信息",
      "虚构市测试路",
      "京东自营",
      title,
      "规格:蓝色",
      "实付款 ¥88",
    );
    expect(r).toMatchObject({
      channel: null,
      name: title,
      skuSpec: "蓝色",
      purchasePriceCents: 8800,
    });
  });
}
