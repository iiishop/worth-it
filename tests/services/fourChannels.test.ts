import { it, expect } from "vitest";
import { parseOrderScreenshot } from "../../src/services/orderScreenshotParser";
import { detectProductImageBounds } from "../../src/services/thumbnailCropper";

function read(rows: string[], shift = 0) {
  return parseOrderScreenshot({
    imageWidth: 500,
    imageHeight: 1000,
    lines: rows
      .map((text, i) => ({
        text,
        box: {
          x: 0.36,
          y: (80 + shift + i * 45) / 1000,
          width: 0.48,
          height: 0.022,
        },
      }))
      .reverse(),
  });
}
const cases = [
  {
    source: "jd",
    channel: "京东",
    before: ["换新补贴最高¥900", "京东自营", "京东超市"],
    title: "透辉石测角仪…",
    spec: "砂银",
    after: [
      "到手 ¥42",
      "原价 ¥45.90",
      "实付款 共减¥4.30 合计¥41.60",
      "微信支付",
    ],
    price: 4160,
  },
  {
    source: "taobao",
    channel: "淘宝",
    before: [
      "已发货",
      "预计送达 2026-06-12",
      "支付宝交易号 SYNTH",
      "合成旗舰店",
    ],
    title: "螺钿护指",
    spec: "玄色 L",
    after: [
      "极速退款",
      "商品总价 ¥260",
      "支付优惠 -¥0.4",
      "实付款 共减¥0.40 ¥259.60",
    ],
    price: 25960,
  },
  {
    source: "pdd",
    channel: "拼多多",
    before: ["交易成功", "已签收", "多多支付", "银行卡 SYNTH"],
    title: "浮游生物网",
    spec: "12件装",
    after: ["×1", "实付 ¥18.9(免运费)", "银行卡 ¥18.90", "拼单时间 2026-06-02"],
    price: 1890,
  },
  {
    source: "xianyu",
    channel: "闲鱼",
    before: ["交易成功", "联系卖家", "卖家昵称 SYNTH"],
    title: "铜版蚀刻针",
    spec: null,
    after: [
      "手工打磨",
      "¥680",
      "成交价(已到达卖家账户) ¥679.80",
      "支付宝交易号 SYNTH",
    ],
    price: 67980,
  },
];
for (const c of cases)
  for (const shift of [0, 105])
    it(c.source + " shift " + shift, () => {
      const r = read(
        [
          ...c.before,
          c.title,
          ...(c.spec ? ["规格:" + c.spec] : []),
          ...c.after,
          "发货时间 2026-06-04",
          "创建时间 2026-06-01",
          ...(c.source === "pdd" ? [] : ["支付时间 2026-06-03"]),
          "成交时间 2026-06-06",
          "来拼小圈",
          "实付 ¥999",
        ],
        shift,
      );
      expect(r).toMatchObject({
        name: c.source === "xianyu" ? c.title + " 手工打磨" : c.title,
        skuSpec: c.spec,
        channel: c.channel,
        purchasePriceCents: c.price,
        priceCurrency: "CNY",
        purchaseDate: c.source === "pdd" ? "2026-06-01" : "2026-06-03",
      });
      expect(r.parserSource).toBe(c.source);
      expect(JSON.stringify(r)).not.toContain("SYNTH");
      const a = r.thumbnailAnchor!;
      const scale = shift ? 2 : 1;
      const top = 80 + shift + c.before.length * 45 - 6;
      const { pixels, draw } = frame(scale, shift ? 25 : 249);
      draw(15, top - 48, 32);
      draw(36 + shift / 5, top, 80);
      draw(10, top + 220, 150);
      expect(
        detectProductImageBounds(500 * scale, 1000 * scale, pixels, a, []),
      ).toEqual({
        x: (36 + shift / 5) / 500,
        y: top / 1000,
        width: 0.16,
        height: 0.08,
      });
    });
