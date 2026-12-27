import { parsePayment } from "../../src/services/payment";
import { it, expect } from "vitest";
import { parseOrderScreenshot as parse } from "../../src/services/orderScreenshotParser";
import { parseHoldingScreenshot as holdings } from "../../src/services/holdingScreenshotParser";
import { screenshotPrice } from "../../src/services/screenshotPrice";
type Row = string | string[];
function grid(...bands: Row[]) {
  return {
    imageWidth: 1200,
    imageHeight: 2100,
    lines: bands.flatMap((band, i) => {
      const row = typeof band === "string" ? [band] : band;
      return row.flatMap((text, j) =>
        text
          ? [
              {
                text,
                box: {
                  x: 0.04 + (j * 0.92) / row.length,
                  y: 0.03 + i * 0.078,
                  width: 0.74 / row.length,
                  height: 0.034,
                },
              },
            ]
          : [],
      );
    }),
  };
}
const read = (...rows: Row[]) => parse(grid(...rows));
const paid = (...rows: Row[]) =>
  read(
    "订单详情",
    "交易完成",
    "檀木圆规",
    "实付 64 元",
    "下单日期 2025.9.18",
    ...rows,
  );
it.each([
  ["本次已获退款 64 元", 6400],
  ["本次已获退款 8 元", 800],
  ["卖家已向您返还 9 元", 900],
  ["已退款 64 元", 6400],
] as const)("refund predicate %s", (s, cents) => {
  expect(paid(s)).toMatchObject({
    purchasePriceCents: null,
    evidence: {
      refundCents: cents,
      originalPaidCents: 6400,
      netCents: 6400 - cents,
      paymentStatus: cents === 6400 ? "refunded" : "partial_refund",
    },
  });
});
it.each(["怎样申请退款？", "查看退款规则"])("action %s", (s) =>
  expect(paid(s).purchasePriceCents).toBe(6400),
);
it("unit in the line below", () => {
  const value = read("播放服务", "现价 21 元", "按月计费");
  expect(screenshotPrice(value, "CNY")).toBeNull();
  expect(value.fieldReviews).toContainEqual(
    expect.objectContaining({ code: "ambiguous_unit" }),
  );
});
function basket(...rows: Row[]) {
  const v = read("订单详情", ...rows);
  expect(v).toMatchObject({
    purchasePriceCents: null,
    orderTotalCents: 4600,
    candidates: ["岩蓝砚台", "漆木笔架"].map((name, i) => ({
      name,
      purchasePriceCents: i ? 1700 : 2900,
      priceCurrency: "CNY",
      sourceBoxes: expect.arrayContaining([
        expect.objectContaining({ x: expect.any(Number) }),
      ]),
    })),
  });
}
it("parallel stacked cards", () =>
  basket(
    ["岩蓝砚台", "漆木笔架"],
    ["单品实付", "单品实付"],
    ["29 元", "17 元"],
    "合计已付 46 元",
  ));
it("native refund geometry in original pixel coordinates", () => {
  const boxes: [string, number, number, number, number][] = [
    ["订单详情", 105, 122, 226, 66],
    ["交易完成", 105, 363, 228, 66],
    ["灰岩折扇", 107, 602, 224, 66],
    ["实付88元", 107, 842, 257, 68],
    ["下单时间2026-04-08", 113, 1088, 512, 56],
    ["本次已获退款88元", 112, 1325, 468, 61],
  ];
  expect(
    parse({
      imageWidth: 1080,
      imageHeight: 1850,
      lines: boxes.map(([text, x, y, w, h]) => ({
        text,
        box: { x: x / 1080, y: y / 1850, width: w / 1080, height: h / 1850 },
      })),
    }),
  ).toMatchObject({
    purchasePriceCents: null,
    evidence: { paymentStatus: "refunded", netCents: 0 },
  });
});
it("short mixed heading survives reading order", () => {
  const doc = grid(
    "订单详情",
    "V97",
    "雪青方盘",
    "实付 73 元",
    "下单时间 2026-01-10",
  );
  for (const lines of [doc.lines, [...doc.lines].reverse()])
    expect(parse({ ...doc, lines })).toMatchObject({
      storeName: "V97",
      name: "雪青方盘",
    });
});
it("stacked vertical items", () =>
  basket(
    "岩蓝砚台",
    "单品实付",
    "29 元",
    "漆木笔架",
    "单品实付",
    "17 元",
    "合计已付 46 元",
  ));
