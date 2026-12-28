import { it, expect } from "vitest";
import {
  parseHoldingScreenshot as holdings,
  parseOrderScreenshot as parse,
} from "../../src/services/orderScreenshotParser";
import { screenshotPrice } from "../../src/services/screenshotPrice";
type Band = string | string[];
function frame(...bands: Band[]) {
  return {
    imageWidth: 920,
    imageHeight: 1700,
    lines: bands.flatMap((b, i) => {
      const row = typeof b === "string" ? [b] : b;
      return row.flatMap((text, j) =>
        text
          ? [
              {
                text,
                box: {
                  x: 0.03 + (j * 0.94) / row.length,
                  y: 0.022 + i * 0.081,
                  height: 0.033,
                  width: 0.82 / row.length,
                },
              },
            ]
          : [],
      );
    }),
  };
}
function read(...bands: Band[]) {
  return parse(frame(...bands));
}
const grid = ["证券名称", "代码", "数量", "均价", "市值"];
const vals = ["远溪科技", "600562", "25", "7.15", "200"];
const position = {
  name: vals[0],
  symbol: vals[1],
  shares: vals[2],
  avgCost: vals[3],
  marketValue: vals[4],
};
it.each(["配送明细", "配送时间 16:50", "配送信息", "配送中", "配送完成"])(
  "logistics %s stays with the item",
  (s) => {
    const r = read(
      "订单记录",
      "店铺 水城",
      "鸢尾餐垫",
      s,
      "实付 72 元",
      "下单日期 2026-02-21",
    );
    expect(r).toMatchObject({
      name: "鸢尾餐垫",
      storeName: "水城",
      purchasePriceCents: 7200,
    });
    expect(r.itemKind).not.toBe("instant");
  },
);
it.each([
  "货到付款 待收款",
  "未结清",
  "支付完成即可领取",
  "等待商家收款",
  "付款成功就能下载",
  "交易完成方可发货",
  "未收款",
  "到付",
  "待付",
  "Payment pending",
  "Awaiting payment",
  "Unpaid",
  "Payment failed",
  "Cash on delivery",
  "",
])("no transfer of unproven total %s", (s) => {
  const r = read("订单详情", "湖畔", "白瓷盘", s, "合计 69 元");
  expect(screenshotPrice(r, "CNY")).toBeNull();
  expect(r.purchasePriceCents).toBeNull();
  expect(r.evidence?.orderTotalCents).toBe(6900);
});
it.each([
  "货到付款",
  "待收款",
  "未收款",
  "待付",
  "到付",
  "Awaiting payment",
  "Not paid",
  "Payment failed",
  "Payment pending",
  "Unpaid",
])("obligation %s overrides nominal evidence", (s) =>
  expect(read("订单记录", s, "支付金额 69 元")).toMatchObject({
    purchasePriceCents: null,
    evidence: { paymentStatus: s === "Payment pending" ? "unknown" : "unpaid" },
  }),
);
it.each([
  "支付成功 感谢使用",
  "交易完成 实付 69 元",
  "已支付 (成功)",
  "结算状态 已完成",
  "Payment successful",
])("terminal %s can prove a total", (s) =>
  expect(read("电子小票", "收款门店 琉璃", s, "合计 69 元")).toMatchObject({
    name: "琉璃",
    purchasePriceCents: 6900,
    priceCurrency: "CNY",
    evidence: { paidCents: 6900, paymentStatus: "paid" },
  }),
);
it.each([
  "开户人",
  "客户姓名",
  "持有人",
  "投资人",
  "交易人",
  "所有人",
  "委托人",
  "申请人",
  "联系人",
  "收件人",
  "收货人",
  "受益人",
  "账户名",
  "会员代码",
  "投资者姓名",
  "用户名称",
  "资金号",
  "实名",
  "客户号",
  "户名",
  "客户代码",
  "姓名",
])("identity %s cannot be an issuer", (p) => {
  const suspect = p + "虚拟丁";
  const rows = holdings(frame("持仓明细", grid, [suspect, ...vals.slice(1)]));
  expect(JSON.stringify(rows)).not.toContain("虚拟丁");
});
it("protects email addresses in issuer cells", () =>
  expect(
    holdings(frame(grid, ["sample@example.invalid", ...vals.slice(1)])),
  ).toEqual([]));
