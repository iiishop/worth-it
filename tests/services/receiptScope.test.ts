import { expect, it } from "vitest";
import { parseOrderScreenshot } from "../../src/services/orderScreenshotParser";

function scan(tail: string[], reverse: boolean, label = "商户名称") {
  const lines = [
    "账单详情",
    label + "|青麦书屋",
    "支付金额|47 元",
    "下单时间|2026-05-10 17:42",
    ...tail,
  ].flatMap((row, i) =>
    row.split("|").map((text, j, cells) => {
      const scale = reverse ? 0.71 : 1;
      return {
        text,
        box: {
          x: 0.04 + (scale * j * 0.9) / cells.length,
          y: 0.09 + i * 0.105 * scale,
          width: (0.82 * scale) / cells.length,
          height: 0.045 * scale,
        },
      };
    }),
  );
  return parseOrderScreenshot({
    lines: reverse ? lines.reverse() : lines,
    imageWidth: 950,
    imageHeight: 1450,
  });
}
const expected = {
  name: "青麦书屋",
  storeName: "青麦书屋",
  purchasePriceCents: 4700,
  priceCurrency: "CNY",
  purchaseDate: "2026-05-10",
};
for (const reverse of [true, false]) {
  it.each([
    "上月累计实付 210 元",
    "上月|累计|实付|210 元",
    "上月 累计实付 210 元",
    "Prior|order|paid CNY 210",
    "本月消费金额|210 元",
    "年度累计支付金额 210 元",
    "近30天|实际支付|210 元",
    "上一笔|实付 210 元",
    "上次付款金额 210 元",
    "历史已付金额 210 元",
    "去年支出 210 元",
    "季度实付|210 元",
    "日均实付 210 元",
    "Previous transaction paid CNY 210",
    "Last month|Amount Paid|CNY 210",
    "Historical paid CNY 210",
    "Annual spend CNY 210",
    "Account balance CNY 210",
  ])("separates a comparative amount %s reverse=" + reverse, (row) => {
    expect(scan([row], reverse)).toMatchObject(expected);
  });
  it.each([
    "本月消费分析",
    "消费统计",
    "账单|分析",
    "往来记录",
    "历史订单",
    "历史交易",
    "相关推荐",
    "Payment History",
    "Spending|Summary",
    "Monthly Analysis",
  ])("ends at standalone %s reverse=" + reverse, (heading) => {
    expect(
      scan(
        [heading, "实付|210 元", "商户名称|白石纸业", "商品名称|绘图纸"],
        reverse,
      ),
    ).toMatchObject(expected);
  });
  it("binds a damaged key after a details heading reverse=" + reverse, () =>
    expect(scan([], reverse, "收款万")).toMatchObject(expected),
  );
  it("prefers only an unambiguous current charge reverse=" + reverse, () => {
    expect(
      scan(["实付金额|39 元", "上次实付 60 元"], reverse).purchasePriceCents,
    ).toBe(3900);
    expect(
      scan(["实付金额|39 元", "实付 45 元"], reverse).purchasePriceCents,
    ).toBeNull();
  });
}