it("adjacent cards with inline values", () =>
  basket(
    ["岩蓝砚台", "漆木笔架"],
    ["单品实付 29 元", "单品实付 17 元"],
    ["合计已付", "46 元"],
  ));
it("basket conflict remains unallocated", () => {
  const v = read(
    "订单详情",
    ["薄荷纸", "水彩笔"],
    ["单品实付 4 元", "单品实付 6 元"],
    "合计已付 13 元",
  );
  expect(v.purchasePriceCents).toBeNull();
  expect(v.candidates?.map((c) => c.purchasePriceCents)).toEqual([null, null]);
});
it("labelled wrap with digits and spaces", () =>
  expect(
    read(
      "订单信息",
      "店铺 青栎",
      "商品名称 远行薄靴",
      "蓝灰色 39 码",
      "规格 标准款",
      "实付 HK$89",
    ),
  ).toMatchObject({
    name: "远行薄靴 蓝灰色 39 码",
    storeName: "青栎",
    skuSpec: "标准款",
    priceCurrency: "HKD",
  }));
it("unlabelled heading above a labelled item", () =>
  expect(read("苇间工坊", "商品名称 羽毛笔", "实付 27 元")).toMatchObject({
    storeName: "苇间工坊",
    name: "羽毛笔",
  }));
it("aligned continuation with a close gap", () => {
  const doc = grid("Lightweight", "Travel Pack 2", "实付 US$56");
  doc.lines[1].box.y = 0.069;
  expect(parse(doc).name).toBe("Lightweight Travel Pack 2");
});
it("multi discount equation", () =>
  expect(
    read(
      "订单详情",
      "商品金额 100 元",
      ["店铺优惠", "-12 元"],
      "满减 8 元",
      "运费 5 元",
      "合计已付 85 元",
    ),
  ).toMatchObject({
    purchasePriceCents: 8500,
    evidence: {
      paymentStatus: "paid",
      originalCents: 10000,
      shippingCents: 500,
      discountCents: 2000,
      arithmeticVerified: true,
    },
  }));
it("arithmetic perturbation", () =>
  expect(
    read("订单详情", "商品金额 100 元", "优惠 12 元", "优惠 8 元", "实付 82 元")
      .purchasePriceCents,
  ).toBeNull());
it("notes across the gutter", () =>
  expect(read("订单详情", ["实付", "(含配送费)", "JP¥520"]).priceCurrency).toBe(
    "JPY",
  ));
it("parenthetical suffix", () =>
  expect(read("订单信息", "实付 £18 (含运费)")).toMatchObject({
    purchasePriceCents: 1800,
    priceCurrency: "GBP",
  }));
it("inline currency declaration", () =>
  expect(read("订单详情 (人民币计价)", "实付 ¥30").priceCurrency).toBe("CNY"));
it("payment date rank across a channel", () =>
  expect(
    read(
      "订单详情",
      "渠道 雁行",
      "预计送达 2026-11-03",
      "下单日期 2026-11-01",
      "成交时间 2026-11-02 17:20 周一",
      "实付 €50",
    ),
  ).toMatchObject({
    purchaseDate: "2026-11-02",
    occurredTime: "17:20",
    priceCurrency: "EUR",
  }));
it("segmented payment", () =>
  expect(
    read(
      "账单详情",
      "交易对方 K8",
      "交易完成",
      "",
      "",
      ["实扣", "US$12"],
      ["支付时间", "2025/8/2 9:08 周六"],
    ),
  ).toMatchObject({
    name: "K8",
    storeName: "K8",
    purchasePriceCents: 1200,
    priceCurrency: "USD",
    purchaseDate: "2025-08-02",
    occurredTime: "09:08",
    evidence: { paidCents: 1200 },
  }));
