import { recommendItemKind } from "../../src/domain/itemKind";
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
it.each(["微信支付", "支付宝"])("extracts %s facts only", (channel) => {
  const result = parse(
    channel,
    "账单详情",
    "当前状态 支付成功",
    "-18.50",
    "商户全称",
    "示例咖啡店",
    "付款时间：2026年2月3日 09:05:30",
    "姓名",
    "合成甲",
    "商户单号 TEST123",
    "银行卡尾号",
    "4321",
    "138****0000",
  );
  expect(result).toMatchObject({
    channel,
    name: "示例咖啡店",
    purchasePriceCents: 1850,
    purchaseDate: "2026-02-03",
    occurredTime: "09:05",
    itemKind: "instant",
    quickPreset: "coffee",
    suggestedTags: ["咖啡"],
    thumbnailCropBox: null,
  });
  expect(JSON.stringify(result)).not.toMatch(/合成甲|TEST|4321|138/);
});
it.each(["美团外卖", "饿了么"])(
  "extracts %s payee without leaking delivery data",
  (channel) => {
    const result = parse(
      channel,
      "配送地址",
      "合成甲",
      "合成路88号",
      "店铺：示例餐厅",
      "招牌牛肉面 ×1",
      "优惠 ¥5",
      "实付 ¥22.50",
      "下单时间",
      "2026-02-03 12:15",
    );
    expect(result).toMatchObject({
      channel,
      name: "示例餐厅",
      storeName: "示例餐厅",
      itemKind: "instant",
      quickPreset: "lunch",
      purchasePriceCents: 2250,
      occurredTime: "12:15",
    });
    expect(JSON.stringify(result)).not.toMatch(/合成/);
  },
);
it("uses local category, tag and order evidence", () => {
  expect(recommendItemKind({ name: "相机", categoryId: "daily" })).toBe(
    "durable",
  );
  expect(recommendItemKind({ tags: ["抽纸"] })).toBe("consumable");
  expect(recommendItemKind({ categoryId: "daily" })).toBe("consumable");
  expect(recommendItemKind({ name: "打车" })).toBe("instant");
  expect(recommendItemKind({ channel: "美团外卖" })).toBe("instant");
});
it("rejects wrapped payment details, private merchant values and unrelated amounts", () => {
  const result = parse(
    "微信支付",
    "支付成功",
    "商户全称：合成甲",
    "付款方式",
    "储蓄卡",
    "1234",
    "商户订单号",
    "FAKE",
    "姓名：合成乙",
    "优惠 ¥6",
    "地址：合成路1号",
  );
  expect(result).toMatchObject({
    name: null,
    storeName: null,
    purchasePriceCents: null,
    warnings: ["partial"],
  });
  expect(JSON.stringify(result)).not.toMatch(/合成|1234|FAKE/);
});
it("parses a transport bill and a wrapped amount", () => {
  expect(
    parse(
      "支付宝",
      "账单详情",
      "商户名称：示例出行",
      "付款金额",
      "￥16.20",
      "交易时间 2026-08-02 7:20",
    ),
  ).toMatchObject({
    quickPreset: "transport",
    purchasePriceCents: null,
    evidence: { paymentStatus: "unknown" },
    occurredTime: "07:20",
  });
});
it("does not promote split discounts, card tails or a wrapped address", () => {
  const r = parse(
    "微信支付",
    "账单详情",
    "优惠",
    "¥8.90",
    "银行卡尾号",
    "0042",
    "配送地址",
    "合成便利店",
  );
  expect(r).toMatchObject({ name: null, purchasePriceCents: null });
});
it("keeps a product order when its payment method names a wallet", () => {
  expect(
    parse(
      "京东",
      "合成相机",
      "实付 ¥123",
      "支付方式 微信支付",
      "下单时间 2026-02-01",
    ),
  ).toMatchObject({ name: "合成相机", channel: "京东" });
});
it("prefers payment over creation time and reads a standalone debit", () => {
  expect(
    parse(
      "支付宝",
      "账单详情",
      "示例超市",
      "-25.00",
      "创建时间 2026-01-31 23:55",
      "付款时间 2026-02-01",
      "00:04",
    ),
  ).toMatchObject({
    storeName: "示例超市",
    purchaseDate: "2026-02-01",
    occurredTime: "00:04",
    quickPreset: "daily",
    purchasePriceCents: 2500,
  });
});
it.each([
  ["08", "breakfast"],
  ["18", "dinner"],
  ["23", "snack"],
])("uses meal time %s", (hour, quickPreset) => {
  expect(
    parse(
      "美团外卖",
      "示例饭馆",
      "牛肉面",
      "×1",
      "实付 20",
      "下单时间 2026-02-01 " + hour + ":09",
    ),
  ).toMatchObject({ name: "示例饭馆", quickPreset });
});
it("leaves ambiguous or invalid dates partial and keeps only a labelled meal", () => {
  expect(
    parse(
      "账单详情",
      "商户全称：示例餐厅",
      "付款时间 错误",
      "付款时间 2026-02-29",
      "付款时间",
      "2026-02-28",
    ),
  ).toMatchObject({
    channel: null,
    purchaseDate: "2026-02-28",
    occurredTime: undefined,
    quickPreset: "other",
    suggestedTags: ["餐饮"],
  });
  expect(parse("饿了么", "菜品：测试菜", "实付 7.50")).toMatchObject({
    name: "测试菜",
    quickPreset: "other",
  });
  expect(recommendItemKind({ name: "样品" })).toBe("durable");
});
it("does not fall back to generic title extraction on cropped wallet pages", () => {
  const r = parse(
    "微信支付",
    "合成甲",
    "-15.20",
    "付款时间 2026-01-01",
    "银行卡尾号 2345",
  );
  expect(r).toMatchObject({
    channel: "微信支付",
    name: null,
    purchasePriceCents: 1520,
    thumbnailCropBox: null,
  });
  expect(JSON.stringify(r)).not.toMatch(/合成甲|2345/);
});
it("does not use a payment state to replace the order channel", () => {
  expect(
    parse("京东", "示例相机", "实付 ¥80", "支付成功", "下单时间 2026-01-01"),
  ).toMatchObject({ name: "示例相机", channel: "京东" });
});
it("rejects a split merchant reference and a private delivery suffix", () => {
  const r = parse(
    "美团外卖",
    "商户单号",
    "合成超市",
    "收货人：合成甲",
    "地址",
    "合成饭馆",
    "实付 19",
  );
  expect(r).toMatchObject({
    name: null,
    storeName: null,
    purchasePriceCents: 1900,
  });
  expect(JSON.stringify(r)).not.toContain("合成");
});

