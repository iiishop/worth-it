import { expect, it } from "vitest";
import {
  parseOrderScreenshot as parse,
  parseHoldingScreenshot as holdings,
} from "../../src/services/orderScreenshotParser";
import { screenshotPrice } from "../../src/services/screenshotPrice";
type Band = string | string[];
function page(...bands: Band[]) {
  return {
    imageWidth: 1080,
    imageHeight: 1920,
    lines: bands.flatMap((b, i) => {
      const row = typeof b === "string" ? [b] : b;
      return row.flatMap((text, j) =>
        text
          ? [
              {
                text,
                box: {
                  x: 0.045 + (j * 0.92) / row.length,
                  y: 0.025 + i * 0.07,
                  height: 0.036,
                  width: 0.76 / row.length,
                },
              },
            ]
          : [],
      );
    }),
  };
}
function read(...rows: Band[]) {
  return parse(page(...rows));
}
const settlement: [string, Band[], number | null][] = [
  ["open", ["预订", "应付 62 元"], null],
  ["condition", ["预订单", "应付 62 元", "付款完成后生效"], null],
  ["closed", ["交易完成", "实付 62 元"], 6200],
  ["credit", ["交易完成", "实付 62 元", "退货款已入账 62 元"], null],
  ["guidance", ["交易完成", "实付 62 元", "48 小时内可申请退款"], 6200],
  ["shortfall", ["还未结清", "支付金额 62 元"], null],
  [
    "gross conflict",
    ["交易完成", "原价 75 元", "优惠 8 元", "运费 1 元", "实付 62 元"],
    null,
  ],
  [
    "subtotal conflict",
    ["交易完成", "商品合计 75 元", "优惠 8 元", "运费 1 元", "实付 62 元"],
    null,
  ],
  ["ambiguous", ["交易完成", "实付 62"], null],
  ["debit", ["交易完成", "实际扣款 62 元"], 6200],
];
it.each(settlement)(
  "projects %s onto a currency-specific form",
  (_, rows, want) => {
    const result = read("订单详情", "竹编筐", ...rows, "创建时间 2026-10-10");
    expect(screenshotPrice(result, "CNY")).toBe(want);
  },
);
it.each([
  "若支付成功",
  "支付成功后发货",
  "付款完成后生效",
  "如果已付款请忽略",
  "支付成功即可领取",
  "交易完成后可申请退款",
  "预计支付成功",
  "支付成功才会发货",
  "支付状态：若支付成功",
])("future condition %s cannot qualify a payable", (s) => {
  expect(read("订单详情", "藤编盒", "应付 23 元", s)).toMatchObject({
    purchasePriceCents: null,
    evidence: { paymentStatus: "unpaid" },
  });
});
it.each([
  "已完成",
  "已送达",
  "已结账",
  "交易状态：交易成功",
  "付款结果 已付款",
  "状态：已完成",
])("completed statement %s", (status) => {
  expect(read("订单详情", "编织袋", status, "应付 34 元")).toMatchObject({
    purchasePriceCents: status === "已送达" ? null : 3400,
    evidence:
      status === "已送达" ? { paymentStatus: "unpaid" } : { paidCents: 3400 },
  });
});
it.each([
  "待付尾款",
  "尚未付清",
  "还未缴清",
  "等待结清",
  "仍需完成支付",
  "待全额支付",
  "尚未结算",
])("incomplete %s overrides a nominal amount", (s) => {
  expect(read("支付凭证", "支付金额 89 元", s)).toMatchObject({
    purchasePriceCents: null,
    evidence: { paymentStatus: "unpaid" },
  });
});
it.each([
  "退货款已入账",
  "退差价已到账",
  "已获退费",
  "返款成功",
  "退款已到账",
  "退回完成",
  "已退还",
  "已返还",
  "退货款已退",
])("recognized reversal %s", (s) => {
  expect(read("订单详情", "交易完成", "实付 62 元", [s, "8 元"])).toMatchObject(
    {
      purchasePriceCents: null,
      evidence: {
        paymentStatus: "partial_refund",
        originalPaidCents: 6200,
        refundCents: 800,
        netCents: 5400,
      },
    },
  );
});
it.each([
  "如何申请退费？",
  "退货款规则",
  "点击查看返款说明",
  "订单完成后可申请退款",
])("help %s", (s) =>
  expect(read("订单详情", "实付 31 元", s).purchasePriceCents).toBe(3100),
);
it("retains every role below the contact block and closes the equation", () => {
  const raw = page(
    "订单详情",
    "收件人",
    "合成甲",
    "收货地址 测试路",
    "店铺 兰溪",
    "商品名 暖灯",
    ["货品合计", "80"],
    ["物流费", "6"],
    ["优惠券", "-4"],
    ["红包", "-3"],
    ["实付", "79"],
    "结算币种 CNY",
  );
  for (const lines of [raw.lines, [...raw.lines].reverse()]) {
    const r = parse({ ...raw, lines });
    expect(r).toMatchObject({
      name: "暖灯",
      storeName: "兰溪",
      purchasePriceCents: 7900,
      priceCurrency: "CNY",
      evidence: {
        originalCents: 8000,
        shippingCents: 600,
        discountCents: 700,
        arithmeticVerified: true,
      },
    });
    expect(JSON.stringify(r)).not.toMatch(/合成甲|测试路/);
  }
});
it("keeps a split reversal and net below a mask", () => {
  expect(
    read(
      "订单详情",
      "电话 13800001111",
      ["原实付", "60"],
      ["退费已到账", "12"],
      ["净额", "48"],
      "币种 人民币",
    ),
  ).toMatchObject({
    purchasePriceCents: null,
    evidence: { originalPaidCents: 6000, refundCents: 1200, netCents: 4800 },
  });
});
it.each(["V85", "水木行", "空山 Studio"])(
  "recovers aligned card after masked contact %s",
  (heading) => {
    const r = read(
      "订单详情",
      "联系人",
      "匿名甲",
      "收货地址 山路",
      heading,
      "棉麻织物",
      "淡紫色 32 码",
      "春季系列",
      "规格 中号",
      "实付 CN¥85",
    );
    expect(r).toMatchObject({
      storeName: heading,
      name: "棉麻织物 淡紫色 32 码 春季系列",
      skuSpec: "中号",
      purchasePriceCents: 8500,
    });
    expect(JSON.stringify(r)).not.toContain("匿名甲");
  },
);
it("top merchant before an item and payment date", () => {
  expect(
    read("千溪", "青灰托盘", "实付 45 元", "支付时间 2025-02-03"),
  ).toMatchObject({ storeName: "千溪", name: "青灰托盘", channel: null });
});
it("a receipt heading may be the only payee", () => {
  expect(
    read("松间亭", "付款成功", "实扣 72 元", "支付时间 2026/04/09"),
  ).toMatchObject({
    name: "松间亭",
    storeName: "松间亭",
    channel: null,
    purchasePriceCents: 7200,
  });
});
it("retains a payee in the details section after a timestamp", () =>
  expect(
    read("电子小票", "出票时间 2026-04-01", "南风荟", "已结账", "实收 58 元"),
  ).toMatchObject({
    itemKind: "instant",
    name: "南风荟",
    storeName: "南风荟",
    purchasePriceCents: 5800,
  }));