it("takeout with separate fees", () =>
  expect(
    read(
      "餐饮外卖",
      "门店 麦禾",
      "支付成功",
      "餐品小计 42 元",
      "餐盒费 2 元",
      "配送费 3 元",
      "商家优惠 5 元",
      "总计 42 元",
    ),
  ).toMatchObject({
    name: "麦禾",
    purchasePriceCents: 4200,
    evidence: { shippingCents: 500, arithmeticVerified: true },
  }));
it("unsigned hero amount", () => {
  const doc = grid(
    "付款凭证",
    "松间栈",
    "HK$71",
    "交易完成",
    "消费日期 2026/6/2",
  );
  doc.lines[2].box.height *= 1.8;
  expect(parse(doc)).toMatchObject({
    name: "松间栈",
    purchasePriceCents: 7100,
    priceCurrency: "HKD",
    purchaseDate: "2026-06-02",
  });
});
it("status followed by a balance summary", () =>
  expect(
    read("交易详情", "商户 乙", "交易已完成，资金已到账", "消费总额 22 元"),
  ).toMatchObject({ name: "乙", evidence: { paidCents: 2200 } }));
it("split merchant and timestamp", () =>
  expect(
    read(
      "支付凭证",
      ["收款方", "A7"],
      "已付 32 元",
      "结算时间",
      "2024年7月8日",
      "15:20:36 交易成功",
    ),
  ).toMatchObject({
    name: "A7",
    occurredTime: "15:20",
    purchaseDate: "2024-07-08",
  }));
it("status reversal", () => {
  for (const status of ["交易完成", "扣款失败"])
    expect(
      read("交易详情", "商户 C3", status, "应付 15 元").purchasePriceCents,
    ).toBe(status === "交易完成" ? 1500 : null);
});
it("reversal after an empty section", () =>
  expect(
    read(
      "支付凭证",
      "收款商户 丰禾",
      "支付成功",
      "实收 52 元",
      "",
      "",
      "款项已全额退还 52 元",
    ),
  ).toMatchObject({
    purchasePriceCents: null,
    evidence: { refundCents: 5200, netCents: 0 },
  }));
it("non-transaction instruction page", () =>
  expect(read("常见问题", "交易金额 5 元", "支付成功")).toMatchObject({
    nonTransaction: true,
    purchasePriceCents: null,
  }));
it("due and refund evidence", () =>
  expect(
    read(
      "订单详情",
      "应付 66 元",
      "原实付 66 元",
      "部分退款 9 元",
      "净支出 57 元",
    ),
  ).toMatchObject({
    purchasePriceCents: null,
    evidence: {
      dueCents: 6600,
      netCents: 5700,
      refundCents: 900,
      originalPaidCents: 6600,
    },
  }));
it("current over offer with related items", () =>
  expect(
    read(
      "手写板",
      "划线价 70 元",
      "券后价 48 元",
      "售价 55 元",
      "相关推荐",
      "售价 9 元",
    ),
  ).toMatchObject({ purchasePriceCents: 5500, priceCurrency: "CNY" }));
it("prominent quote without a masthead", () => {
  const doc = grid("圆形边桌", "€75", "原价 €99", "€88");
  doc.lines[1].box.height *= 1.8;
  expect(parse(doc).purchasePriceCents).toBe(7500);
});
it("unit above", () =>
  expect(read("会员服务", "按期", "现价 17 元").purchasePriceCents).toBeNull());
it("starting price to the right", () =>
  expect(read("桌布", ["现价 45 元", "起售"]).purchasePriceCents).toBeNull());
it("separate plan has its own digits", () =>
  expect(read("皮包", "现价 160 元", "每月 16 元").purchasePriceCents).toBe(
    16000,
  ));