it.each(["朝夕银行", "银河广场", "鹭湾科技", "Rain Field (B)"])(
  "valid issuer %s",
  (name) =>
    expect(holdings(frame(grid, [name, ...vals.slice(1)]))[0]).toMatchObject({
      ...position,
      name,
    }),
);
it.each(["订单记录", "已收货", "待发货", "交易完成", ""])(
  "preserves store and title below %s",
  (s) =>
    expect(
      read(s, "岸谷铺", "松竹筷套", "实付 39 元", "购买日期 2026-02-17"),
    ).toMatchObject({ name: "松竹筷套", storeName: "岸谷铺" }),
);
it.each([
  ["店铺 雁桥", "竹纸伞", "实付 32 元"],
  ["竹纸伞", "实付 32 元", "店铺 雁桥"],
  ["实付 32 元", "店铺 雁桥", "竹纸伞"],
  ["实付 32 元", "竹纸伞", "店铺 雁桥"],
  ["竹纸伞", "店铺 雁桥", "实付 32 元"],
])("entity order %s %s %s", (...parts) =>
  expect(read("订单记录", ...parts, "订单日期 2026-04-06")).toMatchObject({
    name: "竹纸伞",
    storeName: "雁桥",
    purchasePriceCents: 3200,
  }),
);
it("receipts with no separate item still use the payee", () =>
  expect(
    read("付款凭证", "支付成功 感谢使用", "苔原", "总计 7 元"),
  ).toMatchObject({
    itemKind: "instant",
    storeName: "苔原",
    name: "苔原",
    purchasePriceCents: 700,
  }));