it.each(["已完成", "交易成功", "已签收", "已付款"])("heading after %s", (s) =>
  expect(read("订单详情", s, "星图", "银砂纸", "实付 48 元")).toMatchObject({
    name: "银砂纸",
    storeName: "星图",
  }),
);
it.each(["商铺", "商店", "店名"])("order label %s", (s) =>
  expect(read("订单详情", [s, "云峰"], "短柄伞", "实付 19 元")).toMatchObject({
    name: "短柄伞",
    storeName: "云峰",
  }),
);
it.each(["门店", "交易对方", "餐厅", "消费商户", "交易商户", "收款门店"])(
  "bill label %s",
  (label) =>
    expect(read([label, "逸湖"], "已完成", "实付 27 元")).toMatchObject({
      name: "逸湖",
      storeName: "逸湖",
      purchasePriceCents: 2700,
      itemKind: "instant",
    }),
);
it("one settled merchant on an order without an item", () =>
  expect(
    read("订单详情", "消费商户 杏林", "已完成", "实付 38 元"),
  ).toMatchObject({ name: "杏林", storeName: "杏林" }));
it("consumption bill with counted dishes", () => {
  expect(
    read(
      "消费明细",
      "餐厅 锦城",
      "清汤面 ×1",
      "冻豆腐 ×1",
      "餐品合计 37 元",
      "派送费 3 元",
      "打包费 2 元",
      "店铺优惠 3 元",
      "会员折扣 4 元",
      "已送达",
      "合计 35 元",
    ),
  ).toMatchObject({
    name: "锦城",
    purchasePriceCents: null,
    evidence: {
      paymentStatus: "unknown",
      shippingCents: 500,
      discountCents: 700,
      originalCents: 3700,
    },
  });
});
it("a payment slip may have a labelled counterparty and no signed debit", () =>
  expect(
    read("付款回单", "交易对方 银杉", "已结账", "消费金额 52 元"),
  ).toMatchObject({
    name: "银杉",
    purchasePriceCents: 5200,
    evidence: { paidCents: 5200 },
  }));
