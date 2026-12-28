import { expect, it } from "vitest";
import { parseOrderScreenshot } from "../../src/services/orderScreenshotParser";

function parse(...rows: (string | [string, number])[]) {
  return parseOrderScreenshot({
    imageWidth: 1000,
    imageHeight: 2000,
    lines: rows
      .map((row, i) => {
        const [text, x] = typeof row === "string" ? [row, 0.35] : row;
        return {
          text,
          box: { x, y: 0.16 + i * 0.04, width: 0.45, height: 0.025 },
        };
      })
      .reverse(),
  });
}

it("anchors the JD cover to the product and preserves truncation", () => {
  expect(
    parse(
      "期望配送时间 2026-05-05",
      "CUKTECH京东自... ",
      ["120W快充", 0.05],
      "CUKTEC…",
      "数量 ×1，【套装】] ∨",
      "原价¥399",
      "共减¥100",
      "合计 ¥299",
      "实付款",
      "￥289.80",
      "支付时间 2026-04-27",
      "下单时间 2026年4月26日",
    ),
  ).toEqual({
    reviewReason: "payment",
    evidence: expect.objectContaining({
      arithmeticVerified: false,
      originalCents: 39900,
      discountCents: 10000,
    }),
    fieldReviews: [
      expect.objectContaining({ code: "conflict" }),
      expect.objectContaining({ code: "ambiguous_currency" }),
      expect.objectContaining({ code: "truncated" }),
    ],
    recognitionMode: "order_screenshot",
    imageLabels: [],
    modelHints: [],
    name: "CUKTEC…",
    titleTruncated: true,
    purchasePriceCents: null,
    priceCurrency: undefined,
    purchaseDate: "2026-04-27",
    channel: null,
    storeName: "CUKTECH京东自...",
    suggestedCategoryId: "digital",
    skuSpec: "套装",
    thumbnailCropBox: { x: 0.025, y: 0.28, width: 0.3, height: 0.15 },
    confidence: 0.5,
    warnings: ["partial", "title_truncated"],
    sourceEngine: "ocr",
  });
});
it("prioritizes payment over presale, promotion and split creation dates", () => {
  expect(
    parse(
      "预售，4月26日01:47前发货",
      "玩具旗舰店 >",
      "星云手办 ∨",
      "放入我的潮玩柜",
      "商品总价 ¥29",
      "支付优惠 -¥0.3",
      "实付款 28.70元",
      "付款时间 2026-04-25",
      "创建时间",
      "2026/4/24",
      "支付宝交易号 0000",
    ),
  ).toMatchObject({
    channel: null,
    name: "星云手办",
    skuSpec: null,
    purchasePriceCents: 2870,
    purchaseDate: "2026-04-25",
    suggestedCategoryId: "hobby",
    confidence: 0.75,
    warnings: ["partial"],
    thumbnailCropBox: null,
  });
});
it("stops at the PDD recommendation feed", () => {
  expect(
    parse(
      "多多支付",
      "纯棉短袖",
      "白色 XL",
      "实付(免运费) ¥9.9",
      "成交时间 2026-05-06",
      "拼单时间 2026.4.26",
      "来拼小圈",
      "热门手机",
      "实付 ¥600",
      "下单时间 2026-03-03",
    ),
  ).toMatchObject({
    channel: null,
    name: "纯棉短袖",
    skuSpec: "白色 XL",
    purchasePriceCents: 990,
    purchaseDate: "2026-05-06",
    suggestedCategoryId: "clothes",
  });
});
it("drops contact blocks, listing price and Xianyu ads", () => {
  const result = parse(
    "感谢使用闲鱼",
    "收货信息",
    "样本甲",
    "19900000000",
    "虚拟市演示街道",
    "卖家昵称 样本乙",
    "机械键盘",
    "¥199",
    "成交价 ¥88",
    "付款时间 2026-03-01",
    "银行卡尾号 0000",
    "品牌特卖",
    "清仓1折起",
    "加湿器",
    "¥9",
  );
  expect(result).toMatchObject({
    name: "机械键盘",
    channel: "闲鱼",
    storeName: null,
    skuSpec: null,
    purchasePriceCents: 8800,
    suggestedCategoryId: "peripheral",
  });
  expect(JSON.stringify(result)).not.toMatch(/样本|虚拟|0000/);
});
it("returns partial for receipts without a thumbnail", () => {
  expect(
    parse(["小票", 0.05], ["洗面奶  ¥25", 0.05], "2026-02-28"),
  ).toMatchObject({
    name: "洗面奶",
    purchasePriceCents: 2500,
    channel: null,
    purchaseDate: "2026-02-28",
    suggestedCategoryId: "daily",
    warnings: ["partial"],
    thumbnailCropBox: null,
  });
});
it("never invents missing data", () => {
  expect(parse()).toMatchObject({
    name: null,
    purchasePriceCents: null,
    purchaseDate: null,
    thumbnailCropBox: null,
    suggestedCategoryId: null,
    warnings: ["partial"],
  });
  expect(
    parse(
      "京东超市",
      "订单详情",
      "下单时间 2026-02-30",
      "期望配送时间 2026-05-05",
      "共减¥99",
      "品牌特卖",
      "手机",
      "¥55",
    ),
  ).toMatchObject({
    name: null,
    channel: "京东超市",
    purchasePriceCents: null,
    purchaseDate: null,
    thumbnailCropBox: null,
  });
});