it("removing declaration removes certainty", () => {
  for (const label of ["币种:CNY(人民币)", ""])
    expect(read("纸镇", label, "售价 ¥32").priceCurrency).toBe(
      label ? "CNY" : undefined,
    );
});
it("private row breaks binding but keeps labelled evidence", () => {
  const result = read(
    "订单详情",
    "收件人 林某",
    "电话 13800001111",
    "",
    "付款时间 2026/4/6 08:05",
    "实付 36 元",
    "已向买方退还 4 元",
  );
  expect(JSON.stringify(result)).not.toMatch(/林某|13800001111/);
  expect(result).toMatchObject({
    purchaseDate: "2026-04-06",
    purchasePriceCents: null,
    evidence: { netCents: 3200 },
  });
});
it("merchant beyond the mask", () =>
  expect(
    read("订单详情", "收货地址 某路一号", "店铺名称 西渡", "实付 17 元"),
  ).toMatchObject({ storeName: "西渡", priceCurrency: "CNY" }));
it("identifier cannot fill merchant", () =>
  expect(
    read("账单详情", "商户名称 12345678123456", "实付 31 元").name,
  ).toBeNull());
it("two unlabelled dates are ambiguous", () =>
  expect(
    read("订单详情", "2026-01-02", "2026-03-02", "实付 31 元").purchaseDate,
  ).toBeNull());
it("scale and rename invariance", () => {
  for (const [name, key, scale] of [
    ["番木", "实付", 0.8],
    ["N5", "实际付款", 1],
  ] as const) {
    const doc = grid("账单详情", ["交易对方", name], [key, "USD 33"]);
    for (const line of doc.lines)
      for (const k of ["x", "y", "height", "width"] as const)
        line.box[k] *= scale;
    expect(parse(doc)).toMatchObject({
      name,
      purchasePriceCents: 3300,
      priceCurrency: "USD",
    });
  }
});
const headers = ["代码", "名称", "份额", "成本价", "市值"];
const data = ["510762", "Big 舟 ETF", "100", "3.50/份", "350"];
const fund = {
  symbol: "510762",
  name: "Big 舟 ETF",
  shares: "100",
  avgCost: "3.50",
  marketValue: "350",
};
function one(...bands: Row[]) {
  return holdings(grid("当前持仓", ...bands))[0];
}
it("fund reordered columns", () => {
  for (const order of [
    [0, 1, 2, 3, 4],
    [4, 1, 0, 3, 2],
  ])
    expect(
      one(
        order.map((i) => headers[i]),
        order.map((i) => data[i]),
      ),
    ).toMatchObject(fund);
});
it("grouped heading over leaves", () =>
  expect(one(["证券信息", "持仓", "估值"], headers, data)).toMatchObject(fund));
it("transpose with intermediate metrics", () =>
  expect(
    one(
      ["代码", "00089.HK"],
      ["名称", "Pine River"],
      ["持股数", "50 股"],
      ["涨跌幅", "5%"],
      ["成本", "HK$2/股"],
      ["市值", "HK$100"],
    ),
  ).toMatchObject({
    symbol: "00089",
    name: "Pine River",
    shares: "50",
    avgCost: "2",
    marketValue: "100",
  }));
it("transposed fragments", () => {
  const doc = grid(
    ["代码", "600781"],
    ["名称", "Nova"],
    ["持股数", "100"],
    ["盈亏", "12"],
    ["成本", "CNY"],
    ["市值", "350"],
  );
  const add = (i: number, text: string) => {
    const cell = doc.lines[2 * i + 1];
    cell.box.width = 0.12;
    doc.lines.push({ text, box: { ...cell.box, x: cell.box.x + 0.14 } });
  };
  add(1, "Sun");
  add(2, "股");
  add(4, "3.50");
  expect(holdings(doc)[0]).toMatchObject({
    name: "Nova Sun",
    avgCost: "3.50",
    shares: "100",
    marketValue: "350",
  });
});
it("mini grid card", () =>
  expect(
    one(
      "蓝砂矿业 SH.600781",
      ["持仓数量", "成本价", "市值"],
      ["50", "8/股", "400"],
    ),
  ).toMatchObject({
    symbol: "600781",
    name: "蓝砂矿业",
    shares: "50",
    avgCost: "8",
    marketValue: "400",
  }));