it.each([
  "商品合计",
  "餐品合计",
  "菜品小计",
  "折前总价",
  "明细金额",
  "订单原价",
  "消费合计",
])("preserves subtotal %s", (key) =>
  expect(
    read(
      "订单详情",
      "交易完成",
      [key, "54 元"],
      "送货费 3 元",
      "优惠券 8 元",
      "实付 49 元",
    ),
  ).toMatchObject({
    purchasePriceCents: 4900,
    evidence: {
      originalCents: 5400,
      shippingCents: 300,
      discountCents: 800,
      arithmeticVerified: true,
    },
  }),
);
it.each([
  "账单日期",
  "订单时间",
  "结账日期",
  "开单时间",
  "记账日期",
  "出票时间",
  "收款时间",
  "时间",
  "日期",
])("reads timestamp %s", (key) => {
  for (const separator of ["T", " (周三) "]) {
    expect(
      read(
        "电子小票",
        "交易对方 松溪",
        "实付 21 元",
        key + ": 2026-04-08" + separator + "13:07:19",
      ),
    ).toMatchObject({ purchaseDate: "2026-04-08", occurredTime: "13:07" });
  }
});
it.each(["结算", "标价", "报价", "计费"])(
  "currency declared via %s",
  (label) => {
    const r = read("商品详情", label + "：CNY / 人民币", [
      "现价",
      "¥",
      "199",
      ".08",
    ]);
    expect(r).toMatchObject({
      purchasePriceCents: 19908,
      priceCurrency: "CNY",
    });
    expect(r.evidence?.sourceBoxes.length).toBeGreaterThanOrEqual(4);
  },
);
it.each(["包邮", "限时", "已优惠", "蜂鸟", "Flash Sale"])(
  "separates note %s",
  (s) =>
    expect(read("商品详情", "现价 US$45 (" + s + ")")).toMatchObject({
      purchasePriceCents: 4500,
      priceCurrency: "USD",
    }),
);
it.each(["AUD", "韩元", "CHF", "CAD", "卢布"])(
  "unknown unit %s is not a note",
  (s) =>
    expect(
      read("商品详情", "现价 US$45 (" + s + ")").priceCurrency,
    ).toBeUndefined(),
);
it("preserves adjacent fractions at a different size", () => {
  const raw = page("商品详情", "人民币计价", ["现价", "¥199", ".05"]);
  raw.lines[3].box.height *= 1.7;
  expect(parse(raw)).toMatchObject({
    purchasePriceCents: 19905,
    priceCurrency: "CNY",
  });
});
const layouts: Band[][] = [
  [
    ["纸船", "木桨"],
    ["21 元", "34 元"],
  ],
  [
    ["纸船", "木桨"],
    ["现价 21 元", "现价 34 元"],
  ],
  ["纸船", "21 元", "木桨", "34 元"],
  ["纸船", "到手价 21 元", "木桨", "到手价 34 元"],
  [
    ["纸船", "21 元"],
    ["木桨", "34 元"],
  ],
  ["纸船", "单品实付 21 元", "木桨", "单品实付 34 元"],
];
it.each(layouts.map((bands, i) => ({ bands, i })))(
  "allocates a basket layout $i",
  ({ bands }) => {
    const doc = page("订单详情", "已付款", ...bands, "合计已付 55 元");
    for (const scale of [1, 0.58]) {
      const lines = doc.lines
        .map(({ text, box: b }) => ({
          text,
          box: {
            x: b.x * scale + 0.01,
            y: b.y * scale,
            width: b.width * scale,
            height: b.height * scale,
          },
        }))
        .reverse();
      const r = parse({ ...doc, lines });
      expect(r).toMatchObject({
        purchasePriceCents: null,
        orderTotalCents: 5500,
        candidates: [
          { name: "纸船", purchasePriceCents: 2100, priceCurrency: "CNY" },
          { name: "木桨", purchasePriceCents: 3400, priceCurrency: "CNY" },
        ],
      });
      expect(r.candidates?.every((c) => c.sourceBoxes.length >= 2)).toBe(true);
    }
  },
);
it("does not allocate a mixed unit basket", () =>
  expect(
    read(
      "订单详情",
      ["花架", "台灯"],
      ["USD 21", "HKD 34"],
      "总计 HKD 55",
    ).candidates?.map((c) => c.purchasePriceCents),
  ).toEqual([null, null]));