it.each(["运费 +¥8.00", "配送费 +8元", "物流费 CNY +8.00", "运费 ¥ +8.00"])(
  "signed charge %s",
  (fee) => {
    const r = read(
      "订单记录",
      "币种 CNY",
      "商品原价(划线) ¥120.00",
      fee,
      "店铺满减优惠 CNY -15.00",
      "实付 CNY 113.00",
    );
    expect(r.evidence).toMatchObject({
      originalCents: 12000,
      shippingCents: 800,
      discountCents: 1500,
      arithmeticVerified: true,
    });
  },
);
it.each(["原付", "原付款", "订单原付"])("preserves original charge %s", (p) => {
  const r = read(
    "订单记录",
    p + " 80 元",
    "部分退款至原账户 ¥30.00",
    "实际承担 50 元",
  );
  expect(r).toMatchObject({
    purchasePriceCents: null,
    evidence: {
      originalPaidCents: 8000,
      refundCents: 3000,
      netCents: 5000,
      paymentStatus: "partial_refund",
    },
  });
});
it.each(["退后实付", "退款后净额", "扣退后实付", "实付净额", "实际承担"])(
  "explicit net %s",
  (p) =>
    expect(
      read("订单记录", "退款已到账 30 元", p + " 50 元").evidence?.netCents,
    ).toBe(5000),
);
it.each([
  ["USD 49.00 (≈ CNY 352.00)", 4900, "USD"],
  ["JPY 3200 (约合 ¥155)", 320000, "JPY"],
  ["HK$20 (approx. USD 2.50)", 2000, "HKD"],
] as const)("conversion note %s", (s, v, c) =>
  expect(read("商品详情", "现价 " + s)).toMatchObject({
    purchasePriceCents: v,
    priceCurrency: c,
  }),
);
it.each(["Merchant", "Store", "Seller", "Shop", "Payee"])(
  "English field %s",
  (label) => {
    const r = read(
      "Order details",
      label + ": Frost Mill",
      "Product: Ink Brush",
      "Paid USD 18.00",
      "Order Date: Oct 24, 2026",
    );
    expect(r).toMatchObject({
      name: "Ink Brush",
      storeName: "Frost Mill",
      purchasePriceCents: 1800,
      priceCurrency: "USD",
      purchaseDate: "2026-10-24",
    });
  },
);
it.each(["Subtotal", "Items", "Original Price"])("English gross %s", (g) =>
  expect(
    read(
      "Order details",
      "Currency: USD",
      g + " 70",
      "Shipping +$4",
      "Discount USD -9",
      "Total Paid $65",
    ),
  ).toMatchObject({
    purchasePriceCents: 6500,
    priceCurrency: "USD",
    evidence: {
      originalCents: 7000,
      discountCents: 900,
      shippingCents: 400,
      arithmeticVerified: true,
    },
  }),
);
it.each([
  ["Delivery", "Coupon"],
  ["Postage", "Promo"],
  ["Freight", "Savings"],
])("English fees %s %s", (a, b) =>
  expect(
    read(
      "Receipt",
      "Payee: R88",
      [a, "USD +5"],
      [b, "USD -6"],
      "Amount Paid USD 37",
    ),
  ).toMatchObject({
    name: "R88",
    purchasePriceCents: 3700,
    evidence: { shippingCents: 500, discountCents: 600 },
  }),
);
it.each(["Refund", "Refunded"])("English reversed %s", (s) =>
  expect(
    read("Order details", "Paid £58", s + " £11", "Net Paid £47"),
  ).toMatchObject({
    purchasePriceCents: null,
    evidence: { originalPaidCents: 5800, refundCents: 1100, netCents: 4700 },
  }),
);
it.each(["Amount Due", "Balance Due", "Total", "Grand total"])(
  "English not paid %s",
  (s) => {
    const r = read("Order details", s + " USD 99");
    expect(r.purchasePriceCents).toBeNull();
    expect(r.evidence?.orderTotalCents ?? r.evidence?.dueCents).toBe(9900);
  },
);
it.each(["Price", "Now", "Current Price"])("English quoted %s", (key) => {
  expect(read("Prices in USD", key + " $34")).toMatchObject({
    purchasePriceCents: 3400,
    priceCurrency: "USD",
  });
  for (const sign of ["$", "¥"])
    expect(read(key + " " + sign + "34").priceCurrency).toBeUndefined();
});
it.each([
  "Date: 25/04/2026",
  "Order Date: 04/25/2026",
  "Paid Date: 2026/04/25",
  "Date: 25 April 2026",
  "Date: Apr 25, 2026",
])("English timestamp %s", (s) =>
  expect(
    read("Receipt", "Merchant: Lantern", s + " 14:08", "Paid EUR 27"),
  ).toMatchObject({
    name: "Lantern",
    purchaseDate: "2026-04-25",
    occurredTime: "14:08",
  }),
);
const layouts: Band[][] = [
  ["沙色木碗 ¥17.00", "青石杯 ¥29.00"],
  ["沙色木碗 ×1 ¥17.00", "青石杯 ×1 ¥29.00"],
  ["沙色木碗", "规格 大号", "¥17", "青石杯", "数量 ×1", "¥29"],
  [
    ["沙色木碗", "青石杯"],
    ["1件", "1个"],
    ["¥17", "¥29"],
  ],
  [
    ["商品", "数量", "金额"],
    ["沙色木碗", "1件", "17"],
    ["青石杯", "1份", "29"],
  ],
  [
    ["品名", "单价", "小计"],
    ["沙色木碗", "17", "17"],
    ["青石杯", "29", "29"],
  ],
  [
    ["金额", "品名", "数量"],
    ["17", "沙色木碗", "1"],
    ["29", "青石杯", "1个"],
  ],
];
it.each(layouts.map((bands, i) => ({ bands, i })))(
  "basket shape $i",
  ({ bands }) => {
    for (const sum of [46, 48]) {
      const d = frame(
        "订单详情",
        "币种 CNY",
        ...bands,
        "合计已付 " + sum + " 元",
      );
      for (const lines of [d.lines, [...d.lines].reverse()]) {
        const r = parse({ ...d, lines });
        expect(r).toMatchObject({
          reviewReason: "products",
          purchasePriceCents: null,
          orderTotalCents: sum * 100,
          candidates: [
            { name: "沙色木碗", purchasePriceCents: sum === 46 ? 1700 : null },
            { name: "青石杯", purchasePriceCents: sum === 46 ? 2900 : null },
          ],
        });
        expect(r.candidates?.every((c) => c.sourceBoxes.length)).toBe(true);
      }
    }
  },
);
it("rejects a counted bundle despite matching item amounts", () =>
  expect(
    read(
      "订单详情",
      "沙色木碗 ×2 17 元",
      "青石杯 ×1 29 元",
      "合计已付 46 元",
    ).candidates?.map((c) => c.purchasePriceCents),
  ).toEqual([null, null]));