it("card with unrelated metric", () =>
  expect(
    one(
      "飞羽",
      "00089",
      "持股数 25 股",
      "当日盈亏 -10",
      "成本价 12/股",
      "市值 300",
    ),
  ).toMatchObject({
    symbol: "00089",
    shares: "25",
    avgCost: "12",
    marketValue: "300",
  }));
it("wide table with a tall identity", () => {
  const doc = grid(
    ["证券代码", "证券名称", "持股数", "占比", "操作", "成本价", "市值"],
    ["600781", "秦山", "50", "5%", "查看", "2.4", "120"],
  );
  const name = doc.lines[8];
  name.box.y -= 0.02;
  name.box.height += 0.04;
  expect(holdings(doc)[0]).toMatchObject({
    name: "秦山",
    shares: "50",
    avgCost: "2.4",
    marketValue: "120",
  });
});
it("missing metric does not remove identity", () =>
  expect(
    one(headers, ["SZ000765", "青瓦", "--", "9.13/股", "230"]),
  ).toMatchObject({
    symbol: "000765",
    name: "青瓦",
    avgCost: "9.13",
    marketValue: "230",
  }));
it("ignore watchlist and history", () =>
  expect(
    holdings(
      grid(
        "当前持仓",
        headers,
        data,
        "自选",
        headers,
        ["600789", "冷杉", "23", "8", "184"],
        "历史持仓",
        headers,
        ["600787", "晴空", "11", "4", "44"],
      ),
    ).map((r) => r.symbol),
  ).toEqual(["510762"]));
it("merchant and item occupy distinct unlabelled blocks", () => {
  expect(read("Rainstone", "露营灯", "实付 78 元")).toMatchObject({
    channel: null,
    storeName: "Rainstone",
    name: "露营灯",
  });
});
it("close aligned title under a merchant label", () => {
  const doc = grid(
    "订单详情",
    "商户 荷塘",
    "树影系列",
    "夜色 24 码",
    "实付 88 元",
  );
  doc.lines[3].box.y = doc.lines[2].box.y + 0.041;
  expect(parse(doc).name).toBe("树影系列 夜色 24 码");
});
it("role after a status with numeric notes", () => {
  expect(
    read(
      "账单详情",
      "当前状态 交易已完成",
      "收款方 玖禾",
      "原支付 50 元",
      "本次已返还 12 元",
      "净额 38 元",
    ),
  ).toMatchObject({
    purchasePriceCents: null,
    evidence: { originalPaidCents: 5000, refundCents: 1200, netCents: 3800 },
  });
});
it("original debit and explicit net retained after a refund", () => {
  expect(
    read(
      "支付凭证",
      "交易完成",
      "-HK$75",
      "已部分退还 HK$15",
      "退款后实付 HK$60",
    ),
  ).toMatchObject({
    purchasePriceCents: null,
    evidence: {
      originalPaidCents: 7500,
      netCents: 6000,
      paymentStatus: "partial_refund",
    },
  });
});
it("refund label after a neutral prefix overrides paid", () =>
  expect(paid("本单返还金额 11 元")).toMatchObject({
    purchasePriceCents: null,
    evidence: { refundCents: 1100, netCents: 5300 },
  }));
it("terminal status before help control", () =>
  expect(paid("已支付，如何申请退款？").purchasePriceCents).toBe(6400));
it("quarterly price above a disclaimer", () =>
  expect(
    read("服务", "售价 45 元", "按季度计费").purchasePriceCents,
  ).toBeNull());
it("non-price explanatory cell inside a key/value row", () =>
  expect(read("订单详情", ["订单实付", "含税及配送费", "US$42"])).toMatchObject(
    {
      priceCurrency: "USD",
      purchasePriceCents: 4200,
      evidence: { paidCents: 4200 },
    },
  ));
it("adjacent independent prices must not be merged", () =>
  expect(
    read("商品详情", ["售价", "EUR 20"], "售价 EUR 30").purchasePriceCents,
  ).toBeNull());
it("inline and suffix unit declarations", () =>
  expect(read("订单详情", "明细以人民币计价", "实付 ¥20").priceCurrency).toBe(
    "CNY",
  ));
