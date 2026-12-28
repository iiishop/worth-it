import { expect, it } from "vitest";
import {
  parseOrderScreenshot,
  parseHoldingScreenshot,
} from "../../src/services/orderScreenshotParser";

type Row = string | string[];
function page(...rows: Row[]) {
  return {
    imageWidth: 900,
    imageHeight: 1600,
    lines: rows
      .flatMap((r, i) => {
        const cells = typeof r === "string" ? [r] : r;
        return cells.flatMap((text, j) =>
          text
            ? [
                {
                  text,
                  box: {
                    x: 0.03 + (j * 0.79) / Math.max(1, cells.length - 1),
                    y: 0.02 + 0.08 * i,
                    width: Math.min(0.17, 0.72 / cells.length),
                    height: 0.036,
                  },
                },
              ]
            : [],
        );
      })
      .reverse(),
  };
}
const read = (...rows: Row[]) => parseOrderScreenshot(page(...rows));
const positions = (...rows: Row[]) => parseHoldingScreenshot(page(...rows));
it.each([
  ["CN¥", "CNY"],
  ["JP¥", "JPY"],
  ["US$", "USD"],
  ["HK$", "HKD"],
  ["£", "GBP"],
  ["€", "EUR"],
])(
  "binds the complete %s value column across gaps",
  (prefix, priceCurrency) => {
    const r = read(
      "订单详情",
      ["店铺名称", "99溪"],
      ["商品名称", "雾帆"],
      ["商品总额", prefix + "92"],
      ["优惠", "-" + prefix + "9"],
      ["运费", prefix + "2"],
      ["实际付款", prefix + "85"],
      ["支付时间", "2026/5/3 7:04"],
    );
    expect(r).toMatchObject({
      storeName: "99溪",
      name: "雾帆",
      purchasePriceCents: 8500,
      priceCurrency,
      purchaseDate: "2026-05-03",
      occurredTime: "07:04",
      evidence: {
        originalCents: 9200,
        discountCents: 900,
        shippingCents: 200,
        paidCents: 8500,
        paymentStatus: "paid",
        arithmeticVerified: true,
      },
    });
  },
);
it.each(["织雨店", "织雨铺", "织雨42", "A-C House"])(
  "finds the item below an unlabelled business heading %s",
  (storeName) => {
    expect(
      read(
        "订单详情",
        storeName,
        "晴山素纹",
        "实付 42元",
        "下单时间 2026-04-10",
      ),
    ).toMatchObject({ name: "晴山素纹", storeName, purchasePriceCents: 4200 });
  },
);
it.each(["云", "文5号茶坊", "47 & Co", "阿七"])(
  "accepts an explicit merchant %s and stacked fields",
  (name) => {
    expect(
      read(
        "交易完成",
        "收款商户",
        name,
        "货币单位",
        "港元",
        ["已付", "$50"],
        ["交易时间", "2026/2/8 09:20"],
      ),
    ).toMatchObject({
      name,
      storeName: name,
      priceCurrency: "HKD",
      purchasePriceCents: 5000,
      occurredTime: "09:20",
      evidence: { paymentStatus: "paid" },
    });
  },
);
it.each([
  "待用户支付",
  "扣款未成功",
  "支付倒计时 02:40",
  "还需付款",
  "交易失败",
  "",
])("keeps an unconfirmed obligation out of the amount field %s", (state) => {
  const r = read(
    "订单详情",
    state,
    "雨影",
    ["应付金额", "JP¥88"],
    "下单时间 2026/4/5",
  );
  expect(r).toMatchObject({
    name: "雨影",
    purchaseDate: "2026-04-05",
    purchasePriceCents: null,
    priceCurrency: "JPY",
    evidence: { dueCents: 8800, paymentStatus: "unpaid" },
  });
  expect(r.orderTotalCents).toBeUndefined();
});
it.each(["等待用户确认支付", "扣费失败", "支付倒计时 05:12"])(
  "vetoes even a stale labelled amount %s",
  (state) => {
    expect(read("订单详情", "皓光", "实付 20元", state)).toMatchObject({
      purchasePriceCents: null,
      evidence: { paymentStatus: "unpaid" },
    });
  },
);
it("keeps original, refund and net as distinct pieces of evidence", () => {
  const r = read(
    "订单详情",
    "薄帆",
    "部分退款",
    ["实付款", "HK$75"],
    ["退款金额", "HK$12"],
  );
  expect(r).toMatchObject({
    name: "薄帆",
    priceCurrency: "HKD",
    purchasePriceCents: null,
    evidence: {
      originalPaidCents: 7500,
      refundCents: 1200,
      netCents: 6300,
      paymentStatus: "partial_refund",
    },
  });
});
it("retains full refund evidence without re-opening the charge", () => {
  expect(
    read("付款凭证", ["收款方", "泉42"], ["已付", "£7"], ["已退款", "£7"]),
  ).toMatchObject({
    name: "泉42",
    priceCurrency: "GBP",
    purchasePriceCents: null,
    evidence: {
      originalPaidCents: 700,
      refundCents: 700,
      netCents: 0,
      paymentStatus: "refunded",
    },
  });
});
it.each(["帮助中心", "支付说明", "常见问题", "费用计算示例"])(
  "leaves no charge affordance on %s",
  (heading) => {
    const r = read(heading, "付款演示", "实付 USD 70");
    expect(r.purchasePriceCents).toBeNull();
    expect(r.fieldReviews).toBeUndefined();
    expect(r.orderTotalCents).toBeUndefined();
    expect(r.evidence).toBeUndefined();
    expect(r.name).toBeNull();
  },
);
it("prioritizes current over conditional offers and the recommendation panel", () => {
  expect(
    read(
      "商品详情",
      "风涟",
      ["划线价", "€95"],
      ["促销价", "€45"],
      ["当前售价", "€64"],
      "相关商品",
      "现价 €8",
    ),
  ).toMatchObject({ purchasePriceCents: 6400, priceCurrency: "EUR" });
});
it.each([
  "现价 €35/月",
  "现价 38元起",
  "每期 28元",
  "售价 46元/期",
  "月付 19元",
])("reviews a non-comparable price %s", (price) => {
  const r = read("商品详情", "织雨", price);
  expect(r.purchasePriceCents).toBeNull();
  expect(r.fieldReviews).toContainEqual(
    expect.objectContaining({
      code: "ambiguous_unit",
      sourceBoxes: expect.any(Array),
    }),
  );
});
it("respects explicit monetary schema across split rows and isolated signs", () => {
  expect(
    read("商品详情", ["标价单位", "日元"], ["现价", "¥130"]),
  ).toMatchObject({ purchasePriceCents: 13000, priceCurrency: "JPY" });
  for (const sign of ["$", "¥"])
    expect(
      read("商品详情", "现价 " + sign + "130").priceCurrency,
    ).toBeUndefined();
});
it("retains independent name/code rows and excludes other sections", () => {
  expect(
    positions(
      "当前持仓",
      "流萤 A",
      "600817",
      "数量 8",
      "成本 2.80",
      "市值 24",
      "星河 2期 600916",
      "持仓数量 12",
      "市值 51",
      "历史持仓",
      "烟雨 600911",
      "数量 1",
    ),
  ).toMatchObject([
    {
      symbol: "600817",
      name: "流萤 A",
      shares: "8",
      avgCost: "2.80",
      marketValue: "24",
    },
    { symbol: "600916", name: "星河 2期", shares: "12", marketValue: "51" },
  ]);
});
it("keeps positions in a wide table with unrelated columns and spaces", () => {
  expect(
    positions(
      [
        "证券名称",
        "证券代码",
        "评级",
        "持有份额",
        "估算涨幅",
        "市值",
        "成本价",
      ],
      ["Alto X", "600817", "A", "4", "+2%", "28", "6.8"],
      ["海月-B", "600818", "B", "--", "3%", "21", "9"],
    ),
  ).toMatchObject([
    {
      symbol: "600817",
      name: "Alto X",
      shares: "4",
      avgCost: "6.8",
      marketValue: "28",
    },
    { symbol: "600818", name: "海月-B", avgCost: "9", marketValue: "21" },
  ]);
});
it("keeps a transposed table with a non-measure between rows", () => {
  expect(
    positions(
      ["名称", "新河 A", "新河 B"],
      ["代码", "600817", "600818"],
      ["分类", "优", "良"],
      ["市值", "12", "81"],
      ["数量", "2", "9"],
      ["单位成本", "5", "8"],
    ),
  ).toMatchObject([
    { name: "新河 A", shares: "2", marketValue: "12", avgCost: "5" },
    { name: "新河 B", shares: "9", marketValue: "81", avgCost: "8" },
  ]);
});
it("maps header levels to one body row when identity and measures occupy different columns", () => {
  expect(
    positions(
      ["证券名称", "代码", "持仓", "", "价格"],
      ["", "", "数量", "市值", "成本价"],
      ["幽谷 R", "600817", "3", "15", "4.2"],
      ["余音", "600818", "5", "65", "11"],
    ),
  ).toMatchObject([
    {
      symbol: "600817",
      name: "幽谷 R",
      shares: "3",
      marketValue: "15",
      avgCost: "4.2",
    },
    { symbol: "600818", shares: "5", marketValue: "65", avgCost: "11" },
  ]);
});
it("suppresses address-shaped names and does not reuse them as headings", () => {
  expect(
    read("交易完成", "收款商户", "文5号馆", "实付 35元").storeName,
  ).toBeNull();
  expect(
    positions("收货地址", "星河 2号 600916", "持仓数量 12", "市值 51"),
  ).toEqual([]);
});
it("keeps a merchant with counted products in order scope", () => {
  const r = read(
    "订单详情",
    ["店铺", "晨曦"],
    ["试物", "CNY 32", "×1"],
    ["云柜", "CNY 18", "×1"],
    "实付 CNY 50",
  );
  expect(r).toMatchObject({
    storeName: "晨曦",
    purchasePriceCents: null,
    orderTotalCents: 5000,
    candidates: [
      { name: "试物", purchasePriceCents: 3200 },
      { name: "云柜", purchasePriceCents: 1800 },
    ],
  });
});
it("does not move a later seller field into the title or drop an earlier named product", () => {
  expect(
    read("订单详情", "商品名称：竹林", "商家：诗云", "实付 123元"),
  ).toMatchObject({
    name: "竹林",
    storeName: "诗云",
    purchasePriceCents: 12300,
  });
});
it("does not mistake shipping fees for proof of a food receipt", () => {
  const r = read(
    "订单详情",
    "商户名称：云端",
    "商品名称：初一",
    "配送费 2 元",
    "原价 30 元",
    "实付 32元",
  );
  expect(r).toMatchObject({
    name: "初一",
    storeName: "云端",
    purchasePriceCents: 3200,
  });
  expect(r.itemKind).toBeUndefined();
});
it("reads a compact timestamp on a receipt", () => {
  expect(
    read(
      "交易成功",
      "商户名称 云筝",
      "付款时间 2026-06-2709:08:12",
      "支付金额 23元",
    ),
  ).toMatchObject({
    name: "云筝",
    purchaseDate: "2026-06-27",
    occurredTime: "09:08",
    purchasePriceCents: 2300,
  });
});
it("permits a short heading in a completed receipt with explicit settlement, never in a cropped payment", () => {
  expect(
    read("交易完成", "余音", "已付 35元", "交易时间 2026-02-01 11:50").name,
  ).toBe("余音");
  expect(read("交易号", "余音", "-35元").name).toBeNull();
});
it("accepts only the one-off price in a mixed payment plan", () => {
  expect(
    read("商品详情", "原价 USD 130", "现价 US$70", "月付 10元"),
  ).toMatchObject({ purchasePriceCents: 7000, priceCurrency: "USD" });
});
it("does not bridge a payment through a non-value in the same row", () => {
  const r = read("订单详情", "竹林", ["实付", "查看详情", "CNY 12"]);
  expect(r.purchasePriceCents).toBeNull();
});
it("does not treat examples or a help heading after a navigation title as payment evidence", () => {
  for (const r of [
    read("支付帮助", "示例 实付 31 元"),
    read("导航", "常见问题", "金额示例", "实付款 €42"),
  ]) {
    expect(r.nonTransaction).toBe(true);
    expect(r.purchasePriceCents).toBeNull();
  }
});
it("requires a positive completion predicate to treat an obligation as settled", () => {
  expect(
    read(
      "订单详情",
      "海湾",
      "风帆",
      "已付款",
      "应付金额 HK$68",
      "付款时间 2026-06-27 09:00",
    ),
  ).toMatchObject({
    purchasePriceCents: 6800,
    priceCurrency: "HKD",
    evidence: { paymentStatus: "paid", dueCents: 6800 },
  });
});
it("never uses a unit or a masked value through a private column", () => {
  const r = read(
    "订单详情",
    "竹林",
    ["实付", "账户", "CNY 12"],
    ["应付", "JP¥99"],
  );
  expect(r.purchasePriceCents).toBeNull();
  expect(JSON.stringify(r)).not.toContain("账户");
});
it("separates a seller from an item even when thumbnail text is between them", () => {
  const raw = page("订单详情", "半山陶坊", "36W", "素瓦 9", "实付 CN¥70");
  raw.lines.find((l) => l.text === "36W")!.box.x = 0;
  expect(parseOrderScreenshot(raw)).toMatchObject({
    name: "素瓦 9",
    storeName: "半山陶坊",
    purchasePriceCents: 7000,
  });
});
it("keeps mixed names in a card with labelled identity rows and separate metric bands", () => {
  expect(
    positions(
      "持仓明细",
      "山岚 Nova",
      "证券代码 600811",
      "持有数量 22",
      "单位成本 12.3",
      "当前市值 308",
      "自选列表",
      "雁行",
      "证券代码 600812",
      "持仓 99",
    ),
  ).toMatchObject([
    {
      symbol: "600811",
      name: "山岚 Nova",
      shares: "22",
      avgCost: "12.3",
      marketValue: "308",
    },
  ]);
});
it("keeps role alignment on a stacked grid with an empty measure and extra metric", () => {
  const r = positions(
    ["名称/代码", "浮盈/涨幅", "份额/市值", "成本价/现价"],
    ["北岸 D", "+52", "--", "9.3"],
    ["600811", "2.7%", "150", "10"],
  );
  expect(r).toMatchObject([
    { name: "北岸 D", symbol: "600811", marketValue: "150", avgCost: "9.3" },
  ]);
  expect(r[0].shares).toBeUndefined();
});
it("does not collapse split issuer names or misread an extra unknown metric", () => {
  const raw = page(
    ["名称", "代码", "波幅", "市值", "份额", "成本价"],
    ["North", "600811", "1%", "88", "8", "10"],
  );
  const n = raw.lines.find((l) => l.text === "North")!;
  n.box.width = 0.05;
  raw.lines.unshift({ text: "Lake", box: { ...n.box, x: n.box.x + 0.055 } });
  expect(parseHoldingScreenshot(raw)).toMatchObject([
    {
      name: "North Lake",
      symbol: "600811",
      marketValue: "88",
      shares: "8",
      avgCost: "10",
    },
  ]);
});
it("keeps the amount's unit when the document and item disagree", () => {
  expect(
    read("订单详情", "结算货币：欧元", "晓风", "实付 US$38"),
  ).toMatchObject({ priceCurrency: "USD", purchasePriceCents: 3800 });
});
it("accepts a signed receipt with a national currency prefix in its own cell", () => {
  expect(
    read(
      "支付凭证",
      ["商户名称", "阿茶"],
      ["已付", "JP¥", "72"],
      ["支付日期", "2026-12-21"],
    ),
  ).toMatchObject({
    name: "阿茶",
    purchasePriceCents: 7200,
    priceCurrency: "JPY",
    purchaseDate: "2026-12-21",
  });
});
it("does not turn completed status into a competing actual amount", () => {
  expect(
    read("付款凭证", "已付款", "商户名称 岸边", "实付 17元"),
  ).toMatchObject({
    name: "岸边",
    purchasePriceCents: 1700,
    priceCurrency: "CNY",
  });
});
it("keeps payment primary even on a product page with a current quote", () => {
  expect(
    read("订单详情", "白石", ["现价", "£89"], ["实付", "£72"]),
  ).toMatchObject({ purchasePriceCents: 7200, priceCurrency: "GBP" });
});
it("chooses the principal price by type size when unlabelled prices compete in a detail panel", () => {
  const raw = page(
    "商品详情",
    "细雨",
    ["原价", "€99"],
    "€73",
    "€12",
    "相关推荐",
    "€199",
  );
  raw.lines.find((r) => r.text === "€73")!.box.height *= 1.8;
  expect(parseOrderScreenshot(raw)).toMatchObject({
    purchasePriceCents: 7300,
    priceCurrency: "EUR",
  });
});
it("keeps a weekly price out even when its unit is a detached suffix", () => {
  const r = read("商品详情", ["现价", "$35", "/周"]);
  expect(r.purchasePriceCents).toBeNull();
});
it("never takes a damaged paid field as proof of a payable amount", () => {
  const r = read("订单详情", "云桥", ["应付款", "EUR 119"], "实付 --");
  expect(r.purchasePriceCents).toBeNull();
  expect(r.evidence).toMatchObject({
    paymentStatus: "unpaid",
    dueCents: 11900,
  });
});
it("does not net refunds and original payments across units", () => {
  const r = read(
    "订单详情",
    "云桥",
    "实付 EUR 32",
    "已部分退款",
    "退款金额 HK$10",
  );
  expect(r.purchasePriceCents).toBeNull();
  expect(r.evidence?.netCents).toBeUndefined();
});
it("does not attach the label of a help example to a prior order heading", () => {
  expect(read("订单详情", "常见问题", "示例：实付 25元")).toMatchObject({
    nonTransaction: true,
    purchasePriceCents: null,
  });
});
it("accepts a paid financial receipt with a transaction amount and a labelled payee", () => {
  expect(
    read(
      "交易完成",
      ["商户名称", "7天光"],
      ["交易金额", "CN¥33"],
      ["交易日期", "2026-05-03"],
    ),
  ).toMatchObject({
    name: "7天光",
    purchasePriceCents: 3300,
    priceCurrency: "CNY",
    evidence: { paymentStatus: "paid" },
  });
});
it("keeps a split price unit declaration from swallowing the following product", () => {
  expect(read("订单详情", "货币单位：美元", "星河舟", "实付 $9")).toMatchObject(
    { name: "星河舟", priceCurrency: "USD", purchasePriceCents: 900 },
  );
});
it("does not read a masked continuation as a seller value", () => {
  const r = read(
    "订单详情",
    "店铺名称",
    "收货地址",
    "虚构市测试路",
    "商品名称：天光",
    "实付 92元",
  );
  expect(r.storeName).toBeNull();
  expect(JSON.stringify(r)).not.toContain("测试路");
});
it("anchors the actual cost with a receipt-time single-column layout", () => {
  expect(
    read(
      "交易完成",
      "商户名称 秋",
      "商品金额 ¥90",
      "优惠 ¥8",
      "运费 ¥3",
      "已付 ¥85",
      "结算币种 CNY",
    ),
  ).toMatchObject({
    name: "秋",
    priceCurrency: "CNY",
    purchasePriceCents: 8500,
    evidence: {
      originalCents: 9000,
      discountCents: 800,
      shippingCents: 300,
      arithmeticVerified: true,
    },
  });
});
it("does not expose a personal name or account fragment as an issuer", () => {
  const rows = positions(
    "资金账户",
    "山岚 Nova",
    "600811",
    "持有数量 22",
    "市值 308",
  );
  expect(JSON.stringify(rows)).not.toContain("Nova");
});
it("retains the original debit and derives a net without proposing another payment", () => {
  const r = read(
    "订单详情",
    "朝颜小馆",
    "雨幕",
    "已部分退款",
    ["原实付金额", "USD 90"],
    ["退款金额", "USD 36"],
    ["退款后实付", "USD 54"],
  );
  expect(r).toMatchObject({
    name: "雨幕",
    purchasePriceCents: null,
    priceCurrency: "USD",
    evidence: {
      paymentStatus: "partial_refund",
      refundCents: 3600,
      originalPaidCents: 9000,
      netCents: 5400,
    },
  });
});
it("binds order-qualified totals across the empty center of the page", () => {
  expect(
    read(
      "订单详情",
      "远木",
      "灯盏",
      ["订单实付金额", "HK$148"],
      "下单时间 2026/1/4",
    ),
  ).toMatchObject({
    name: "灯盏",
    purchasePriceCents: 14800,
    priceCurrency: "HKD",
    evidence: { paidCents: 14800, paymentStatus: "paid" },
  });
});
it("keeps the unit of a declared basket on compatible item values only", () => {
  const r = read(
    "订单详情",
    ["结算币种", "日元"],
    ["紫墨", "¥35", "×1"],
    ["晴帆", "¥10", "×1"],
    ["实付", "¥45"],
  );
  expect(r.candidates).toMatchObject([
    { name: "紫墨", priceCurrency: "JPY", purchasePriceCents: 3500 },
    { name: "晴帆", priceCurrency: "JPY", purchasePriceCents: 1000 },
  ]);
});
it("retains a genuine merchant when the title contains a color character", () => {
  expect(read("订单详情", "香庭", "水色花笺", "实付 80元")).toMatchObject({
    name: "水色花笺",
    storeName: "香庭",
  });
});
it("vetoes a sign-only payable amount with a fractured pending state", () => {
  expect(
    read("订单详情", ["付款状态", "等待用户操作"], "纸笺", "应付金额 £9"),
  ).toMatchObject({
    purchasePriceCents: null,
    evidence: { dueCents: 900, paymentStatus: "unknown" },
  });
});
it("does not mix currency declarations with the item name", () => {
  expect(
    read("订单详情", "币种：人民币 (CNY)", "商品名称：雾山", ["实付款", "¥49"]),
  ).toMatchObject({
    name: "雾山",
    purchasePriceCents: 4900,
    priceCurrency: "CNY",
  });
});
it("does not promote street-shaped strings even between a seller and a payment", () => {
  expect(
    JSON.stringify(read("订单详情", "商户：晨光", "雨巷", "实付 17元")),
  ).not.toContain("雨巷");
});
it("does not verify arithmetic with incompatible ambiguous symbols", () => {
  const r = read("订单详情", "雾灯", "原价 ¥20", "优惠 $4", "实付 ¥16");
  expect(r.evidence?.arithmeticVerified).toBeUndefined();
  expect(r.priceCurrency).toBeUndefined();
});
it("does not net a foreign sign against an unresolved local sign", () => {
  const r = read("订单详情", "云桥", "实付 ¥32", "已部分退款", "退款金额 $10");
  expect(r.evidence?.netCents).toBeUndefined();
});
it("keeps a seller field from reaching over a masked row", () => {
  const r = read("订单详情", "店铺名称", "收件人", "晨曦", "漱玉", "实付 75元");
  expect(r.storeName).toBeNull();
  expect(JSON.stringify(r)).not.toContain("晨曦");
});