it.each([
  "待付款",
  "未支付",
  "交易已关闭",
  "支付失败",
  "订单已取消",
  "付款失败",
])("ignores totals on %s even after an amount", (status) => {
  const r = parse(
    "微信支付",
    "账单详情",
    "示例餐厅",
    "实付 ¥36",
    "付款时间 2026-02-01 12:50",
    "当前状态",
    status,
  );
  expect(r.purchasePriceCents).toBeNull();
  expect(r.confidence).toBeLessThan(1);
  expect(r.warnings).toContain("partial");
});
it("does not choose between conflicting final amounts", () => {
  expect(
    parse("支付宝", "付款金额 ¥25", "实付 ¥12", "订单实付 ¥20")
      .purchasePriceCents,
  ).toBeNull();
  expect(parse("支付宝", "实付 ¥12", "实付 ¥12").purchasePriceCents).toBe(1200);
});
it("keeps wrapped actual totals ahead of nominal amounts", () => {
  expect(
    parse("饿了么", "支付金额 ¥35", "实付金额", "¥27.50").purchasePriceCents,
  ).toBe(2750);
  expect(
    parse("美团外卖", "示例饭馆", "配送费", "¥4", "订单金额", "¥25")
      .purchasePriceCents,
  ).toBeNull();
});
it("keeps a wallet detail page with a transaction reference private", () => {
  const r = parse(
    "支付宝",
    "账单详情",
    "商户全称 示例餐厅",
    "支付金额 ¥13",
    "支付宝交易号 TEST",
    "付款时间 2026-01-01 08:00",
  );
  expect(r).toMatchObject({
    itemKind: "instant",
    channel: "支付宝",
    purchasePriceCents: null,
    evidence: { paymentStatus: "unknown" },
  });
  expect(JSON.stringify(r)).not.toContain("TEST");
});
it("does not mistake split order subtotals for wallet debits", () => {
  expect(
    parse("支付宝", "订单金额", "¥99", "优惠", "¥2").purchasePriceCents,
  ).toBeNull();
  expect(parse("微信支付", "支付金额 ¥1.234").purchasePriceCents).toBeNull();
});
it("keeps a marketplace order even when it links to bill details", () => {
  expect(
    parse(
      "JD",
      "示例相机",
      "实付 ¥80",
      "微信支付",
      "账单详情",
      "下单时间 2026-01-01",
    ),
  ).toMatchObject({
    channel: "JD",
    name: "示例相机",
    purchasePriceCents: 8000,
  });
});
it("does not use a merchant's marketplace name to reroute a failed wallet bill", () => {
  expect(
    parse(
      "微信支付",
      "账单详情",
      "当前状态 支付失败",
      "商户全称 京东超市",
      "支付金额 ¥30",
    ),
  ).toMatchObject({ channel: "微信支付", purchasePriceCents: null });
});
it("keeps a cropped receipt private without borrowing a platform from a reference", () => {
  const r = parse(
    "商户全称",
    "京东超市",
    "支付金额 ¥42",
    "支付宝交易号 SYNTH",
    "付款时间 2026-02-04 11:08",
  );
  expect(r).toMatchObject({
    itemKind: "instant",
    channel: null,
    storeName: "京东超市",
    purchasePriceCents: null,
    evidence: { paymentStatus: "unknown" },
    thumbnailCropBox: null,
    skuSpec: null,
  });
  expect(JSON.stringify(r)).not.toContain("SYNTH");
});
it("does not infer an order from a bare transaction reference", () => {
  const r = parse("支付宝交易号 SYNTH", "合成甲");
  expect(r.channel).toBeNull();
  expect(r.name).toBeNull();
});
it("keeps a takeout page when the merchant and payment method name other platforms", () => {
  expect(
    parse(
      "美团外卖",
      "订单详情",
      "店铺 京东超市",
      "菜品 牛肉面",
      "支付方式 支付宝",
      "实付 ¥20",
      "下单时间 2026-01-01 12:00",
    ),
  ).toMatchObject({
    channel: "美团外卖",
    storeName: "京东超市",
    name: "京东超市",
    purchasePriceCents: 2000,
  });
});
it.each(["未结算", "已撤销", "已取消", "未成功", "交易失败"])(
  "vetoes a wrapped takeout status %s despite success",
  (status) => {
    expect(
      parse(
        "饿了么",
        "支付成功",
        "实际支付金额 30",
        "交易状态",
        status,
        "支付金额 ¥36",
      ),
    ).toMatchObject({ purchasePriceCents: null, warnings: ["partial"] });
  },
);
it("keeps an amount tied to its own field and rejects unsigned item prices", () => {
  expect(
    parse("微信支付", "示例饭馆", "牛肉面 ×1", "¥20", "订单小计", "¥18")
      .purchasePriceCents,
  ).toBeNull();
  expect(
    parse(
      "支付宝",
      "支付成功",
      "¥15",
      "实际付款金额:",
      "¥12",
      "实付款 ¥12",
      "商户单号",
      "1234",
    ).purchasePriceCents,
  ).toBe(1200);
  expect(
    parse("微信支付", "支付金额 ¥23", "付款金额 ¥25", "-20.00")
      .purchasePriceCents,
  ).toBeNull();
});
it("does not turn an order payment entry into a wallet page", () => {
  expect(
    parse(
      "订单详情",
      "合成背包",
      "支付方式",
      "微信支付",
      "实付 ¥81",
      "账单详情",
      "下单时间 2026-04-04",
    ),
  ).toMatchObject({
    name: "合成背包",
    purchasePriceCents: 8100,
    channel: null,
  });
});
it("separates a success notice from an unlabelled takeout unit price", () => {
  expect(
    parse("美团外卖", "支付成功", "¥20", "牛肉面 ×1").purchasePriceCents,
  ).toBeNull();
  expect(parse("微信支付", "支付成功", "¥15").purchasePriceCents).toBe(1500);
  expect(parse("微信支付", "实付").purchasePriceCents).toBeNull();
});
it("routes a generic marketplace product using its header without relying on its name", () => {
  expect(
    parse("JD", "合成文具", "实付 ¥80", "微信支付", "账单详情"),
  ).toMatchObject({ name: "合成文具", channel: "JD" });
});