it("unlabelled single item following payment metadata", () =>
  expect(
    read("订单详情", "店铺 远川", "商品名 麻布袋", "单品实付 27 元"),
  ).toMatchObject({
    name: "麻布袋",
    purchasePriceCents: 2700,
    priceCurrency: "CNY",
  }));
it("mixed basket keeps the total separate from ambiguous items", () => {
  const result = read(
    "订单详情",
    ["香囊", "书签"],
    ["单品实付 $12", "单品实付 HK$20"],
    "总计 HK$32",
  );
  expect(result).toMatchObject({
    purchasePriceCents: null,
    orderTotalCents: 3200,
  });
  expect(result.candidates?.map((c) => c.purchasePriceCents)).toEqual([
    null,
    null,
  ]);
});
it("status is not a merchant on an unsigned receipt", () =>
  expect(
    read("支付凭证", "交易已完成", "谷底驿站", "实扣 46 元"),
  ).toMatchObject({ name: "谷底驿站", purchasePriceCents: 4600 }));
it("same merchant below an intervening privacy mask", () =>
  expect(
    read(
      "订单详情",
      "收件人 张某",
      "商品名称 木盒",
      "商家 蓝川",
      "原价 23 元",
      "实付 23 元",
    ),
  ).toMatchObject({
    name: "木盒",
    storeName: "蓝川",
    purchasePriceCents: 2300,
  }));
it("post-purchase status plus related offers", () =>
  expect(
    read("纸灯", "现价 €78", "更多相似款", "现价 €10", "现价 €20")
      .purchasePriceCents,
  ).toBe(7800));
it("repeated subordinate cards below a primary quote", () => {
  const doc = grid(
    "订书机",
    "现价 52 元",
    ["竹纸", "墨水"],
    ["现价 30 元", "现价 36 元"],
    ["彩笔", "皮夹"],
    ["现价 11 元", "现价 18 元"],
  );
  doc.lines[1].box.height *= 1.7;
  expect(parse(doc).purchasePriceCents).toBe(5200);
});
it("an intervening date blocks a detached period note", () =>
  expect(
    read("商品详情", "现价 72 元", "促销截止 2026/12/1", "按月计费")
      .purchasePriceCents,
  ).toBe(7200));
it("reordered transpose with two instruments and a non-price row", () => {
  const rows = grid(
    ["名称", "波光", "渔舟"],
    ["占比", "5%", "25%"],
    ["代码", "600671.SH", "HK.00007"],
    ["成本价", "2/股", "7/股"],
    ["持股数", "100", "60"],
    ["市值", "200", "420"],
  );
  expect(holdings({ ...rows, lines: rows.lines.reverse() })).toMatchObject([
    {
      name: "波光",
      symbol: "600671",
      shares: "100",
      avgCost: "2",
      marketValue: "200",
    },
    {
      name: "渔舟",
      symbol: "00007",
      shares: "60",
      avgCost: "7",
      marketValue: "420",
    },
  ]);
});
it("split name on a separate baseline followed by next row", () => {
  const rows = grid(
    headers,
    ["600821", "Moon", "50", "10", "500"],
    ["", "Research", "", "", ""],
    ["600822", "夏意", "100", "12", "1200"],
  );
  expect(holdings(rows)).toMatchObject([
    { symbol: "600821", name: "Moon Research", shares: "50" },
    { symbol: "600822", name: "夏意", shares: "100" },
  ]);
});
it("group titles span just the trailing leaves", () => {
  const rows = grid(
    ["证券代码", "名称", "持仓信息", "估值"],
    ["", "", "数量", "成本价", "市值"],
    ["600781", "微光", "32", "2.6", "83.2"],
  );
  rows.lines[1].box.x = 0.224;
  rows.lines[2].box.x = 0.408;
  rows.lines[2].box.width = 0.32;
  rows.lines[3].box.x = 0.776;
  expect(holdings(rows)[0]).toMatchObject({
    symbol: "600781",
    name: "微光",
    shares: "32",
    avgCost: "2.6",
    marketValue: "83.2",
  });
});
it("fund code with share unit and no fund header", () =>
  expect(
    one(headers, ["159662", "海岸 ETF", "100 份", "1.80/份", "180"]),
  ).toMatchObject({
    symbol: "159662",
    shares: "100",
    avgCost: "1.80",
    marketValue: "180",
  }));