const cols = ["证券名称", "证券代码", "持仓数量", "成本价", "持仓市值"];
const values = ["寒山", "600726", "120", "3.82", "480"];
const expected = {
  name: values[0],
  symbol: values[1],
  shares: values[2],
  avgCost: values[3],
  marketValue: values[4],
};
function first(...bands: Band[]) {
  return holdings(page("当前持仓", ...bands))[0];
}
it.each(["云海银行", "小溪1号", "北苑2号", "望云广场", "晴空大厦", "兰花园"])(
  "preserves the issuer %s",
  (name) => {
    expect(first(cols, [name, ...values.slice(1)])).toMatchObject({
      ...expected,
      name,
    });
  },
);
it.each([
  "持有人 林某",
  "户名:某某",
  "13800001111",
  "姓名 李某",
  "账户 789123",
  "a@example.org",
  "证件号 986000123456789012",
])("does not copy %s from an identity column", (s) => {
  expect(
    JSON.stringify(holdings(page(cols, [s, ...values.slice(1)]))),
  ).not.toContain(s);
});
it.each([
  "买入价",
  "买入均价",
  "持仓均价",
  "建仓成本",
  "参考成本",
  "摊薄成本",
  "开仓均价",
])("cost header %s", (label) => {
  const h = cols.slice();
  h[3] = label;
  expect(first(h, values)).toMatchObject(expected);
});
it("unequal stacked levels preserve the upper name and shares", () => {
  const doc = page(
    ["名称", "数量", "市值"],
    ["代码", "成本价", ""],
    ["枫叶", "52", "208"],
    ["600734", "3.70", ""],
  );
  expect(holdings(doc)[0]).toMatchObject({
    symbol: "600734",
    name: "枫叶",
    shares: "52",
    avgCost: "3.70",
    marketValue: "208",
  });
});
it("transpose continues after bracketed metrics", () =>
  expect(
    first(
      ["代码", "00071.HK"],
      ["名称", "山麓"],
      ["持股数", "18"],
      ["仓位占比(%)", "9%"],
      ["参考成本", "23"],
      ["市值", "432"],
    ),
  ).toMatchObject({
    symbol: "00071",
    avgCost: "23",
    marketValue: "432",
    shares: "18",
  }));