it.each([
  ["支付方式：支付宝"],
  ["支付方式", "支付宝"],
  ["付款方式：支付宝"],
  ["付款方式", "支付宝"],
])("treats %s as a field even on a cropped page", (...method) => {
  const bill = parse(
    ...method,
    "商户全称 示例餐厅",
    "当前状态：交易已关闭（银行卡尾号 1234）",
    "实际支付金额 ¥30",
    "支付金额 ¥36",
  );
  expect(bill).toMatchObject({
    channel: "支付宝",
    itemKind: "instant",
    storeName: "示例餐厅",
    purchasePriceCents: null,
    warnings: ["partial"],
    thumbnailCropBox: null,
    modelHints: [],
  });
  expect(JSON.stringify(bill)).not.toMatch(/银行|1234/);
  const order = parse(...method, "JD", "示例文具", "实付 ¥80");
  expect(order).toMatchObject({
    channel: "JD",
    name: "示例文具",
    purchasePriceCents: 8000,
  });
  expect(order.itemKind).toBeUndefined();
});

it.each(["微信支付", "支付宝", "美团外卖", "饿了么"])(
  "%s preserves only the veto when a status and private data share a row",
  (app) => {
    for (const status of ["支付失败", "支付未成功", "交易已撤销", "待付款"]) {
      const result = parse(
        app,
        "支付成功",
        "实付 ¥18",
        "当前状态：" + status + "（银行卡尾号 1234）",
        "付款金额 ¥20",
        "-25.00",
      );
      expect(result).toMatchObject({
        purchasePriceCents: null,
        warnings: ["partial"],
      });
      expect(JSON.stringify(result)).not.toMatch(/银行|1234/);
    }
  },
);