function frame(s: number, tone: number) {
  const pixels = new Uint8ClampedArray(500 * 1000 * s * s * 4).fill(tone);
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
  function draw(x: number, y: number, n: number, flat = false) {
    for (let j = y * s; j < (y + n) * s; j++)
      for (let i = x * s; i < (x + n) * s; i++)
        pixels.set(
          [120, flat ? 30 : (i + j) % 200, 60, 255],
          (j * 500 * s + i) * 4,
        );
  }
  return { pixels, draw };
}
it("binds each candidate to its own tile, rejects private and flat tiles", () => {
  const r = read([
    "京东",
    "琉璃描笔",
    "规格:长锋",
    "×1",
    "硫化砚台",
    "规格:小号",
    "×1",
    "实付款¥27",
  ]);
  expect(r.candidates?.map((c) => [c.name, c.purchasePriceCents])).toEqual([
    ["琉璃描笔", null],
    ["硫化砚台", null],
  ]);
  const { pixels, draw } = frame(1, 245);
  draw(40, 120, 82);
  draw(15, 255, 95);
  const [a, b] = r.candidates!;
  const detect = (
    item: typeof a,
    priv: import("../../src/services/orderScreenshotTypes").NormalizedBox[] = [],
  ) => detectProductImageBounds(500, 1000, pixels, item.thumbnailAnchor!, priv);
  expect(detect(a)?.y).toBe(0.12);
  expect(detect(b)?.y).toBe(0.255);
  expect(
    detect(b, [{ x: 0.05, y: 0.26, width: 0.02, height: 0.02 }]),
  ).toBeNull();
  draw(15, 255, 95, true);
  expect(detect(b)).toBeNull();
});

it.each([
  ["京东自营", "到手 ¥70", "实付款", "共减 ¥7", "合计 ¥69"],
  ["淘宝", "商品总价 ¥76", "实付款", "共减 ¥7", "¥69"],
  ["闲鱼", "¥76", "成交价", "(已到达卖家账户)", "¥69"],
])("associates a fragmented settlement on %s", (label, ...rows) => {
  expect(read([label, "斑铜錾刀", ...rows])).toMatchObject({
    purchasePriceCents: 6900,
    priceCurrency: "CNY",
  });
});
it("does not let masked delivery rows or the wallet own the product", () => {
  const r = read([
    "收货地址:虚构市演示街",
    "联系卖家",
    "卖家昵称",
    "SYNTH",
    "螺纹规",
    "合金探头",
    "¥72",
    "成交价 ¥65",
    "支付宝交易号 SYNTH",
  ]);
  expect(r).toMatchObject({
    channel: "闲鱼",
    name: "螺纹规 合金探头",
    purchasePriceCents: 6500,
  });
  expect(JSON.stringify(r)).not.toContain("SYNTH");
});
it("detects a marketplace from order fields even if the wallet is visible first", () => {
  expect(
    read([
      "微信支付",
      "京东超市",
      "氟石棱镜",
      "实付款 ¥30",
      "下单时间 2026-03-01",
    ]),
  ).toMatchObject({
    channel: "京东",
    name: "氟石棱镜",
    purchasePriceCents: 3000,
  });
});
it("uses a narrow title beside a price column, preserving both lines and SKU", () => {
  const lines = [
    ["淘宝", 0.05, 0.12],
    ["蛭石", 0.31, 0.24],
    ["¥38", 0.79, 0.24],
    ["育苗基质", 0.31, 0.27],
    ["颜色:赤褐 尺码:L", 0.31, 0.31],
    ["×1", 0.79, 0.31],
    ["实付 ¥37", 0.55, 0.41],
  ] as const;
  const r = parseOrderScreenshot({
    imageWidth: 500,
    imageHeight: 1000,
    lines: lines.map(([text, x, y]) => ({
      text,
      box: { x, y, width: 0.14, height: 0.023 },
    })),
  });
  expect(r).toMatchObject({
    name: "蛭石 育苗基质",
    skuSpec: "颜色:赤褐 尺码:L",
    thumbnailAnchor: { side: "left" },
  });
});

