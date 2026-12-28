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

for (const app of ["支付宝", "微信支付"]) {
  for (const heading of ["支付成功", "账单详情"]) {
    it.each(["示例超市", "京东超市"])(
      `${app} ${heading} keeps merchant separate from page identity for %s`,
      (merchant) => {
        const result = parse(
          app,
          heading,
          "商户全称",
          merchant,
          "支付金额 ¥36",
          "实际支付金额",
          "¥30",
          "付款时间 2026-02-01 12:50",
          app === "支付宝" ? "支付宝交易号 SYNTH" : "商户单号 SYNTH",
        );
        expect(result).toMatchObject({
          channel: app,
          itemKind: "instant",
          storeName: merchant,
          purchasePriceCents: 3000,
          occurredTime: "12:50",
          thumbnailCropBox: null,
          modelHints: [],
          skuSpec: null,
        });
        expect(JSON.stringify(result)).not.toContain("SYNTH");
      },
    );
  }
}

for (const status of ["支付未成功", "付款未成功", "支付已撤销", "交易关闭"]) {
  it.each([
    ["before", "当前状态：" + status, "实付 ¥30"],
    ["after", "实付 ¥30", "当前状态", status],
  ])(`${status} vetoes the total %s`, (_, ...fields) => {
    const result = parse(
      "微信支付",
      "账单详情",
      "商户全称 示例餐厅",
      "支付金额 ¥36",
      ...fields,
      "创建时间 2026-02-01 12:50",
    );
    expect(result.purchasePriceCents).toBeNull();
    expect(result.warnings).toContain("partial");
  });
}

const totals: [string, number | null, ...string[]][] = [
  ["inline", 3000, "实际支付金额 ¥30", "支付金额 ¥36"],
  ["wrapped", 3000, "支付金额 ¥36", "实际支付金额", "¥30"],
  ["duplicate", 3000, "实付 ¥30", "实际支付金额 ¥30"],
  ["conflict", null, "实际支付金额 ¥30", "实付 ¥31", "支付金额 ¥36"],
  ["reverse conflict", null, "支付金额 ¥36", "实付 ¥31", "实际支付金额 ¥30"],
];
it.each(totals)("takeout total %s", (_, expected, ...fields) => {
  const result = parse("美团外卖", "示例餐厅", ...fields);
  expect(result.purchasePriceCents).toBe(expected);
});

it.each([
  ["JD", "JD", "微信支付", "支付成功"],
  ["订单详情", "", "支付宝", "支付宝交易号 SYNTH"],
] as const)(
  "preserves the original order for %s",
  (header, channel, ...fields) => {
    const result = parse(
      header,
      "示例相机",
      "实付 ¥80",
      ...fields,
      "下单时间 2026-02-01",
    );
    expect(result).toMatchObject({
      channel: channel || null,
      name: "示例相机",
      purchasePriceCents: 8000,
    });
    expect(result.itemKind).not.toBe("instant");
  },
);

for (const [header, verified] of [
  ["支付成功", true],
  ["微信支付", true],
  ["支付成动", false],
  ["", true],
] as const) {
  it.each([true, false])(
    "checks the debit against header '" + header + "' and split fields %s",
    (split) => {
      const field = (label: string, value: string) =>
        split ? [label, value] : [label + " " + value];
      const result = parse(
        ...(header ? [header] : []),
        "青竹饭堂",
        "-¥17.80",
        ...field("支付时间", "2026-12-27 12:30:00"),
        ...field("支付状态", "支付成功"),
        ...field("订单金额", "¥25.00"),
      );
      expect(result).toMatchObject({
        itemKind: "instant",
        name: "青竹饭堂",
        purchasePriceCents: verified ? 1780 : null,
        purchaseDate: "2026-12-27",
        occurredTime: "12:30",
        reviewReason: verified ? null : "payment",
      });
    },
  );
}

it.each([
  ["支付状态 支付成功"],
  ["付款状态", "付款成功", "订单金额", "¥25"],
  ["-¥17.80", "-¥16.80", "支付状态支付成功"],
  ["-¥17.80", "支付状态 支付成功", "已退至原支付方式"],
])("requires review without one settled debit %j", (...fields) => {
  expect(parse("青竹饭堂", ...fields, "订单金额 ¥25")).toMatchObject({
    itemKind: "instant",
    purchasePriceCents: null,
    reviewReason: "payment",
  });
});

it.each([["支付状态支付成功"], []])(
  "retains the merchant but withholds payment on a damaged status %j",
  (...status) => {
    expect(
      parse(
        "支付戍功",
        "青竹饭堂",
        "-¥17.80",
        "支付时间 2026-12-27 12:30:00",
        ...status,
        "订单金额领 ¥25.00",
      ),
    ).toMatchObject({
      itemKind: "instant",
      purchasePriceCents: null,
      evidence: { paymentStatus: "unknown" },
      reviewReason: "payment",
    });
  },
);
it("respects an order header before its payment status", () => {
  const result = parse(
    "订单详情",
    "示例相机",
    "支付状态 支付成功",
    "订单金额 ¥25",
    "实付 ¥20",
  );
  expect(result.itemKind).toBeUndefined();
  expect(result.purchasePriceCents).toBe(2000);
});

it.each(["-21.60元", "−21.60 CNY", "-CNY 21.60"])(
  "keeps a signed wallet posting with a separate discount (%s)",
  (posting) => {
    const result = parse(
      "支付成功",
      "春溪小馆",
      posting,
      "支付时间 2026-02-03 12:30:00",
      "支付状态 支付成功",
      "订单金额 ¥30.00",
      "优惠 ¥8.40",
    );
    expect(result).toMatchObject({
      purchasePriceCents: 2160,
      priceCurrency: "CNY",
      evidence: {
        originalCents: 3000,
        discountCents: 840,
        arithmeticVerified: true,
      },
    });
  },
);