it("never promotes an amount or a merchant from a masked row", () => {
  const r = parse(
    "微信支付",
    "支付金额 ¥30",
    "实际支付金额 ¥99 银行卡尾号 1234",
    "商户全称：示例银行",
    "当前状态：支付成功（银行卡尾号 1234）",
  );
  expect(r).toMatchObject({ purchasePriceCents: 3000, storeName: null });
  expect(JSON.stringify(r)).not.toMatch(/银行|1234/);
});

it.each(["当前状态：支付失败", "当前状态：支付失败（银行卡余额不足）"])(
  "never reopens a cropped rejected payment as an order: %s",
  (status) => {
    const r = parse(status, "实付 ¥36");
    expect(r.purchasePriceCents).toBeNull();
    expect(r.warnings).toContain("partial");
    expect(JSON.stringify(r)).not.toContain("银行");
  },
);

it("keeps the product when its only wallet clue is the payment method", () => {
  const r = parse("示例文具", "实付 ¥36", "支付方式", "微信支付");
  expect(r).toMatchObject({ name: "示例文具", purchasePriceCents: 3600 });
  expect(r.itemKind).toBeUndefined();
});

it("keeps a cropped wallet debit private when only the method identifies the app", () => {
  const r = parse(
    "付款方式",
    "微信支付",
    "合成甲",
    "-18.50",
    "付款时间 2026-02-01",
  );
  expect(r).toMatchObject({
    itemKind: "instant",
    channel: "微信支付",
    purchasePriceCents: 1850,
    name: null,
    thumbnailCropBox: null,
  });
  expect(JSON.stringify(r)).not.toContain("合成甲");
});

it.each([
  "当前状态 已全额退款",
  "交易状态：已部分退款",
  "已退款",
  "退款成功",
  "退款中",
  "已退回",
  "退款金额 ¥18.50",
])("requires review for %s despite a labelled total", (status) => {
  expect(
    parse("支付宝", "账单详情", "示例咖啡店", "实付 ¥18.50", status),
  ).toMatchObject({ purchasePriceCents: null, reviewReason: "payment" });
});
it("does not mistake refund help for a reversed payment", () => {
  expect(
    parse(
      "微信支付",
      "当前状态 支付成功",
      "实付 ¥18.50",
      "申请退款",
      "退款规则",
    ).purchasePriceCents,
  ).toBe(1850);
});