it.each([
  "参考市值 480",
  "均价 3.82",
  "可用 100",
  "平均成本 3.82",
  "持仓市值 480",
  "币种 CNY",
])("starts a card with %s", (field) => {
  const body = [field, "持仓数量 120"];
  if (!field.includes("市值")) body.push("市值 480");
  if (!/均价|成本/.test(field)) body.push("成本价 3.82");
  expect(first("寒山 SH600726", ...body)).toMatchObject(expected);
});
it("mini grid with header units", () =>
  expect(
    first(
      "寒山 SH600726",
      ["持仓数量(股)", "单位成本(元)", "参考市值(元)"],
      ["120", "3.82", "480"],
    ),
  ).toMatchObject(expected));
it.each([
  ["SH600726", "600726"],
  ["00071.HK", "00071"],
])("code-only identity %s", (raw, symbol) =>
  expect(first(raw, "持仓 120 股", "成本价 3.82")).toMatchObject({
    symbol,
    shares: "120",
    avgCost: "3.82",
  }),
);
it.each(["证劵名称", "股票名祢", "基全名称"])(
  "recovers corrupted heading %s without editing names",
  (s) => expect(first([s, ...cols.slice(1)], values)).toMatchObject(expected),
);
it.each(["证劵代码", "股票代吗", "基金代砢"])(
  "recovers corrupted code heading %s",
  (s) =>
    expect(first(["名称", s, ...cols.slice(2)], values)).toMatchObject(
      expected,
    ),
);
it.each(["持仑成本", "参考成夲", "买入均伶"])(
  "recovers a corrupted cost heading %s",
  (s) =>
    expect(first([...cols.slice(0, 3), s, "市值"], values)).toMatchObject(
      expected,
    ),
);
it("retains an amount under a noisy value heading", () =>
  expect(first([...cols.slice(0, 4), "持仓巿值"], values)).toMatchObject(
    expected,
  ));
it.each([0, 1, 2, 3])("binds a local PP-style merged box at column %i", (j) => {
  const doc = page(cols, values);
  const left = doc.lines[j + 5],
    right = doc.lines[j + 6];
  left.text += " " + right.text;
  left.box.width = right.box.x + right.box.width - left.box.x;
  doc.lines.splice(j + 6, 1);
  expect(holdings(doc)[0]).toMatchObject(expected);
});
it("partially glued name-code pair with a split decimal", () => {
  const doc = page(cols, values);
  const name = doc.lines[5],
    code = doc.lines[6],
    cost = doc.lines[8];
  name.box.width = code.box.x + code.box.width - name.box.x;
  name.text += code.text;
  doc.lines.splice(6, 1);
  cost.text = "3";
  cost.box.width = 0.045;
  doc.lines.push({ text: ".82", box: { ...cost.box, x: cost.box.x + 0.05 } });
  expect(holdings(doc)[0]).toMatchObject(expected);
});
it("never joins a private identifier across title lines", () => {
  const v = read("订单详情", "商品名称 纸艺账户外", "新款", "实付 45 元");
  expect(v.name).not.toContain("账户");
  const r = read("订单详情", "商品名称 银色账", "户外系列", "实付 21 元");
  expect(r.name).toBe("银色账");
});
it.each([
  "若已付款 50 元请忽略",
  "已支付后才会生效",
  "如果交易完成可退货",
  "付款成功 后生效",
])("nonterminal body %s", (t) =>
  expect(
    read("订单详情", "台历", "应付 50 元", t).purchasePriceCents,
  ).toBeNull(),
);
it("a credited return on a receipt retains all three monetary observations", () => {
  expect(
    read(
      "交易详情",
      "收款方 青葵",
      "交易完成",
      "实付 31 元",
      "退货款已入账 31 元",
    ),
  ).toMatchObject({
    purchasePriceCents: null,
    evidence: {
      originalPaidCents: 3100,
      refundCents: 3100,
      netCents: 0,
      paymentStatus: "refunded",
    },
  });
});
it("recovers two product columns below an address", () => {
  const result = read(
    "订单详情",
    "收货地址 江北路",
    "已签收",
    ["青玉碗", "白瓷盏"],
    ["US$32", "US$71"],
    "合计 US$103",
  );
  expect(result).toMatchObject({
    purchasePriceCents: null,
    orderTotalCents: 10300,
    candidates: [
      { name: "青玉碗", purchasePriceCents: null },
      { name: "白瓷盏", purchasePriceCents: null },
    ],
  });
});
it("releases split merchant under a private section", () =>
  expect(
    read("订单详情", "收件人 林某", ["商铺", "竹间"], "水彩画", "实付 18 元"),
  ).toMatchObject({ storeName: "竹间", name: "水彩画" }));