it("keeps separate images at the right edge, ignoring smaller logos, text and recommendations", () => {
  const { pixels, draw } = frame(1, 23);
  const anchor = {
    textBox: { x: 0.08, y: 0.32, width: 0.5, height: 0.025 },
    side: "right" as const,
    upperBoundY: 0.26,
    lowerBoundY: 0.52,
    excludeBoxes: [],
  };
  const detect = () => detectProductImageBounds(500, 1000, pixels, anchor);
  draw(350, 270, 36);
  draw(325, 550, 160);
  for (let x = 300; x < 440; x += 19) draw(x, 323, 14);
  expect(detect()).toBeNull();
  draw(315, 310, 116);
  expect(detect()).toEqual({ x: 0.63, y: 0.31, width: 0.232, height: 0.116 });
  expect(
    detectProductImageBounds(500, 1000, pixels, {
      ...anchor,
      excludeBoxes: [{ x: 0.83, y: 0.4, width: 0.18, height: 0.02 }],
    }),
  ).toBeNull();
});
it("keeps a hidden seller value out of candidate and merchant fields", () => {
  const r = read(["卖家昵称", "青色合成店", "测角罗盘", "成交价 ¥68"]);
  expect(JSON.stringify(r)).not.toContain("青色合成店");
  expect(r.name).toBe("测角罗盘");
});
it("ignores the logistics clock and invalid dates when falling back", () => {
  expect(
    read([
      "拼多多",
      "铜版纸",
      "实付 ¥21",
      "签收时间 2026-02-03",
      "付款时间 2026-02-30",
      "下单时间",
      "2026-01-02",
      "拼单时间 2026-02-01",
    ]).purchaseDate,
  ).toBe("2026-01-02");
});
it("does not split the final digits of an isolated saving into a payment", () => {
  expect(
    read(["淘宝", "折光片", "实付款 共减¥12.34"]).purchasePriceCents,
  ).toBeNull();
});
it("recognizes a cropped Taobao detail by its order fields without a wallet name", () => {
  expect(
    read([
      "已发货",
      "合成旗舰店",
      "铌丝标样",
      "规格:20g",
      "商品总价 ¥31",
      "支付优惠 -¥1",
      "实付款 ¥30",
      "创建时间 2026-04-02",
      "付款时间 2026-04-03",
    ]),
  ).toMatchObject({
    channel: "淘宝",
    name: "铌丝标样",
    purchasePriceCents: 3000,
    purchaseDate: "2026-04-03",
  });
});
it("does not take a circular avatar aligned with a title as its image", () => {
  const { pixels, draw } = frame(1, 240);
  for (let y = 200; y < 300; y++)
    for (let x = 20; x < 120; x++)
      if ((x - 70) ** 2 + (y - 250) ** 2 < 2500) draw(x, y, 1);
  const a = read(["闲鱼", "测微仪", "成交价 ¥6"], 115).thumbnailAnchor!;
  expect(detectProductImageBounds(500, 1000, pixels, a, [])).toBeNull();
  expect(
    detectProductImageBounds(
      500,
      1000,
      pixels,
      { ...a, upperBoundY: 0.16, lowerBoundY: 0.4 },
      [],
    ),
  ).toBeNull();
});

it.each([
  ["实付款 共减¥4.30 合计¥41.60"],
  ["实付款", "共减¥4.30", "合计", "¥41.60"],
  ["实付款", "共减¥4.30", "合计¥41.60"],
  ["实付款", "共减¥4.30", "合计", "¥", "41.60"],
])(
  "binds a fragmented settlement to its final amount %j",
  (...settlement: string[]) => {
    expect(
      read([
        "京东秒送",
        "京东超市",
        "便携滤壶",
        "到手 ¥42",
        "原价 ¥45.90",
        ...settlement,
        "微信支付",
      ]),
    ).toMatchObject({
      purchasePriceCents: 4160,
      priceCurrency: "CNY",
      reviewReason: null,
    });
  },
);