for (const app of ["支付宝", "微信支付", "美团外卖", "饿了么"]) {
  it.each([
    ["当前状态 已全额退款"],
    ["当前状态 已原路退回"],
    ["当前状态 交易成功 已全额退款"],
    ["当前状态 支付成功（已退款）"],
    ["当前状态", "支付成功", "已原路退回"],
    ["待支付"],
    ["付款状态", "交易成功(部分退款)"],
    ["当前状态", "支付成功", "已原", "路退回"],
    ["交易成功（未结算）"],
    ["账单详情 · 交易状态 交易成功，已申请退款"],
    ["付款结果：支付成功（原路退回）"],
    ["当前状态", "未", "支付"],
    ["支付成功", "交易状态 已撤销"],
    ["当前状态 付款成功", "退款状态：已完成"],
    ["交易成功", "款项已按原路退还"],
    ["当前状态 支付成功（银行卡尾号1234）已原路退回"],
  ])(app + " checks the entire status field %j", (...rows) => {
    const result = parse(
      app,
      "账单详情",
      ...rows,
      "实付 ¥18.50",
      "商户全称",
      "示例咖啡店",
      "付款时间：2026年2月3日 09:05:30",
    );
    expect(result).toMatchObject({
      purchasePriceCents: null,
      reviewReason: "payment",
      storeName: "示例咖啡店",
      purchaseDate: "2026-02-03",
    });
    expect(JSON.stringify(result)).not.toContain("1234");
  });
  it.each([
    ["当前状态 支付成功", "申请退款", "退款规则"],
    ["当前状态 交易成功（申请退款）", "退款帮助", "如何申请退款"],
    ["支付成功", "退款申请入口", "原路退回说明"],
    ["支付成功", "退款", "规则"],
    ["支付成功", "退款到账时间说明", "查看退款规则"],
    ["支付成功", "商户名称 原路退回咖啡店"],
  ])(app + " separates help and actions %j", (...rows) => {
    expect(
      parse(
        app,
        "账单详情",
        ...rows,
        "实付 ¥18.50",
        "商户全称",
        "示例咖啡店",
        "付款时间：2026年2月3日 09:05:30",
      ),
    ).toMatchObject({
      purchasePriceCents: 1850,
      reviewReason: null,
      storeName: "示例咖啡店",
      purchaseDate: "2026-02-03",
    });
  });
}
it("flags conflicting totals for review", () => {
  expect(parse("支付宝", "实付 ¥20", "实付 ¥10")).toMatchObject({
    purchasePriceCents: null,
    reviewReason: "payment",
  });
});

for (const app of ["支付宝", "微信支付", "美团外卖", "饿了么"]) {
  it.each([
    ["已退至原支付方式"],
    ["已退至支付宝余额"],
    ["已退至", "银行卡尾号1234"],
    ["款项已退到原账户"],
    ["已退", "至原支付方式"],
    ["已退回银行卡尾号1234"],
    ["实际退款 ¥18.50"],
    ["实际退款", "¥18.50"],
    ["已退金额 ¥18.50"],
    ["已退金额", "¥18.50"],
    ["已退 ¥5.00"],
    ["累计退款 ¥5.00"],
    ["退款金额 ¥5.00"],
    ["退款去向：银行卡尾号1234"],
    ["查看退款规则（已部分退款）"],
    ["申请退款成功"],
    ["退款申请处理中"],
    ["商户已退款"],
    ["支付处理中"],
    ["交易状态", "处理中"],
    ["当前状态 已退至原支付方式"],
    ["已退款", "说明"],
    ["申请退款", "处理中"],
    ["退款", "到账时间说明", "实际退款 ¥5"],
  ])(
    app + " prioritizes refund evidence %j regardless of layout",
    (...facts) => {
      const total = "实付 ¥18.50";
      for (const fields of [
        [...facts, total],
        [total, ...facts],
        ["申请退款", ...facts, "退款规则", total],
      ]) {
        const result = parse(
          app,
          "账单详情",
          "当前状态 支付成功",
          ...fields,
          "付款金额 ¥20",
          "-25.00",
          "商户全称",
          "示例咖啡店",
          "付款时间 2026-02-03 09:05",
        );
        expect(result).toMatchObject({
          purchasePriceCents: null,
          reviewReason: "payment",
          storeName: "示例咖啡店",
          purchaseDate: "2026-02-03",
        });
        expect(JSON.stringify(result)).not.toMatch(/银行|1234/);
      }
    },
  );

  it.each([
    ["可申请退款"],
    ["申请", "退款"],
    ["退款金额说明"],
    ["查看退款规则"],
    ["退款到账时间说明"],
    ["申请退款", "退款帮助"],
    ["退款", "规则"],
    ["商户名称 原路退回咖啡店"],
    ["菜品", "退款牛肉面"],
    ["退款套餐 ×1"],
    ["配送超时赔付说明"],
    ["支持七天无理由退款"],
    ["退款", "到账时间说明"],
  ])(app + " ignores non-settlement fields %j", (...fields) => {
    expect(
      parse(app, "当前状态 支付成功", ...fields, "实付 ¥18.50"),
    ).toMatchObject({ purchasePriceCents: 1850, reviewReason: null });
  });
}