it("keeps a unique date despite ambiguous geometry and a bare quantity", () => {
  expect(
    parse("天猫", ["星云纪念品", 0.24], "×1", "到手 ¥18", "2026-10-02"),
  ).toMatchObject({
    name: "星云纪念品",
    skuSpec: null,
    purchaseDate: "2026-10-02",
    thumbnailCropBox: null,
    suggestedCategoryId: "other",
    purchasePriceCents: 1800,
  });
  expect(
    parse("秒送", "台灯", "合计 ¥40", "下单时间 2026-09-01"),
  ).toMatchObject({
    suggestedCategoryId: "home",
    purchasePriceCents: null,
    evidence: { orderTotalCents: 4000 },
  });
  expect(
    parse("台灯", "交易完成", "合计 40 元", "下单时间 2026-09-01"),
  ).toMatchObject({ purchasePriceCents: 4000 });
});

it("sorts a shared row, ignores integer IDs, and accepts receipt decimals", () => {
  const box = { x: 0.35, y: 0.2, width: 0.3, height: 0.03 };
  expect(
    parseOrderScreenshot({
      imageWidth: 1200,
      imageHeight: 2400,
      lines: [
        { text: "¥99", box: { ...box, x: 0.7 } },
        { text: "无线耳机", box },
        { text: "京东自营", box: { ...box, y: 0.1 } },
      ],
    }),
  ).toMatchObject({
    name: "无线耳机",
    thumbnailCropBox: { y: 0.2 },
    purchasePriceCents: 9900,
  });
  expect(parse("123", "9.50")).toMatchObject({ purchasePriceCents: 950 });
});
it("avoids promoting contact data and order metadata into title or specification", () => {
  expect(
    parse(
      "收货地址",
      "样本甲",
      "虚构市测试路",
      "闲鱼",
      "折叠椅",
      "订单号 000000000000",
      "成交价 ¥70",
    ),
  ).toMatchObject({ name: "折叠椅", skuSpec: null });
  expect(
    parse("淘宝", "订单详情", "收货人 样本甲", "旅行箱", "实付款：130.00"),
  ).toMatchObject({ name: "旅行箱", purchasePriceCents: 13000 });
  expect(
    parse(
      "拼多多",
      "待评价",
      "商品信息",
      "便携风扇",
      "订单编号",
      "样本流水",
      "实付 ¥15",
    ),
  ).toMatchObject({ name: "便携风扇", skuSpec: null });
});
it("never borrows a discount after a split label or an adjacent fallback amount", () => {
  expect(
    parse("京东", "电源", "到手 ¥70", "实付款", "共减¥20", "¥99"),
  ).toMatchObject({ purchasePriceCents: 7000 });
  expect(
    parse("闲鱼", "旅行箱", "挂牌价 ¥200", "实付 ¥99", "成交价 ¥85"),
  ).toMatchObject({ purchasePriceCents: null, reviewReason: "payment" });
});

it("suppresses crops intersecting contact rows or the recommendation feed", () => {
  for (const row of ["收货信息", "来拼小圈"]) {
    expect(parse("拼多多", "背包", "蓝色", [row, 0.04])).toMatchObject({
      name: "背包",
      thumbnailCropBox: null,
    });
  }
});
it("separates digits of a phone from the amount and discards a split name", () => {
  expect(
    parse(
      "闲鱼",
      "样本甲",
      "199",
      "0000",
      "0000",
      "演示公寓",
      "背包",
      "成交价 ¥30",
    ),
  ).toMatchObject({ name: "背包", purchasePriceCents: 3000 });
});
it("accepts a left-aligned listing with no crop and a split free-shipping total", () => {
  expect(
    parse("再次拼单", ["旅行背包", 0.1], "实付(免运费)", "¥0.01"),
  ).toMatchObject({
    name: "旅行背包",
    thumbnailCropBox: null,
    purchasePriceCents: 1,
  });
});

