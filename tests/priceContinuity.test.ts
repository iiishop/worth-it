import { expect, it } from "vitest";
import { parseOrderScreenshot } from "../src/services/orderScreenshotParser";
import { screenshotPrice } from "../src/services/screenshotPrice";

function scan(...rows: (string | string[])[]) {
  const lines = rows.flatMap((row, i) =>
    (typeof row === "string" ? [row] : row).map((text, j) => ({
      text,
      box: {
        x: 0.1 + 0.24 * j,
        y: 0.08 + i * 0.06,
        width: 0.22,
        height: 0.035,
      },
    })),
  );
  return parseOrderScreenshot({
    imageWidth: 480,
    imageHeight: 800,
    lines: lines.reverse(),
  });
}
for (const channel of ["京东", "微信支付"]) {
  const total = channel === "京东" ? "合计 ¥59" : "支付金额 ¥59";
  it.each([
    ["实付款（日元）", "¥47"],
    ["实付款", "JPY", "¥47"],
    ["实付款 ¥47", "(JPY)"],
    ["实付款（JPY）", "47"],
    ["实付款", "47 JPY"],
    ["实付款", "JPY 47"],
  ])(channel + " keeps the actual yen field %s %s", (...parts) => {
    const result = scan(channel, total, ...parts, "运费 ¥47");
    expect(screenshotPrice(result, "CNY")).toBeNull();
    expect(screenshotPrice(result, "JPY")).toBe(47);
  });
  it(channel + " keeps adjacent cells on a reversed baseline", () => {
    const result = scan(channel, total, ["实付款", "(JPY)", "¥47"]);
    expect(screenshotPrice(result, "JPY")).toBe(47);
  });
  it.each([
    ["实付款（USD）", "$47"],
    ["实付款 JPY", "47.50"],
    ["实付款（JPY）", "¥47 CNY"],
    ["实付款（日元）", "银行卡尾号 1234", "¥47"],
    ["实付款（USD）", "运费 ¥47"],
    ["实付款（USD）", "47"],
    ["实付款", "USD", "¥47"],
    ["实付款 ¥47", "(USD)"],
  ])(channel + " refuses fallback for %s %s", (...parts) => {
    const result = scan(channel, total, ...parts);
    expect(screenshotPrice(result, "CNY")).toBeNull();
    expect(screenshotPrice(result, "JPY")).toBeNull();
    expect(JSON.stringify(result)).not.toContain("1234");
  });
}
it("keeps a refund veto on a unit-qualified settlement", () => {
  const result = scan("微信支付", "实付款（日元）", "¥47", "退款成功");
  expect(result.purchasePriceCents).toBeNull();
  expect(screenshotPrice(result, "JPY")).toBeNull();
});
it("does not join wrapped amounts in an unrelated column", () => {
  const lines = ["京东", "合计 ¥59", "实付款（JPY）", "¥47"].map((text, i) => ({
    text,
    box: {
      x: i === 3 ? 0.78 : 0.1,
      y: 0.1 + i * 0.05,
      width: 0.18,
      height: 0.03,
    },
  }));
  const result = parseOrderScreenshot({
    imageWidth: 480,
    imageHeight: 800,
    lines,
  });
  expect(screenshotPrice(result, "JPY")).toBeNull();
  expect(screenshotPrice(result, "CNY")).toBeNull();
});

it.each(["京东", "微信支付"])(
  "%s preserves the role across punctuation and a repeated unit",
  (channel) => {
    const result = scan(channel, "实付款（JPY）：", "¥47 JPY");
    expect(screenshotPrice(result, "JPY")).toBe(47);
  },
);
it.each(["京东", "微信支付"])(
  "%s declines conflicting or unrepresentable actual prices",
  (channel) => {
    const total = channel === "京东" ? "合计 ¥59" : "支付金额 ¥59";
    for (const parts of [
      ["实付款（JPY）", "¥47.001"],
      ["实付款", "(USD)", "¥", "47"],
      ["实付款 47 CNY", "实付款 47 JPY"],
    ]) {
      const result = scan(channel, total, ...parts);
      expect(screenshotPrice(result, "CNY")).toBeNull();
      expect(screenshotPrice(result, "JPY")).toBeNull();
    }
  },
);
it("ignores private content without dropping visible currency evidence after the mask", () => {
  const result = scan("京东", "收货地址 甲", "实付款", "(JPY)", "¥47");
  expect(screenshotPrice(result, "CNY")).toBeNull();
  expect(JSON.stringify(result)).not.toContain("收货地址");
});
it.each(["美元", "港币", "英镑", "欧元", "USD/CNY"])(
  "keeps an isolated %s annotation in the field",
  (unit) => {
    const result = scan("京东", "合计 ¥59", "实付款", unit, "¥47");
    expect(screenshotPrice(result, "CNY")).toBeNull();
  },
);
it("does not assign a platform currency to an orphan after a masked row", () => {
  const result = scan("京东", "实付款", "银行卡尾号 1234", "¥47");
  expect(screenshotPrice(result, "CNY")).toBeNull();
});
it("retains a separately printed unit after a protected section", () => {
  const result = scan(
    "京东",
    "收货地址 合成小区",
    "合成商品",
    "实付款",
    "JPY",
    "¥47",
  );
  expect(screenshotPrice(result, "CNY")).toBeNull();
});