it("shares held in the exchange version of a fund", () =>
  expect(
    one(headers, ["510762.SH", "山涧 ETF", "70 股", "2.40/股", "168"]),
  ).toMatchObject({
    symbol: "510762",
    shares: "70",
    avgCost: "2.40",
    marketValue: "168",
  }));
it("mini grid followed by another independent card", () => {
  const rows = grid(
    "倚楼 00008",
    ["数量", "盈亏", "均价", "市值"],
    ["45", "15", "2", "90"],
    "海角 00009",
    ["数量", "市值", "均价"],
    ["22", "44", "2"],
  );
  expect(holdings(rows)).toMatchObject([
    { symbol: "00008", shares: "45", avgCost: "2", marketValue: "90" },
    { symbol: "00009", shares: "22", avgCost: "2", marketValue: "44" },
  ]);
});
it("parallel item values are never a missing total", () => {
  const v = read(
    "订单详情",
    ["纱灯", "草纸"],
    ["单品实付", "单品实付"],
    ["30 元", "19 元"],
  );
  expect(v.orderTotalCents).toBeUndefined();
  expect(v.purchasePriceCents).toBeNull();
  expect(v.candidates?.map((c) => c.purchasePriceCents)).toEqual([null, null]);
});
it("amount due alone does not prove settlement after payment failure", () => {
  const v = read(
    "支付凭证",
    "交易对方 远渡",
    "银行扣款失败",
    "应付 HK$72",
    "消费金额 HK$72",
  );
  expect(v).toMatchObject({
    purchasePriceCents: null,
    evidence: { paymentStatus: "unpaid", dueCents: 7200 },
  });
});
it("an interval unit on a neighbouring row still blocks a tagged amount", () => {
  expect(
    read("商品详情", "现价 ¥34", "每年续订", "人民币计价").purchasePriceCents,
  ).toBeNull();
});
it("a pasted screenshot with a matching channel and product keeps its name", () => {
  expect(read("渠道 谷仓", "商品名称 谷仓", "实付 ¥28").name).toBe("谷仓");
});
it("same-word heading and product remain independent", () => {
  expect(read("渠道 冷泉", "冷泉", "实付 ¥28").name).toBe("冷泉");
});
it("a bill may explicitly give the net without the original price", () => {
  expect(read("账单详情", "部分退款 10 元", "净支出 16 元")).toMatchObject({
    purchasePriceCents: null,
    evidence: { refundCents: 1000, netCents: 1600 },
  });
});
it("do not confirm masked placeholders as a payable amount", () => {
  const v = read(
    "订单详情",
    "收货人 王某",
    "实付",
    "手机 13800001111",
    "28 元",
    "付款时间 2026/04/02",
  );
  expect(v.priceCurrency).toBeUndefined();
  expect(v.purchaseDate).toBe("2026-04-02");
});
it("privacy and a separated date do not suppress the next time", () => {
  const v = read(
    "订单详情",
    "收货地址 甸园",
    "实付 24 元",
    "成交日期",
    "2026-06-02",
    "16:28 星期二",
  );
  expect(v).toMatchObject({
    purchasePriceCents: 2400,
    purchaseDate: "2026-06-02",
    occurredTime: "16:28",
  });
});
it("unsigned terminal total is also evidence of the original payment", () => {
  const v = read("账单详情", "交易完成", "总计 34 元", "全额退款 34 元");
  expect(v).toMatchObject({
    purchasePriceCents: null,
    evidence: {
      paymentStatus: "refunded",
      originalPaidCents: 3400,
      orderTotalCents: 3400,
      netCents: 0,
    },
  });
});
it("a plain title may fold before an explicit specification", () => {
  const v = grid("璀璨", "灰色 28 码", "规格 藏青", "实付 56 元");
  v.lines[1].box.y = 0.069;
  expect(parse(v)).toMatchObject({
    name: "璀璨 灰色 28 码",
    skuSpec: "藏青",
    channel: null,
  });
});
it("the public receipt API keeps only the receipt projection", () => {
  const doc = grid("支付凭证", "收款方 岩青", "实付 37 元", "收款人 王某");
  const out = parsePayment(doc.lines, new Set([doc.lines[3]]));
  expect(out.result).toMatchObject({ name: "岩青", purchasePriceCents: 3700 });
  expect(JSON.stringify(out)).not.toMatch(/王某|observations|visible/);
});
it("the amount and its declaration may share a box", () => {
  expect(read("订单详情", "小碟", "实付 ¥12（人民币计价）")).toMatchObject({
    purchasePriceCents: 1200,
    priceCurrency: "CNY",
  });
});
it("do not borrow currency from another plan", () =>
  expect(
    read("订单详情", "实付 $49", "优惠 HK$9").priceCurrency,
  ).toBeUndefined());