it.each([
  ["Camera", "相机", "digital"],
  ["Footwear", "鞋子", "clothes"],
  ["Furniture", "家具", "home"],
  ["Bag", "包", "clothes"],
])(
  "uses confident visual evidence for %s without text",
  (label, name, suggestedCategoryId) => {
    const imageLabels = [{ label, confidence: 0.9 }];
    expect(
      parseOrderScreenshot({
        imageWidth: 1000,
        imageHeight: 1000,
        lines: [],
        imageLabels: [
          ...imageLabels,
          { label: "样本甲", confidence: 0.99 },
          { label: "Chair", confidence: 0.1 },
          { label: "Camera", confidence: 2 },
        ],
      }),
    ).toMatchObject({
      imageLabels,
      recognitionMode: "product_photo",
      name,
      suggestedCategoryId,
      purchasePriceCents: null,
      purchaseDate: null,
      thumbnailCropBox: null,
    });
  },
);
it("uses labels for a truncated title and keeps order facts authoritative", () => {
  const box = { x: 0.32, y: 0.4, width: 0.5, height: 0.04 };
  const imageLabels = [
    { label: "Electronics", confidence: 0.88 },
    { label: "Shoe", confidence: 0.75 },
  ];
  const recognize = (text: string) =>
    parseOrderScreenshot({
      imageWidth: 800,
      imageHeight: 1600,
      imageLabels,
      lines: [
        { text, box },
        { text: "实付款 ¥20", box: { ...box, y: 0.45 } },
      ],
    });
  expect(recognize("XYZ…")).toMatchObject({
    recognitionMode: "order_screenshot",
    name: "XYZ…",
    titleTruncated: true,
    suggestedCategoryId: "digital",
    purchasePriceCents: 2000,
    imageLabels,
  });
  expect(recognize("收藏手办")).toMatchObject({ suggestedCategoryId: "hobby" });
});

it("does not turn sparse text on a product into order fields", () => {
  const box = { x: 0.12, y: 0.2, width: 0.2, height: 0.02 };
  const imageLabels = [{ label: "Camera", confidence: 0.91 }];
  const read = (text: string) =>
    parseOrderScreenshot({
      imageWidth: 800,
      imageHeight: 600,
      imageLabels,
      lines: [{ text, box }],
    });
  expect(read("Lens")).toMatchObject({
    recognitionMode: "product_photo",
    name: "相机",
    skuSpec: null,
  });
  expect(read("订单详情")).toMatchObject({
    recognitionMode: "order_screenshot",
    name: null,
  });
});
it("prioritizes paid totals over inline savings and ignores isolated seller details", () => {
  expect(
    parse(
      "京东自营",
      "便携充电宝",
      "原价 ¥299",
      "实付款 ¥210.50 共减¥88.50",
      "下单时间 2026-04-20",
    ),
  ).toMatchObject({ name: "便携充电宝", purchasePriceCents: 21050 });
  expect(
    parse("闲鱼", "卖家昵称", "SyntheticSeller", "帆布包", "成交价 ¥12"),
  ).toMatchObject({ name: "帆布包", skuSpec: null });
  expect(
    parse("京东", "USB集线器", "实付款", "银行卡尾号", "0000", "¥40"),
  ).toMatchObject({ purchasePriceCents: 4000 });
});

it("limits auxiliary model clues to a truncated item's own thumbnail", () => {
  const line = (text: string, x: number, y: number) => ({
    text,
    box: { x, y, width: 0.15, height: 0.025 },
  });
  const lines = [
    line("淘宝", 0.1, 0.1),
    line("星云…", 0.36, 0.3),
    line("120W快充", 0.06, 0.31),
    line("限时优惠", 0.06, 0.34),
    line("实付款 ¥88", 0.36, 0.36),
    line("品牌特卖", 0.1, 0.65),
    line("256GB", 0.1, 0.7),
  ];
  const result = parseOrderScreenshot({
    lines,
    imageWidth: 1000,
    imageHeight: 2000,
  });
  expect(result).toMatchObject({
    name: "星云…",
    skuSpec: null,
    modelHints: ["120W快充"],
    suggestedCategoryId: "digital",
    titleTruncated: true,
  });
});

