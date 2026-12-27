import { expect, it } from "vitest";
import {
  parseOrderScreenshot,
  parseHoldingScreenshot,
} from "../../src/services/orderScreenshotParser";
import { screenshotPrice } from "../../src/services/screenshotPrice";

function grid(rows: (string | string[])[], scale = 1) {
  return {
    imageWidth: 1000,
    imageHeight: 1800,
    lines: rows
      .flatMap((row, i) => {
        const cells = typeof row === "string" ? [row] : row;
        return cells.flatMap((text, j) =>
          text
            ? [
                {
                  text,
                  box: {
                    x: 0.02 + (scale * j) / cells.length,
                    y: 0.01 + scale * i * 0.08,
                    width: (scale * 0.8) / cells.length,
                    height: scale * 0.043,
                  },
                },
              ]
            : [],
        );
      })
      .reverse(),
  };
}
const order = (...rows: (string | string[])[]) =>
  parseOrderScreenshot(grid(rows));
const table = [
  ["市值", "证券名称", "单位成本", "代码", "数量", "最新价"],
  ["30.00", "虚构砂砾", "4.220", "000011", "6", "5.00"],
  ["80", "虚构石板", "--", "000012", "8", "10"],
];
for (const scale of [1, 0.6]) {
  it("binds reordered, incomplete and transposed positions at " + scale, () => {
    for (const matrix of [
      table,
      table[0].map((_, j) => table.map((row) => row[j])),
    ]) {
      const r = parseHoldingScreenshot(grid(matrix, scale));
      expect(r).toMatchObject([
        {
          symbol: "000011",
          name: "虚构砂砾",
          avgCost: "4.220",
          shares: "6",
          marketValue: "30.00",
        },
        {
          symbol: "000012",
          name: "虚构石板",
          shares: "8",
          marketValue: "80",
          reviewNotes: expect.any(Array),
        },
      ]);
      expect(r[1].avgCost).toBeUndefined();
      expect(r[0].sourceBoxes?.length).toBeGreaterThan(0);
    }
  });
}
it("pairs stacked header levels with the matching value level", () => {
  expect(
    parseHoldingScreenshot(
      grid([
        ["证券名称", "持有数量", "成本价"],
        ["代码", "市值", "现价"],
        ["虚构砂砾", "6", "4.220"],
        ["000011", "30.00", "5.00"],
        "为你推荐",
        ["推荐甲", "7", "4"],
        ["000012", "70", "10"],
      ]),
    ),
  ).toMatchObject([
    {
      symbol: "000011",
      name: "虚构砂砾",
      shares: "6",
      avgCost: "4.220",
      marketValue: "30.00",
    },
  ]);
});
it("retains a row when a geometric column is empty and checks observed value, not cost", () => {
  const r = parseHoldingScreenshot(
    grid([
      table[0],
      ["33", "虚构砂砾", "4.220", "000011", "6", "5"],
      ["90", "虚构石板", "7.0", "000012", "", "10"],
    ]),
  );
  expect(r).toMatchObject([
    {
      symbol: "000011",
      shares: "6",
      avgCost: "4.220",
      reviewNotes: expect.any(Array),
    },
    { symbol: "000012", avgCost: "7.0", marketValue: "90" },
  ]);
  expect(r[0].marketValue).toBeUndefined();
  expect(r[1].shares).toBeUndefined();
});
it("keeps names and costs even with a damaged quantity header and a placeholder", () => {
  expect(
    parseHoldingScreenshot(
      grid([
        ["证券名称", "证券代码", "持仓教量成本价", "", "现价"],
        ["虚构甲", "600211", "30", "1.2", "2"],
        ["虚构乙", "600212", "待核", "3.2", "4"],
      ]),
    ),
  ).toMatchObject([
    { symbol: "600211", shares: "30", avgCost: "1.2" },
    { symbol: "600212", avgCost: "3.2" },
  ]);
  expect(
    parseHoldingScreenshot(
      grid(["我的持仓", "600211", "持仓 30 股", "成本 1.2"]),
    ),
  ).toMatchObject([{ shares: "30", avgCost: "1.2" }]);
});
it.each(["USD", "GBP", "EUR", "HKD", "CNY", "JPY"] as const)(
  "binds only the selected %s amount",
  (currency) => {
    const r = order(
      "订单详情",
      "虚构光栅",
      ["实付金额", currency + " 42"],
      "运费 EUR 9",
    );
    expect(r.priceCurrency).toBe(currency);
    expect(screenshotPrice(r, currency)).toBe(currency === "JPY" ? 42 : 4200);
  },
);
it("locates an ambiguous currency without inventing one", () => {
  const r = order("平台：虚构驿站", "虚构光栅", "实付 ¥42");
  expect(r.priceCurrency).toBeUndefined();
  expect(r.fieldReviews).toContainEqual(
    expect.objectContaining({
      code: "ambiguous_currency",
      sourceBoxes: [expect.objectContaining({ y: 0.17 })],
    }),
  );
});
it("separates item amounts from a basket total", () => {
  const r = order(
    "订单详情",
    ["虚构光栅", "CNY 23", "×1"],
    ["虚构沙漏", "CNY 42", "×1"],
    ["实付", "CNY 65"],
  );
  expect(r.purchasePriceCents).toBeNull();
  expect(r.candidates).toMatchObject([
    { name: "虚构光栅", purchasePriceCents: 2300 },
    { name: "虚构沙漏", purchasePriceCents: 4200 },
  ]);
  expect(r.orderTotalCents).toBe(6500);
});
it("checks the settlement equation and keeps the merchant through a conflict", () => {
  const receipt = (paid: number) =>
    order(
      "支付成功",
      "收款方：虚构河岸",
      "商品金额 CNY 50",
      "优惠 -CNY 7",
      "配送费 CNY 2",
      "实付 CNY " + paid,
      "如何申请退款",
      "付款时间 2026/12/12 16:10",
    );
  expect(receipt(45)).toMatchObject({
    name: "虚构河岸",
    purchasePriceCents: 4500,
    evidence: {
      originalCents: 5000,
      discountCents: 700,
      shippingCents: 200,
      arithmeticVerified: true,
    },
  });
  expect(receipt(46)).toMatchObject({
    name: "虚构河岸",
    purchasePriceCents: null,
    evidence: { arithmeticVerified: false },
  });
});
it.each([
  ["已部分退款", "partial_refund"],
  ["退款成功", "refunded"],
  ["待付款", "unpaid"],
])("vetoes %s even on product pages", (state, paymentStatus) => {
  const r = order(
    "订单详情",
    "虚构砂砾",
    "实付 USD 27",
    "交易状态 " + state,
    ...(paymentStatus === "partial_refund" ? ["退款金额 USD 4"] : []),
  );
  expect(r).toMatchObject({
    name: "虚构砂砾",
    purchasePriceCents: null,
    evidence: { paymentStatus },
  });
  if (paymentStatus === "partial_refund")
    expect(r.evidence?.refundCents).toBe(400);
});
it("never emits a masked identity as a candidate", () => {
  const r = order(
    "订单详情",
    ["收件人", "虚构机密", "¥33"],
    ["虚构砂砾", "CNY 15", "×1"],
    "实付 CNY 15",
  );
  expect(JSON.stringify(r)).not.toContain("虚构机密");
  expect(r.name).toBe("虚构砂砾");
});
it("binds payment date and time after an identifier barrier", () => {
  const r = order(
    "订单详情",
    "下单时间 2026-08-01",
    "付款时间 2026-08-02 09:05",
    "实付款 EUR 70",
  );
  expect(r).toMatchObject({
    purchaseDate: "2026-08-02",
    occurredTime: "09:05",
    priceCurrency: "EUR",
  });
  expect(
    order("收件人", "付款时间", "虚构机密", "实付款 EUR 70").name,
  ).toBeNull();
});
it("keeps amounts visible after the contact block without promoting its contents", () => {
  const r = order(
    "收货信息",
    "虚构机密",
    "商品名称: 晴川",
    "实付款",
    "HKD",
    "44",
  );
  expect(r).toMatchObject({
    name: "晴川",
    purchasePriceCents: 4400,
    priceCurrency: "HKD",
  });
  expect(JSON.stringify(r)).not.toContain("虚构机密");
});
it("keeps the unit on the selected price and ignores an unrelated recommendation", () => {
  const r = order(
    "商品详情",
    "商品名称: 晴川",
    "原价 EUR 71",
    "现价 EUR 48",
    "相关商品",
    "现价 EUR 13",
  );
  expect(r).toMatchObject({
    name: "晴川",
    purchasePriceCents: 4800,
    priceCurrency: "EUR",
  });
});
it("rejects contradictory unit allocation, including uniformly foreign line items", () => {
  const r = order(
    "订单详情",
    ["青原", "USD 17", "×1"],
    ["清和", "USD 2", "×1"],
    "实付 GBP 19",
  );
  expect(r.candidates?.map((c) => c.purchasePriceCents)).toEqual([null, null]);
});
it("keeps an independent document unit with repeated ambiguous signs", () => {
  const r = order("订单详情", "结算币种: JPY", "商品名称: 辰光", "实付 ¥69");
  expect(screenshotPrice(r, "JPY")).toBe(69);
});
it("refuses an unpaid order with refund help without manufacturing a refund", () => {
  const r = order(
    "订单详情",
    "商品名称: 晴川",
    "应付 GBP 8",
    "未付款",
    "如何申请退款",
  );
  expect(r.evidence?.paymentStatus).toBe("unpaid");
  expect(r.purchasePriceCents).toBeNull();
});
it("retains a named position with missing quantity, currency and independent cost", () => {
  const r = parseHoldingScreenshot(
    grid([
      "我的持仓",
      "证券代码 00711",
      "证券名称 虚构晴川",
      "持仓数量 --",
      "单位成本 HKD 13.50",
      "市值 HKD 405",
    ]),
  );
  expect(r).toMatchObject([
    {
      symbol: "00711",
      name: "虚构晴川",
      avgCost: "13.50",
      currency: "HKD",
      marketValue: "405",
      reviewNotes: expect.any(Array),
    },
  ]);
  expect(r[0].shares).toBeUndefined();
});
it("separates stacked text boxes without constructing mixed records", () => {
  const r = parseHoldingScreenshot(
    grid([
      ["名称\n代码", "份额\n市值", "单位成本\n现价"],
      ["青原\n000011", "3\n30", "8\n10"],
      ["清和\n000012", "7\n63", "11\n9"],
    ]),
  );
  expect(r).toMatchObject([
    {
      symbol: "000011",
      name: "青原",
      shares: "3",
      avgCost: "8",
      marketValue: "30",
    },
    {
      symbol: "000012",
      name: "清和",
      shares: "7",
      avgCost: "11",
      marketValue: "63",
    },
  ]);
});
it("keeps a short payee in an explicit business field and an independent discount", () => {
  const r = order(
    "交易详情",
    ["收款商户", "青原"],
    ["订单金额", "HK$96"],
    ["红包抵扣", "-HK$8"],
    ["实际支付", "HK$88"],
  );
  expect(r).toMatchObject({
    name: "青原",
    priceCurrency: "HKD",
    purchasePriceCents: 8800,
    evidence: { arithmeticVerified: true, discountCents: 800 },
  });
});
it("avoids promoting a bare identity after a private label even with an aligned price", () => {
  const r = order("订单详情", "收件人", ["虚构机密", "¥88"], "实付款 CNY 70");
  expect(JSON.stringify(r)).not.toContain("虚构机密");
});
it("preserves a refund's own source and amount after privacy masking", () => {
  const r = order(
    "订单详情",
    "收件人：虚构机密",
    "商品名称：雨桥",
    "实付 CNY 42",
    "已部分退款",
    "退款金额 CNY 10",
  );
  expect(r).toMatchObject({
    purchasePriceCents: null,
    name: "雨桥",
    evidence: { paymentStatus: "partial_refund", refundCents: 1000 },
  });
  expect(r.fieldReviews?.[0].sourceBoxes.length).toBeGreaterThan(0);
  expect(JSON.stringify(r)).not.toContain("虚构机密");
});
it("keeps item labels and value roles separate in a vertical basket", () => {
  const r = order(
    "订单详情",
    "商家：青原",
    "商品名称：山海",
    "单价 USD 7",
    "数量 1",
    "商品名称：流泉",
    "单价 USD 9",
    "数量 1",
    "实付 USD 16",
  );
  expect(r).toMatchObject({
    storeName: "青原",
    purchasePriceCents: null,
    candidates: [
      { name: "山海", purchasePriceCents: 700 },
      { name: "流泉", purchasePriceCents: 900 },
    ],
  });
});
it("cuts related listings at the section heading even with a different displayed amount", () => {
  const r = order("商品详情", "星沙", "现价 USD 32", "关联商品", "现价 USD 23");
  expect(r).toMatchObject({
    name: "星沙",
    priceCurrency: "USD",
    purchasePriceCents: 3200,
  });
});
it("does not disclose account continuations or unlabelled personal values", () => {
  for (const field of [
    "资金账户",
    "账号",
    "客户姓名",
    "账户名",
    "收款人",
    "证件号",
    "联系地址",
  ]) {
    const r = order(field, "虚构机密", "实付 USD 12");
    expect(JSON.stringify(r)).not.toContain("虚构机密");
  }
});
it("does not charge a bill with a negative terminal result far away from its amount", () => {
  const r = order(
    "订单详情",
    "商品名称：星沙",
    "实付 CNY 9",
    "交易状态",
    "支付失败",
    "退款政策",
  );
  expect(r).toMatchObject({
    name: "星沙",
    purchasePriceCents: null,
    evidence: { paymentStatus: "unpaid" },
  });
});
it("keeps the numeric value in independent legible fields on partially obscured tables", () => {
  const r = parseHoldingScreenshot(
    grid([
      ["名称", "代码", "数量", "单位成本", "市值"],
      ["--", "600701", "未识别", "HKD 7.20", "HKD 72.00"],
    ]),
  );
  expect(r).toMatchObject([
    {
      symbol: "600701",
      currency: "HKD",
      avgCost: "7.20",
      marketValue: "72.00",
      reviewNotes: expect.any(Array),
    },
  ]);
});
it("locates optional fields on shuffled multilevel headings and variable columns", () => {
  for (const shift of [0, 1, 2, 3, 4, 5]) {
    const data = table.map((row) =>
      row.slice(shift).concat(row.slice(0, shift)),
    );
    expect(
      parseHoldingScreenshot(grid([["标的信息", "持仓数据", "估值"], ...data])),
    ).toMatchObject([
      {
        symbol: "000011",
        name: "虚构砂砾",
        avgCost: "4.220",
        shares: "6",
        marketValue: "30.00",
      },
      { symbol: "000012", name: "虚构石板", shares: "8", marketValue: "80" },
    ]);
  }
});
it("retains identity when missing values remove the positional evidence in joined rows", () => {
  const r = parseHoldingScreenshot(
    grid([
      "名称 代码 数量 成本价 现价 市值",
      "秋原 600713 12 72",
      "春池 600714 20 5 6 120",
    ]),
  );
  expect(r).toMatchObject([
    { symbol: "600713", name: "秋原", reviewNotes: expect.any(Array) },
    { symbol: "600714", avgCost: "5", marketValue: "120" },
  ]);
  expect(r[0].avgCost).toBeUndefined();
  expect(r[0].shares).toBeUndefined();
});
it("resolves missing transposed cells by instrument geometry", () => {
  const r = parseHoldingScreenshot(
    grid([
      ["代码", "600715", "600716"],
      ["名称", "秋原", "霜泊"],
      ["数量", "", "9"],
      ["成本价", "7.6", "3.2"],
      ["市值", "32", "72"],
    ]),
  );
  expect(r).toMatchObject([
    { symbol: "600715", name: "秋原", avgCost: "7.6", marketValue: "32" },
    { symbol: "600716", shares: "9", avgCost: "3.2" },
  ]);
  expect(r[0].shares).toBeUndefined();
});
it("does not silently discard a second paid amount across a large gap", () => {
  const raw = grid(["订单详情", "晴川", "实付 CNY 19", "实付 CNY 17"]);
  raw.lines[0].box.y = 0.94;
  expect(parseOrderScreenshot(raw)).toMatchObject({
    purchasePriceCents: null,
    reviewReason: "payment",
  });
});
it("does not mis-assign a 3-letter instrument or a currency-bearing price", () => {
  const r = parseHoldingScreenshot(
    grid([
      ["代码", "名称", "份额", "成本", "市值"],
      ["XYZ", "澄明", "20", "USD 9.81", "HKD 240"],
    ]),
  );
  expect(r[0]).toMatchObject({
    symbol: "XYZ",
    shares: "20",
    reviewNotes: expect.any(Array),
  });
  expect(r[0].currency).toBeUndefined();
  expect(r[0].avgCost).toBeUndefined();
});
it("tracks a dated payment voucher and refuses a second amount", () => {
  const r = order(
    "付款凭证",
    "收款方 青原食品",
    "金额 19.99 元",
    "付款时间 2026-12-11",
  );
  expect(r).toMatchObject({
    name: "青原食品",
    purchasePriceCents: 1999,
    priceCurrency: "CNY",
  });
});
const noisy = (value: string, status: string, sign: string) => [
  status,
  "虚构云台",
  ["订单金甲", sign + "61.00"],
  ["优惠", "-" + sign + "9.00"],
  ["实付乙额", sign + value],
  "付款时间 2026-04-03 08:04",
];
it.each(["¥", "Q", "Ω"])(
  "recovers only a closed equation with a noisy symbol %s",
  (sign) => {
    const r = order(...noisy("52.00", "支付成功", sign));
    expect(r).toMatchObject({
      name: "虚构云台",
      purchasePriceCents: 5200,
      evidence: {
        arithmeticVerified: true,
        originalCents: 6100,
        discountCents: 900,
      },
      fieldReviews: [expect.objectContaining({ code: "ambiguous_currency" })],
    });
    expect(screenshotPrice(r, "CNY")).toBeNull();
    expect(
      order(...noisy("53.00", "支付成功", sign)).purchasePriceCents,
    ).toBeNull();
    expect(
      order(...noisy("52.00", "付款失败", sign)).purchasePriceCents,
    ).toBeNull();
    expect(
      order(...noisy("52.00", "支付成功", sign), "已全额退款")
        .purchasePriceCents,
    ).toBeNull();
  },
);
it("partitions independently timed receipts, preserving repeated purchases in physical order", () => {
  const a = noisy("52.00", "支付成功", "Ω");
  const b = [
    "付款成功",
    "虚构泉水",
    ["原价", "EUR 27"],
    ["折扣", "-EUR 5"],
    ["实付", "EUR 22"],
    "付款时间 2026-04-03 09:00",
  ];
  const r = parseOrderScreenshot(grid([...a, ...b, ...a], 0.5));
  expect(r.purchasePriceCents).toBeNull();
  expect(r.candidates).toMatchObject([
    { name: "虚构云台", purchasePriceCents: 5200, occurredTime: "08:04" },
    {
      name: "虚构泉水",
      purchasePriceCents: 2200,
      priceCurrency: "EUR",
      occurredTime: "09:00",
    },
    { name: "虚构云台", purchasePriceCents: 5200 },
  ]);
});
it.each(["晴川支付", "澄明付款"])(
  "requires an explicit method role for %s regardless of heading",
  (label) => {
    for (const prefix of [[], ["订单详情"]]) {
      expect(
        order(...prefix, "云梯", label, "实付 CNY 63").purchasePriceCents,
      ).toBeNull();
      expect(
        order(...prefix, "云梯", "付款方式", label, "实付 CNY 63")
          .purchasePriceCents,
      ).toBe(6300);
    }
  },
);
it("keeps a wrapped, labelled product with a non-Latin merchant and an unrelated original price", () => {
  const r = order(
    "订单详情",
    "商家：梦溪小铺",
    "商品名称：薄暮",
    "雾色序章",
    "原价 CNY 88",
    "实付 CNY 76",
  );
  expect(r).toMatchObject({
    name: "薄暮 雾色序章",
    storeName: "梦溪小铺",
    purchasePriceCents: 7600,
  });
});
it("does not confuse item names with labels in a price column", () => {
  expect(
    order(
      "订单详情",
      ["ABC", "USD 3", "×1"],
      ["XYZ", "USD 9", "×1"],
      "实付 USD 12",
    ).candidates?.map((c) => c.name),
  ).toEqual(["ABC", "XYZ"]);
});
it("keeps an alphabetic ticker alongside a numeric ticker in a vertical table", () => {
  const rows = parseHoldingScreenshot(
    grid([
      ["证券代码", "XYZ", "600715"],
      ["证券名称", "澄明", "云崖"],
      ["持仓数量", "18", "9"],
      ["单位成本", "USD 7", "CNY 3"],
    ]),
  );
  expect(rows).toMatchObject([
    {
      symbol: "XYZ",
      name: "澄明",
      shares: "18",
      avgCost: "7",
      currency: "USD",
    },
    {
      symbol: "600715",
      name: "云崖",
      shares: "9",
      avgCost: "3",
      currency: "CNY",
    },
  ]);
});