it("an incomplete basket retains the two identities but no total", () => {
  const v = read(
    "订单详情",
    ["沙漏", "羽笔"],
    ["单品实付", "单品实付"],
    ["30 元", "--"],
  );
  expect(v.orderTotalCents).toBeUndefined();
  expect(v.purchasePriceCents).toBeNull();
  expect(v.candidates?.map((c) => c.name)).toEqual(["沙漏", "羽笔"]);
});
it("a merchant can start with digits or end with letters", () => {
  for (const heading of ["7Z", "禾9", "L3N", "08 Atelier"]) {
    const v = read("订单详情", heading, "靛青盘", "实付 45 元");
    expect(v).toMatchObject({
      storeName: heading,
      name: "靛青盘",
      purchasePriceCents: 4500,
    });
  }
});
it("single physical receipt with two visible settlement fields", () => {
  expect(
    read(
      "支付凭证",
      "商户 南岸",
      "交易已完成",
      "订单金额 90 元",
      "配送费 4 元",
      "平台优惠 7 元",
      "满减 11 元",
      "合计 76 元",
    ),
  ).toMatchObject({
    name: "南岸",
    purchasePriceCents: 7600,
    evidence: {
      originalCents: 9000,
      shippingCents: 400,
      discountCents: 1800,
      arithmeticVerified: true,
    },
  });
});
it("split table units in horizontal columns", () => {
  const doc = grid(
    ["代码", "名称", "数量", "成本价", "市值"],
    ["600733", "新纱", "58", "CNY", "348"],
  );
  const cost = doc.lines[8];
  cost.box.width = 0.05;
  doc.lines.push({ text: "6/股", box: { ...cost.box, x: cost.box.x + 0.06 } });
  expect(holdings(doc)[0]).toMatchObject({
    symbol: "600733",
    avgCost: "6",
    currency: "CNY",
  });
});
it("a separate column aligns an interval under the number", () => {
  const v = grid("商品详情", ["现价", "16 元"], "分期付款");
  const last = v.lines.at(-1)!;
  last.box.x = 0.62;
  last.box.width = 0.18;
  expect(parse(v).purchasePriceCents).toBeNull();
});
it("a nominal amount and payable field do not prove payment", () => {
  expect(
    read("交易详情", "交易金额 90 元", "应付 90 元").purchasePriceCents,
  ).toBeNull();
});
it("a counted basket uses an explicit total even without a paid label", () => {
  expect(
    read(
      "订单详情",
      "笔筒",
      "单价 19 元",
      "×1",
      "台灯",
      "单价 31 元",
      "×1",
      "总计 50 元",
    ),
  ).toMatchObject({ purchasePriceCents: null, orderTotalCents: 5000 });
});
it("a separate time value follows the highest ranked date", () => {
  expect(
    read(
      "支付凭证",
      "消费时间 2025/12/19 17:11",
      "下单日期 2025/12/18",
      "支付时间 2025/12/20",
      "08:41 周六",
      "实付 22 元",
    ),
  ).toMatchObject({ purchaseDate: "2025-12-20", occurredTime: "08:41" });
});