it("does not promote an unrelated amount across an interrupted total", () => {
  const r = read([
    "京东",
    "锥形量杯",
    "到手 ¥42",
    "实付款",
    "共减¥4.30",
    "合计",
    "付款时间",
    "¥41.60",
  ]);
  expect(r.priceCurrency).toBeUndefined();
});

it("keeps a verified product and its variant below a masked delivery section", () => {
  const lines: [string, number, number][] = [
    ["交易成功", 20, 70],
    ["无需取件", 20, 110],
    ["合成专营店", 20, 150],
    ["耐热隔垫", 150, 204],
    ["￥28.90", 396, 206],
    ["规格：六片装", 152, 240],
    ["×1", 420, 244],
    ["申请退款", 20, 334],
    ["实付 ￥28.9（免运费）", 20, 380],
    ["多多支付", 20, 430],
    ["银行卡 ￥28.90", 20, 480],
    ["下单时间 2026-06-13", 20, 520],
    ["猜你喜欢", 20, 600],
    ["推荐物品", 150, 640],
  ];
  const r = parseOrderScreenshot({
    imageWidth: 500,
    imageHeight: 1000,
    lines: lines.map(([text, x, y]) => ({
      text,
      box: { x: x / 500, y: y / 1000, width: 0.16, height: 0.022 },
    })),
  });
  expect(r).toMatchObject({
    name: "耐热隔垫",
    skuSpec: "六片装",
    channel: "拼多多",
    purchasePriceCents: 2890,
  });
  const { pixels, draw } = frame(1, 255);
  draw(24, 194, 112);
  draw(24, 630, 112);
  expect(
    detectProductImageBounds(500, 1000, pixels, r.thumbnailAnchor!),
  ).toEqual({ x: 0.048, y: 0.194, width: 0.224, height: 0.112 });
  expect(JSON.stringify(r)).not.toContain("取件");
});

it("detects a solid product tile with an enclosed background-coloured motif", () => {
  const { pixels, draw } = frame(1, 255);
  draw(45, 117, 100, true);
  for (let y = 145; y < 190; y++)
    for (let x = 70; x < 120; x++)
      pixels.set([255, 255, 255, 255], (y * 500 + x) * 4);
  const anchor = read([
    "京东",
    "耐热滤壶",
    "规格:靛蓝",
    "×1",
    "实付 ¥38",
  ]).thumbnailAnchor!;
  expect(detectProductImageBounds(500, 1000, pixels, anchor)).toEqual({
    x: 0.09,
    y: 0.117,
    width: 0.2,
    height: 0.1,
  });
});

it("keeps a monetary banner above a verified merchandise row out of item counts", () => {
  const rows: [string, number, number][] = [
    ["促销上限800元", 0.04, 0.08],
    ["京东秒送", 0.04, 0.12],
    ["京东超市", 0.04, 0.16],
    ["磨砂滤壶", 0.3, 0.21],
    ["￥45.90", 0.8, 0.211],
    ["颜色:深蓝色", 0.3, 0.25],
    ["×1", 0.85, 0.25],
    ["到手价￥42", 0.04, 0.35],
    ["实付款 共减￥4.30 合计￥41.60", 0.04, 0.4],
    ["支付方式 微信支付", 0.04, 0.45],
  ];
  const r = parseOrderScreenshot({
    imageWidth: 500,
    imageHeight: 1000,
    lines: rows.map(([text, x, y]) => ({
      text,
      box: { x, y, width: 0.15, height: 0.023 },
    })),
  });
  expect(r).toMatchObject({
    name: "磨砂滤壶",
    purchasePriceCents: 4160,
    priceCurrency: "CNY",
    reviewReason: null,
  });
});