it("keeps stacked identity with a vertically centered quote", () => {
  const d = frame(
    ["名称/代码", "份额/均价", "市值"],
    ["远溪科技", "25", "200"],
    ["600562", "7.15", ""],
  );
  d.lines[5].box.y += 0.04;
  expect(holdings(d)[0]).toMatchObject(position);
});
it("retains mixed wrapped issuer with parenthesized suffix", () => {
  const d = frame(
    grid,
    ["River 流域", ...vals.slice(1)],
    ["(A)", "", "", "", ""],
  );
  expect(holdings(d)[0]).toMatchObject({ ...position, name: "River 流域 (A)" });
});
it("keeps glued code followed by a multiword issuer", () =>
  expect(
    holdings(
      frame(
        "600562River 流域 (B)",
        "持仓数量 25",
        "成本价 CNY 7.15",
        "市值 200",
      ),
    )[0],
  ).toMatchObject({ ...position, name: "River 流域 (B)" }));
it("transposed name and cost are not shortened", () =>
  expect(
    holdings(
      frame(
        ["名称", "River 流域 (B)"],
        ["代码", "600562"],
        ["数量", "25"],
        ["均价(元/股)", "7.15"],
        ["市值", "200"],
      ),
    )[0],
  ).toMatchObject({ ...position, name: "River 流域 (B)" }));
it("preserves a wrapped labelled card", () =>
  expect(
    holdings(
      frame(
        "600562",
        "证券名称 River 流域",
        "(A)",
        "持仓数量 25",
        "单位成本(元) 7.15",
        "市值 200",
      ),
    )[0],
  ).toMatchObject({ ...position, name: "River 流域 (A)" }));
it.each(["交易完成", "交易成功", "支付成功"])(
  "standalone event %s cannot replace a separate product with its seller",
  (s) =>
    expect(read(s, "店铺 西岭", "采茶篮", "实付 35 元")).toMatchObject({
      name: "采茶篮",
      storeName: "西岭",
    }),
);
it("a payment-first bill remains a receipt when it includes extra prose", () =>
  expect(
    read(
      "交易详情",
      "已完成",
      "霜行",
      "原价 90 元",
      "服务提示",
      "实收金额 90 元",
    ),
  ).toMatchObject({ storeName: "霜行", name: "霜行", itemKind: "instant" }));
it.each(["CNY 12", "+CN¥12", "12 元"])(
  "keeps refund amount with an unnumbered destination %s",
  (value) =>
    expect(
      read(
        "订单记录",
        "原付款 50 元",
        "退款至原账户 " + value,
        "退款后净额 38 元",
      ),
    ).toMatchObject({
      purchasePriceCents: null,
      evidence: { refundCents: 1200, originalPaidCents: 5000, netCents: 3800 },
    }),
);
it("a named account destination is still private", () => {
  const r = read("订单详情", "实付 50 元", "退款至原账户 12345678 王某 10 元");
  expect(JSON.stringify(r)).not.toMatch(/12345678|王某/);
  expect(r.purchasePriceCents).toBeNull();
  expect(r.evidence?.refundCents).toBeUndefined();
});
it("declared units permit one numeric value after a qualifier", () =>
  expect(
    read(
      "订单详情",
      "币种 美元",
      "商品原价 含税 70",
      "运费 +5",
      "折扣 -10",
      "实付 65",
    ),
  ).toMatchObject({
    priceCurrency: "USD",
    evidence: { originalCents: 7000, arithmeticVerified: true },
  }));
it.each(["Subtotal", "Original Price", "商品总价"])(
  "retains an annotated gross %s on a receipt",
  (key) =>
    expect(
      read(
        "Receipt",
        "Merchant: Ray",
        "Currency: USD",
        key + " incl. tax USD 70.00",
        "Shipping +USD 3.00",
        "Paid USD 73.00",
      ).evidence,
    ).toMatchObject({
      originalCents: 7000,
      shippingCents: 300,
      arithmeticVerified: true,
    }),
);
it("today's supported price is not attributed to an unsupported foreign conversion", () =>
  expect(
    read("商品详情", "现价 AUD 123 (≈ USD 79)").priceCurrency,
  ).toBeUndefined());