it("keeps a verified heading and item regardless of the top margin", () => {
  const lines = [
    "京东自营",
    "合成蓝牙耳机",
    "规格：蓝色",
    "实付款 ¥88",
    "下单时间 2026-01-01",
  ].map((text, i) => ({
    text,
    box: {
      x: i ? 0.35 : 0.05,
      y: [0.044, 0.22, 0.27, 0.49, 0.6][i],
      width: 0.44,
      height: 0.03,
    },
  }));
  const read = () =>
    parseOrderScreenshot({ imageWidth: 1000, imageHeight: 1700, lines });
  expect(read()).toMatchObject({
    channel: "京东自营",
    name: "合成蓝牙耳机",
    thumbnailCropBox: { x: 0.0255, y: 0.22 },
  });
  lines.pop();
  expect(read().thumbnailCropBox?.y).toBeCloseTo(0.22);
});

function posterOrder(
  platform: string,
  more = false,
  y = 0.135,
  suffix = "",
  extra = "",
) {
  const line = (text: string, x: number, y: number, width = 0.18) => ({
    text,
    box: { x, y, width, height: 0.024 },
  });
  return parseOrderScreenshot({
    imageWidth: 720,
    imageHeight: 1200,
    lines: [
      line(platform, 0.04, platform.startsWith("[企]") ? 0.02 : 0.06, 0.55),
      line("冷变杯 68元/件" + suffix, 0.04, y, 0.23),
      ...(extra ? [line(extra, 0.04, 0.24)] : []),
      line("合成星空杯", 0.32, 0.15, 0.4),
      line("¥68", 0.81, 0.15),
      line("TOP", 0.06, 0.18),
      line("120W", 0.05, 0.21),
      line("x1", 0.85, 0.22, 0.08),
      ...(more
        ? [
            line("合成杯垫", 0.32, 0.36),
            line("¥10", 0.81, 0.36),
            line("x1", 0.85, 0.39),
          ]
        : []),
      line("商品总价 共1件 ¥68", 0.04, 0.55, 0.84),
      line("运费 ¥7", 0.04, 0.62),
      line(more ? "实付款 ¥85" : "实付款 ¥75", 0.04, 0.7, 0.8),
      line("付款时间 2026-03-19", 0.04, 0.8, 0.8),
    ].reverse(),
  });
}
it.each([
  ["[企] 合成集市 >", null],
  ["京东", "京东"],
  ["拼多多", "拼多多"],
])("ignores left poster text on %s", (platform, channel) => {
  const result = posterOrder(platform);
  expect(result).toMatchObject({
    name: "合成星空杯",
    channel,
    purchaseDate: "2026-03-19",
    purchasePriceCents: 7500,
    reviewReason: null,
  });
  expect(result.thumbnailCropBox).toBeTruthy();
});
it("keeps the first item as a cue but never assigns the total despite a conflicting summary", () => {
  const result = posterOrder("淘宝", true);
  expect(result).toMatchObject({
    name: "合成星空杯",
    channel: "淘宝",
    purchaseDate: "2026-03-19",
    reviewReason: "products",
    purchasePriceCents: null,
    thumbnailCropBox: null,
    orderTotalCents: 8500,
  });
  expect(result.reviewCropBox).toBeTruthy();
});

for (const [platform, channel] of [
  ["[企] 合成集市 >", null],
  ["淘宝", "淘宝"],
  ["京东", "京东"],
  ["拼多多", "拼多多"],
] as const) {
  it.each([
    [0.135, ""],
    [0.12, ""],
    [0.16, " 共3色"],
    [0.125, " 共12款"],
  ] as const)(
    platform + " keeps one item despite poster at %d %s",
    (y, suffix) => {
      expect(posterOrder(platform, false, y, suffix)).toMatchObject({
        name: "合成星空杯",
        channel,
        purchaseDate: "2026-03-19",
        purchasePriceCents: 7500,
        reviewReason: null,
      });
    },
  );
  it(platform + " preserves a second row over a summary", () => {
    expect(posterOrder(platform, true, 0.16, " 共3色")).toMatchObject({
      name: "合成星空杯",
      channel,
      purchaseDate: "2026-03-19",
      purchasePriceCents: null,
      reviewReason: "products",
      orderTotalCents: 8500,
    });
  });
}
it.each(["共2件", "数量 ×2", "合并支付", "合单", "×2", "共两笔订单"])(
  "keeps structural evidence %s inside the left column",
  (extra) => {
    expect(
      posterOrder("淘宝", false, 0.16, " 共3色", extra).purchasePriceCents,
    ).toBeNull();
  },
);