it("separates a wrapped dish label from an actual refund field", () => {
  const receipt = (...fields: string[]) =>
    parse("美团外卖", "当前状态 支付成功", "菜品", ...fields, "实付 ¥18.50");
  expect(receipt("退款甜品")).toMatchObject({
    name: "退款甜品",
    purchasePriceCents: 1850,
    reviewReason: null,
  });
  expect(receipt("实际退款 ¥5")).toMatchObject({
    purchasePriceCents: null,
    reviewReason: "payment",
  });
});

it.each([
  ["商家已退款"],
  ["商户退款金额 ¥18.50"],
  ["商家部分退款", "¥5"],
  ["菜品", "实际退款", "¥5"],
  ["菜品", "已退至原账户"],
  ["菜品", "退款金额", "¥5"],
])("keeps settlement fields distinct from names %j", (...fields) => {
  expect(
    parse(
      "美团外卖",
      "当前状态 支付成功",
      ...fields,
      "实付 ¥18.50",
      "商户全称 示例咖啡店",
    ),
  ).toMatchObject({
    name: "示例咖啡店",
    purchasePriceCents: null,
    reviewReason: "payment",
  });
});

for (const key of ["消费金额", "支付金额", "付款金额"]) {
  it.each([true, false])(
    key + " reconciles independent debits across fields (wrapped %s)",
    (wrapped) => {
      const field = (label: string, amount: string) =>
        wrapped ? [label, amount] : [label + " " + amount];
      const nominal = field(key, "¥48.20");
      const actual = field("实付", "¥31.49");
      const debit = "-¥31.49";
      const check = (expected: number | null, ...fields: string[]) => {
        expect(
          parse(
            "支付成功",
            "示例咖啡店",
            ...fields,
            "支付时间 2026-12-27 12:30",
          ),
          fields.join(" / "),
        ).toMatchObject({
          purchasePriceCents: expected,
          reviewReason: expected === null ? "payment" : null,
          storeName: "示例咖啡店",
          purchaseDate: "2026-12-27",
        });
      };
      check(null, debit, ...nominal, "优惠 ¥7.20");
      check(null, ...nominal, debit);
      check(null, ...nominal, "优惠 ¥7.20", debit);
      check(null, debit, "-¥31.50", ...field(key, "¥31.49"));
      check(null, debit, ...field("实付款", "¥48.20"));
      check(null, debit, ...actual, "-¥31.50");
      check(null, debit, ...actual, "已退款");
      check(null, ...field("订单金额", "¥48.20"), "优惠 ¥7.20");
      check(4820, ...nominal);
      check(3149, debit, ...field(key, "¥31.49"), debit);
      check(3149, ...nominal, ...actual);
      check(3149, debit, ...nominal, ...actual);
      check(3149, ...field(key, "-¥48.20"), ...actual);
      check(3149, ...actual, ...field("优惠", "-¥7.20"));
      check(3149, ...field("订单金额", "¥48.20"), debit);
      check(3149, ...field("优惠", "-¥7.20"), debit);
    },
  );
}

it.each([
  ["支付成功", "-¥18.50", "消费金额 ¥25"],
  ["付款成功 -¥18.50", "实付 ¥25"],
  ["支付金额 ¥25", "优惠：7.20元", "−18.50"],
  ["实付 ¥25", "优惠", "-¥7.20", "-¥18.50"],
])("keeps signed debit conflicts visible %j", (...fields) => {
  expect(parse("微信支付", ...fields)).toMatchObject({
    purchasePriceCents: null,
    reviewReason: "payment",
  });
});

it("keeps a detail count separate from its wrapped discount", () => {
  expect(
    parse("支付宝", "优惠(2项)", "-¥7.20", "-¥17.80", "订单金额 ¥25"),
  ).toMatchObject({ purchasePriceCents: 1780, reviewReason: null });
});

it("does not silently choose between distinct unlabelled receipt totals", () => {
  expect(parse("支付宝", "支付成功 ¥25", "-¥17.80")).toMatchObject({
    purchasePriceCents: null,
    reviewReason: "payment",
  });
});

it.each([
  "优惠 ¥7.20 (已减)",
  "优惠 7.20 明细",
  "优惠 ¥7 / 2项",
  "优惠 7元 (2项)",
])(
  "keeps the next debit independent after an annotated detail %s",
  (detail) => {
    expect(
      parse("支付成功", "青竹饭堂", "消费金额 ¥25", detail, "-¥17.80"),
    ).toMatchObject({ purchasePriceCents: null, reviewReason: "payment" });
    expect(
      parse("支付成功", "青竹饭堂", "订单金额 ¥25", detail, "-¥17.80")
        .purchasePriceCents,
    ).toBe(1780);
  },
);