it.each(["Amount Due: USD 49", "Not paid USD 49", "PAYMENT PENDING 49 USD"])(
  "unpaid row %s blocks amount assignment",
  (s) =>
    expect(read("Receipt", s, "Total USD 49").purchasePriceCents).toBeNull(),
);
it("uncertain date order is not guessed", () =>
  expect(
    read("Receipt", "Date 05/06/2026", "Paid USD 17").purchaseDate,
  ).toBeNull());
it("an inline price is never the store heading", () => {
  const r = read("订单详情", "青纸伞 35 元", "轻纱帘 11 元", "合计已付 46 元");
  expect(r.storeName).toBeNull();
  expect(r.candidates?.map((c) => c.name)).toEqual(["青纸伞", "轻纱帘"]);
});
it("a masked block before the header cannot consume a whole table", () => {
  const r = read(
    "订单详情",
    "收件人 匿名丁",
    "收货地址 合成路",
    "币种 CNY",
    ["商品", "数量", "金额"],
    ["沙色木碗", "1件", "17"],
    ["青石杯", "1份", "29"],
    "合计已付 46 元",
  );
  expect(r).toMatchObject({
    reviewReason: "products",
    purchasePriceCents: null,
    candidates: [
      { name: "沙色木碗", purchasePriceCents: 1700 },
      { name: "青石杯", purchasePriceCents: 2900 },
    ],
  });
  expect(JSON.stringify(r)).not.toContain("匿名丁");
});
it("table OCR may put each pipe-delimited row in one box", () => {
  const r = read(
    "订单记录",
    "币种 CNY",
    "商品 | 数量 | 金额",
    "沙色木碗 | 1件 | 17",
    "青石杯 | 1份 | 29",
    "合计已付 46 元",
  );
  expect(r).toMatchObject({
    reviewReason: "products",
    purchasePriceCents: null,
    candidates: [
      { name: "沙色木碗", purchasePriceCents: 1700 },
      { name: "青石杯", purchasePriceCents: 2900 },
    ],
  });
});
it("equal-priced items still require actual settlement before a total can be assigned", () => {
  const r = read("订单记录", "沙色木碗 17 元", "青石杯 17 元", "合计 34 元");
  expect(r.purchasePriceCents).toBeNull();
  expect(r.candidates?.map((c) => c.purchasePriceCents)).toEqual([null, null]);
});
it("holds a mixed issuer glued to a code on its trailing word", () =>
  expect(
    holdings(
      frame("名称 代码 数量 成本 市值", "Oak 晨光(A)600562 25 7.15 200"),
    )[0],
  ).toMatchObject({ ...position, name: "Oak 晨光(A)" }));
it("an issuer and code may share a cell under a combined header", () => {
  expect(
    holdings(
      frame(
        ["名称/代码", "数量", "单位成本", "市值"],
        ["Rain 晴谷 600562", "25", "7.15", "200"],
      ),
    )[0],
  ).toMatchObject({ ...position, name: "Rain 晴谷" });
});
it.each([
  "完成即可领取",
  "成功便可发货",
  "完成才能使用",
  "成功可下载",
  "成功后生效",
])("conditional %s with a neighboring quantity cannot prove total", (s) => {
  const r = read("订单记录", "细竹笔", "支付" + s, "总计 33 元");
  expect(r.purchasePriceCents).toBeNull();
  expect(r.evidence?.paidCents).toBeUndefined();
});
it("itemized and settled bill with two surcharges and a signed saving", () => {
  expect(
    read(
      "餐饮外卖",
      "收款方 海湾",
      "交易完成 感谢使用",
      "餐品小计 29 元",
      "配送费 +3 元",
      "餐盒费 +2 元",
      "优惠券 ¥ -8",
      "总计 26 元",
    ),
  ).toMatchObject({
    name: "海湾",
    purchasePriceCents: 2600,
    evidence: {
      originalCents: 2900,
      shippingCents: 500,
      discountCents: 800,
      arithmeticVerified: true,
    },
  });
});
it("an amount proof below private details survives a split sign", () => {
  expect(
    read(
      "订单记录",
      "收货人 匿名乙",
      "币种 CNY",
      ["原价", "99"],
      ["运费", "+", "¥", "8"],
      ["折扣", "CNY", "-", "10"],
      ["实付", "97"],
    ),
  ).toMatchObject({
    purchasePriceCents: 9700,
    evidence: {
      arithmeticVerified: true,
      shippingCents: 800,
      discountCents: 1000,
    },
  });
});
it("an annotated due field on a receipt stays due", () => {
  expect(
    read("Receipt", "Merchant: R88", "Amount Due incl. tax USD 37"),
  ).toMatchObject({
    purchasePriceCents: null,
    evidence: { dueCents: 3700, paymentStatus: "unpaid" },
  });
});
it("a single annotated discount on an already settled receipt is included in arithmetic", () => {
  expect(
    read(
      "电子小票",
      "商户 杏子",
      "订单原价 99 元",
      "优惠 已使用 10 元",
      "实付 89 元",
    ).evidence,
  ).toMatchObject({ arithmeticVerified: true, discountCents: 1000 });
});
it("the first amount in a conversion cannot acquire the converted unit", () =>
  expect(
    read("Order receipt", "Price $15.00 (approx. USD 15.00)").priceCurrency,
  ).toBeUndefined());