it("a multirow name does not become a masthead just because of an explicit option", () => {
  expect(
    read(
      "云朵系列",
      "保温袋 32 码",
      "规格 薄款",
      "实付 49 元",
      "支付时间 2026-07-11",
    ),
  ).toMatchObject({
    channel: null,
    name: "云朵系列 保温袋 32 码",
    skuSpec: "薄款",
  });
});
it("does not mix parallel item prices and order-wide promotion amounts", () => {
  const r = read(
    "订单详情",
    "小票纸",
    "现价 18 元",
    "管状笔",
    "现价 9 元",
    "订单合计 27 元",
  );
  expect(r).toMatchObject({
    purchasePriceCents: null,
    orderTotalCents: 2700,
    candidates: [
      { name: "小票纸", purchasePriceCents: 1800 },
      { name: "管状笔", purchasePriceCents: 900 },
    ],
  });
});
it("never treats bare product amounts as totals", () => {
  const v = read("订单详情", ["香炉", "托盘"], ["€14", "€19"]);
  expect(v.purchasePriceCents).toBeNull();
  expect(v.orderTotalCents).toBeUndefined();
  expect(v.candidates?.map((t) => t.name)).toEqual(["香炉", "托盘"]);
});
it("splits column-local values with no spaces between a number and a currency", () => {
  const d = page(cols, values);
  d.lines[7].text = "120股CNY3.82";
  d.lines[7].box.width = 0.34;
  d.lines.splice(8, 1);
  expect(holdings(d)[0]).toMatchObject(expected);
});
it("a fragment of the security code can be rejoined without losing zeros", () => {
  const d = page(cols, values);
  const code = d.lines[6];
  code.box.width = 0.05;
  code.text = "00";
  d.lines.push({ text: "0726", box: { ...code.box, x: code.box.x + 0.055 } });
  expect(holdings(d)[0]).toMatchObject({ ...expected, symbol: "000726" });
});
it("a header edit that also occurs in the issuer column leaves the data cell intact", () => {
  expect(first(cols, ["证券名录", ...values.slice(1)])).toMatchObject({
    ...expected,
    name: "证券名录",
  });
});
it("keeps a mixed issuer in one unsegmented OCR row", () => {
  expect(
    first("证券名称 代码 数量 买入价 市值", "Blue 山川 600726 120 3.82 480"),
  ).toMatchObject({ ...expected, name: "Blue 山川" });
});
it("a split phone is private even when it is spread across table columns", () => {
  const raw = page(cols, ["138", "600726", "23", "34", "44"]);
  expect(holdings(raw)).toEqual([]);
});
it("preserves the merchant before a counted dish without an app heading", () => {
  expect(
    read("云溪铺", "山里茶", "×1", "餐品合计 12 元", "已送达", "合计 12 元"),
  ).toMatchObject({
    storeName: "云溪铺",
    name: "云溪铺",
    channel: null,
    purchasePriceCents: null,
  });
});
it("keeps a full-width title's separate merchant with an option row", () => {
  expect(read("订货处", "笔记本", "规格 便携", "实付 25 元")).toMatchObject({
    name: "笔记本",
    storeName: "订货处",
    channel: null,
  });
});
it("a total label cannot become a receipt's payee", () => {
  expect(
    read(
      "电子小票",
      "已结账",
      "餐品合计 60 元",
      "包装费 7 元",
      "优惠券 3 元",
      "实收 64 元",
    ),
  ).toMatchObject({ name: null, storeName: null, purchasePriceCents: 6400 });
});
it("binds a separate credited predicate and keeps value provenance", () => {
  const r = read("订单详情", "已完成", "实付 56 元", "退费", "已到账 14 元");
  expect(r).toMatchObject({
    purchasePriceCents: null,
    evidence: {
      paymentStatus: "partial_refund",
      refundCents: 1400,
      netCents: 4200,
    },
  });
  expect(r.evidence?.sourceBoxes.length).toBeGreaterThanOrEqual(3);
});
it("a separate credited predicate vetoes even when the value is missing", () => {
  expect(read("订单详情", "实付 56 元", "退货款", "已入账")).toMatchObject({
    purchasePriceCents: null,
    evidence: { paymentStatus: "refunded" },
  });
});
it.each([
  "若退货款已入账请忽略",
  "24小时内可申请退款 12 元",
  "如何申请退费 10 元？",
])("instructional amounts are not reversal evidence %s", (guide) => {
  const r = read("订单详情", "已完成", "实付 56 元", guide);
  expect(r.purchasePriceCents).toBe(5600);
  expect(r.evidence?.refundCents).toBeUndefined();
});
it("adjacent headings and currency markers survive a masked block and a promotion", () => {
  const r = read(
    "订单详情",
    "收货地址 合成路",
    "商铺 虚构",
    "商品名 帆布袋",
    ["商家优惠", "10"],
    ["配送费", "3"],
    ["原价", "63"],
    ["实付", "56"],
    "币种 CNY",
  );
  expect(r).toMatchObject({
    name: "帆布袋",
    storeName: "虚构",
    purchasePriceCents: 5600,
    evidence: { arithmeticVerified: true },
  });
});
it.each(["人民币结算", "CNY 标价", "人民币 报价", "CNY计费"])(
  "postfixed page unit %s",
  (label) => {
    expect(read("商品详情", label, "现价 ¥45").priceCurrency).toBe("CNY");
  },
);
it.each(["支付后退货款已入账 9 元", "退差价 已到账 9 元", "返款：已完成 9 元"])(
  "preserves a credit event across spacing %s",
  (s) => {
    expect(read("订单详情", "实付 39 元", s)).toMatchObject({
      purchasePriceCents: null,
      evidence: { refundCents: 900, originalPaidCents: 3900, netCents: 3000 },
    });
  },
);
it.each([
  ["若", "支付成功"],
  ["付款完成", "后发货"],
  ["若", "已付 68 元"],
])("logical conditional %s / %s survives OCR boundaries", (a, b) => {
  expect(read("订单详情", "应付 68 元", a, b).purchasePriceCents).toBeNull();
});
it("does not transfer a code or phone fragment into the instrument name", () => {
  expect(holdings(page(cols, ["178.0000.1234", ...values.slice(1)]))).toEqual(
    [],
  );
});
it.each(["已付款后可获得 12 元", "已付后抵扣 12 元", "支付成功后可节约 12 元"])(
  "future amounts do not prove a debit %s",
  (s) => {
    expect(read("订单详情", "应付 12 元", s).purchasePriceCents).toBeNull();
  },
);
it("a postfixed currency is still observable below a masked address", () => {
  expect(
    read(
      "订单详情",
      "收货地址 合成路",
      "日本日元结算",
      "商品名 浅蓝杯",
      "实付 ¥322",
    ),
  ).toMatchObject({ purchasePriceCents: 32200, priceCurrency: "JPY" });
});
it("a masked section does not discard the conditional operator", () => {
  expect(
    read("订单详情", "收件人 李某", "应付 16 元", "若", "已付款 16 元")
      .purchasePriceCents,
  ).toBeNull();
});