it("total and previously paid are separate entities in an English reversal", () =>
  expect(
    read(
      "Receipt",
      "Merchant: Sun Bay",
      "Subtotal USD 65",
      "Shipping USD +5",
      "Total USD 70",
      "Amount Paid USD 70",
      "Refunded USD 70",
      "Net USD 0",
    ),
  ).toMatchObject({
    purchasePriceCents: null,
    evidence: {
      paymentStatus: "refunded",
      originalPaidCents: 7000,
      refundCents: 7000,
      netCents: 0,
      orderTotalCents: 7000,
    },
  }));
it("an inline quantity can follow a price", () => {
  const r = read(
    "订单记录",
    "松纸 27 元 ×1",
    "竹篮 13 元 ×1",
    "合计已付 40 元",
  );
  expect(r).toMatchObject({
    reviewReason: "products",
    candidates: [
      { name: "松纸", purchasePriceCents: 2700 },
      { name: "竹篮", purchasePriceCents: 1300 },
    ],
  });
});
it("candidate prices stay unassigned if item and line amount disagree", () => {
  const r = read(
    "订单记录",
    "币种 CNY",
    ["品名", "单价", "小计"],
    ["松纸", "12", "24"],
    ["竹篮", "6", "6"],
    "合计已付 30 元",
  );
  expect(r.candidates?.map((c) => c.purchasePriceCents)).toEqual([null, null]);
});
it("a security name including a parenthesis and multiple words can share a row with a unit", () => {
  expect(
    holdings(
      frame(
        "名称 代码 份额 成本 市值",
        "River Ocean (B) 600562 25 CNY 7.15 200",
      ),
    )[0],
  ).toMatchObject({ ...position, name: "River Ocean (B)" });
});
it("a shifted two-line header retains the bottom cost and a centered column", () => {
  const d = frame(
    ["证券名称", "份额", "市值"],
    ["证券代码", "参考成本", ""],
    ["远溪科技", "25", "200"],
    ["600562", "7.15", ""],
  );
  d.lines[7].box.y += 0.035;
  expect(holdings(d)[0]).toMatchObject(position);
});
it("a legitimate multiword name with a market suffix is never shortened into the name plus a bare prefix", () => {
  expect(
    holdings(
      frame("Moon 海港 (A) SH600562", "持仓 25", "买入均价 7.15", "市值 200"),
    )[0],
  ).toMatchObject({ ...position, name: "Moon 海港 (A)" });
});
it.each(["ABC123456", "ACB 365412", "332899"])(
  "an account token %s cannot supply a refund amount",
  (id) => {
    const r = read("订单详情", "实付 70 元", "部分退款至原账户 " + id);
    expect(r.purchasePriceCents).toBeNull();
    expect(r.evidence?.refundCents).toBeUndefined();
    expect(JSON.stringify(r)).not.toContain(id.replace(/[^0-9]/g, ""));
  },
);
it("different unit and subtotal currencies preclude per-item allocation", () => {
  const r = read(
    "订单记录",
    ["品名", "单价", "小计"],
    ["松纸", "USD 12", "12 元"],
    ["竹篮", "6 元", "6 元"],
    "合计已付 18 元",
  );
  expect(r.candidates?.map((c) => c.purchasePriceCents)).toEqual([null, null]);
});
