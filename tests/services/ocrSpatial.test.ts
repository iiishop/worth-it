import { it, expect } from "vitest";
import { parseOrderScreenshot as parse } from "../../src/services/orderScreenshotParser";
import { screenshotPrice } from "../../src/services/screenshotPrice";
import type { OcrLine } from "../../src/services/orderScreenshotTypes";
type Row = string | string[];
function grid(...rows: Row[]) {
  return rows.flatMap((r, i) => {
    const cells = Array.isArray(r) ? r : [r];
    return cells.flatMap((text, j) =>
      text
        ? [
            {
              text,
              box: {
                x: 0.04 + (0.93 * j) / cells.length,
                y: 0.03 + 0.09 * i,
                width: 0.68 / cells.length,
                height: 0.031,
              },
            },
          ]
        : [],
    );
  });
}
function project(lines: OcrLine[]) {
  return parse({ imageWidth: 980, imageHeight: 1670, lines });
}
function read(...rows: Row[]) {
  return project(grid(...rows));
}
it.each(["付款成功", "支付成功", "实付"])(
  "success %s outranks split original",
  (key) => {
    const r = read(
      "订单记录",
      "折叠茶桌",
      key + " 65 元",
      "标价",
      "77 元",
      "优惠 12 元",
      "下单时间 2026-07-23",
    );
    expect(screenshotPrice(r, "CNY")).toBe(6500);
    expect(r).toMatchObject({
      name: "折叠茶桌",
      evidence: {
        paidCents: 6500,
        originalCents: 7700,
        discountCents: 1200,
        arithmeticVerified: true,
      },
    });
  },
);
it("total remains evidence alone", () => {
  const r = read("订单记录", "折叠茶桌", "合计 65 元");
  expect(r.purchasePriceCents).toBeNull();
  expect(r.evidence?.orderTotalCents).toBe(6500);
});
const headers = ["订单信息", "电子小票", "商品详情", "支付凭证", "外卖", ""];
it.each(headers)("same settlement facts across projections %s", (header) => {
  for (const key of ["付款成功", "支付成功"]) {
    const r = read(
      header,
      "商户 山径",
      key + " 73 元",
      "原价",
      "92 元",
      "优惠 19 元",
    );
    expect(r).toMatchObject({
      purchasePriceCents: 7300,
      priceCurrency: "CNY",
      evidence: {
        paymentStatus: "paid",
        paidCents: 7300,
        arithmeticVerified: true,
      },
    });
  }
});
it.each(["标价", "原标价", "挂牌价", "吊牌价", "市场价", "门市价", "零售价"])(
  "isolated %s is never paid or a title",
  (s) => {
    for (const header of headers) {
      const r = read(header, s, "92 元");
      expect(r.purchasePriceCents).toBeNull();
      expect(r.evidence?.originalCents).toBe(9200);
      expect(r.name).toBeNull();
    }
  },
);
it.each(["支付成功 90 元", "实付 90 元", "付款成功 90 元"])(
  "inconsistent gross %s",
  (s) => {
    const r = read("订单详情", "藤条筐", s, "吊牌价", "90 元", "折扣 14 元");
    expect(r.purchasePriceCents).toBeNull();
    expect(r.evidence?.paidCents).toBeUndefined();
    expect(r.evidence?.arithmeticVerified).toBe(false);
  },
);
const settlement = [
  ["原价", "运费", "优惠"],
  ["108", "9", "-13"],
];
const reversal = [
  ["原付", "退款", "净额"],
  ["102", "15", "87"],
];
const perms = [
  [0, 1, 2],
  [1, 2, 0],
  [2, 1, 0],
  [0, 2, 1],
];
function variant(table: string[][], perm: number[], invert: boolean) {
  const a = table.map((b) => perm.map((j) => b[j]));
  return invert ? a.reverse() : a;
}
for (const invert of [true, false]) {
  it.each(perms)("band " + invert + " %i/%i/%i", (...perm) => {
    const lines = grid(
      "订单记录",
      "店名 云江",
      "榉木方几",
      "币种 CNY",
      ...variant(settlement, perm, invert),
      "实付 104 元",
    );
    for (const factor of [1, 0.65]) {
      const r = project(
        lines
          .map(({ text, box: b }, i) => ({
            text,
            box: {
              x: 0.013 + factor * b.x + (i % 2) * 0.008,
              y: 0.04 + factor * b.y,
              width: b.width * factor,
              height: b.height * factor,
            },
          }))
          .reverse(),
      );
      expect(r).toMatchObject({
        name: "榉木方几",
        storeName: "云江",
        purchasePriceCents: 10400,
        evidence: {
          originalCents: 10800,
          shippingCents: 900,
          discountCents: 1300,
          arithmeticVerified: true,
        },
      });
      expect(r.evidence?.sourceBoxes.length).toBeGreaterThanOrEqual(7);
    }
  });
  it.each(perms)("refund band " + invert + " %i/%i/%i", (...perm) => {
    const r = read("订单记录", "币种 CNY", ...variant(reversal, perm, invert));
    expect(r).toMatchObject({
      purchasePriceCents: null,
      evidence: {
        paymentStatus: "partial_refund",
        originalPaidCents: 10200,
        refundCents: 1500,
        netCents: 8700,
      },
    });
  });
  it.each(headers)("vertical " + invert + " %s", (header) => {
    const rows = ["实付金额", "HK$ 58.00"];
    const r = read(header, ...(invert ? rows.reverse() : rows));
    expect(r).toMatchObject({
      purchasePriceCents: 5800,
      priceCurrency: "HKD",
      evidence: { paidCents: 5800 },
    });
  });
}
it("unrelated rows in the other column do not break vertical binding", () => {
  const lines = grid(
    "订单记录",
    ["店铺 山河", "原价"],
    ["折叠灯", ""],
    ["", "93 元"],
    ["规格 白色", "优惠"],
    ["", "11 元"],
    ["", "实付"],
    ["", "82 元"],
  );
  lines[4].box.y -= 0.065;
  const r = project(lines);
  expect(r).toMatchObject({
    storeName: "山河",
    name: "折叠灯",
    purchasePriceCents: 8200,
    evidence: {
      originalCents: 9300,
      discountCents: 1100,
      arithmeticVerified: true,
    },
  });
});
it("adjacent vertical amounts do not leak into a title in the other panel", () => {
  const r = read(
    "订单记录",
    ["店铺 素锦", "港币"],
    ["双层笔筒", "实付"],
    ["型号 小号", "HK$ 29"],
    ["下单日期 2026-05-01", "标价"],
    ["", "HK$ 34"],
    ["", "优惠 HK$5"],
  );
  expect(r).toMatchObject({
    storeName: "素锦",
    name: "双层笔筒",
    purchasePriceCents: 2900,
    priceCurrency: "HKD",
    evidence: { arithmeticVerified: true },
  });
});
it.each([
  "交易完成 款项已由对方签收",
  "支付成功 电子凭单已生成",
  "付款成功（免密）",
  "交易状态:已完成 · 已同步",
  "支付结果 已支付 本笔交易已确认",
])("terminal suffix %s", (s) => {
  const r = read("电子小票", "收款方 小洲", s, "总计 16 元");
  expect(r).toMatchObject({
    name: "小洲",
    purchasePriceCents: 1600,
    evidence: { paymentStatus: "paid" },
  });
});
it.each([
  "未支付成功",
  "不支付成功",
  "若支付成功",
  "支付成功后发货",
  "支付完成即可领取",
  "支付成功帮助",
  "支付成功示例",
  "交易完成说明",
  "还未交易完成",
  "待付款成功",
  "付款成功 后方可取货",
  "支付成功？",
])("nonfact %s", (s) => {
  const r = read("订单信息", "旅行壶", s, "合计 36 元");
  expect(r.purchasePriceCents).toBeNull();
  expect(r.evidence?.paidCents).toBeUndefined();
});
it.each(["支付成功 66 元", "付款成功 66 元"])(
  "refund veto after %s still retains paid evidence",
  (key) => {
    expect(read("订单记录", key, "退款已到账 6 元")).toMatchObject({
      purchasePriceCents: null,
      evidence: { originalPaidCents: 6600, refundCents: 600, netCents: 6000 },
    });
  },
);
it("field boxes cannot be used as merchant or title", () => {
  const r = read(
    "订单记录",
    "标价",
    "88 元",
    "实付金额",
    "82 元",
    "优惠 6 元",
    "币种",
    "人民币",
    "下单日期",
    "2026-03-09",
  );
  expect(r).toMatchObject({
    name: null,
    storeName: null,
    purchasePriceCents: 8200,
    purchaseDate: "2026-03-09",
  });
});
it.each(["账单详情", "交易成功", "订单记录", "支付凭证"])(
  "product evidence wins over %s",
  (h) => {
    const r = read(
      h,
      "店名 鹤望",
      "商品名称 实木方凳",
      "配送明细",
      "支付成功 19 元",
    );
    expect(r).toMatchObject({
      name: "实木方凳",
      storeName: "鹤望",
      purchasePriceCents: 1900,
    });
    expect(r.itemKind).not.toBe("instant");
  },
);
it("separate merchant on a payment receipt", () => {
  const r = read("付款回单", "交易日期 2026-06-03", "松庭", "支付成功 33 元");
  expect(r).toMatchObject({
    name: "松庭",
    storeName: "松庭",
    itemKind: "instant",
    purchasePriceCents: 3300,
  });
});
it("one observed amount cannot satisfy two separate labels", () => {
  const r = read(
    "订单记录",
    ["原价", "运费", "优惠"],
    ["80 元", "", "8 元"],
    "实付 72 元",
  );
  expect(r.evidence?.shippingCents).toBeUndefined();
  expect(r.evidence).toMatchObject({ originalCents: 8000, discountCents: 800 });
});
it("unavailable role cannot steal an adjacent column's price", () => {
  const r = read("订单记录", ["实付", "原价"], ["", "87 元"]);
  expect(r.purchasePriceCents).toBeNull();
  expect(r.evidence?.originalCents).toBe(8700);
});
it("selects a primary current price without inventing a basket from a second quote", () => {
  const r = read(
    "商品详情",
    "玲珑杯",
    "现价 HK$ 39",
    "会员活动",
    "到手价 HK$ 35",
  );
  expect(screenshotPrice(r, "HKD")).toBe(3900);
  expect(r.candidates).toBeUndefined();
});
it("a completion heading above the price does not steal a reverse-bound list price", () => {
  const r = read("订单信息", "支付成功", "81 元", "原价", "优惠 9 元");
  expect(r.purchasePriceCents).toBeNull();
  expect(r.evidence?.originalCents).toBe(8100);
});
it("independent columns can face in opposite directions", () => {
  const r = read(
    "订单信息",
    ["原价", "7 元"],
    ["90 元", "运费"],
    "优惠 2 元",
    "实付 95 元",
  );
  expect(r.evidence).toMatchObject({
    originalCents: 9000,
    shippingCents: 700,
    arithmeticVerified: true,
  });
});
it("a labelled item outranks unsupported rows and generic payment headings", () => {
  const r = read(
    "支付凭证",
    "现场服务",
    "店铺 虚构峡谷",
    "商品名称 小圆桌",
    "交易完成 已签收",
    "实付 7 元",
  );
  expect(r).toMatchObject({
    name: "小圆桌",
    storeName: "虚构峡谷",
    purchasePriceCents: 700,
  });
  expect(r.itemKind).not.toBe("instant");
});
it("does not promote a disconnected side panel to an order heading", () => {
  const r = read(
    "订单信息",
    ["", "温馨提示"],
    ["折叠风扇", ""],
    ["规格 小号", ""],
    "实付 27 元",
  );
  expect(r.name).toBe("折叠风扇");
  expect(r.storeName).toBeNull();
});
it("withholds unanchored side text when neither column owns the item", () => {
  const r = read(
    "订单记录",
    ["服务指南甲", "温馨提示乙"],
    "交易完成",
    "实付 27 元",
  );
  expect(r.name).toBeNull();
  expect(r.storeName).toBeNull();
});
it("preserves an independently supported product with a receipt link", () => {
  const r = read(
    "交易成功",
    "店名 柳间",
    "编织竹帘",
    "规格 中号",
    "实付 57 元",
    "账单详情",
  );
  expect(r).toMatchObject({ name: "编织竹帘", storeName: "柳间" });
  expect(r.itemKind).not.toBe("instant");
});
it("a safe merchant field remains usable below a masked identifier", () => {
  const r = read(
    "电子小票",
    "订单编号 10000000000",
    "门店: 云下",
    "付款成功 已生成回单",
    "总计 CNY 18",
  );
  expect(r).toMatchObject({
    storeName: "云下",
    name: "云下",
    purchasePriceCents: 1800,
    priceCurrency: "CNY",
  });
});
it("isolates an explicit business identity on a redacted receipt even without a value", () => {
  const r = read(
    "电子小票",
    "商户名称: 柠叶",
    "银行卡尾号 0000",
    "支付成功 已归档",
  );
  expect(r.storeName).toBe("柠叶");
  expect(r.purchasePriceCents).toBeNull();
});
it("a receipt and its public projection agree on arithmetic conflicts", async () => {
  const { parsePayment } = await import("../../src/services/payment");
  const lines = grid(
    "电子小票",
    "门店: 云下",
    "原价 27 元",
    "优惠 7 元",
    "支付成功 27 元",
  );
  for (const r of [project(lines), parsePayment(lines, new Set()).result]) {
    expect(r?.purchasePriceCents).toBeNull();
    expect(r?.evidence?.arithmeticVerified).toBe(false);
  }
});
it.each([
  "若付款成功 36 元",
  "交易状态 未支付成功 36 元",
  "支付成功后发货 36 元",
  "支付成功即可领取 36 元",
  "如何支付成功 36 元",
])("not proof even with a number %s", (s) => {
  const r = read("订单记录", s, "合计 36 元");
  expect(r.purchasePriceCents).toBeNull();
  expect(r.evidence?.paidCents).toBeUndefined();
});
it("leaves two unsupported and equally placed headings unresolved", () => {
  const r = read("订单记录", ["春潮", "远港"], "已完成", "支付成功 32 元");
  expect(r.name).toBeNull();
  expect(r.storeName).toBeNull();
});
it("keeps adjacent explicit prices and their original columns disjoint", () => {
  const r = read(
    "订单详情",
    ["原价", "111 元", "优惠", "4 元"],
    ["配送费", "8 元", "支付成功", "115 元"],
  );
  expect(r.evidence).toMatchObject({
    originalCents: 11100,
    shippingCents: 800,
    discountCents: 400,
    paidCents: 11500,
    arithmeticVerified: true,
  });
});
it.each([
  "交易状态:尚未支付成功 14 元",
  "能否付款成功 14 元",
  "状态:不支付成功 14 元",
  "领取条件 支付成功 14 元",
  "须先付款成功 14 元",
])("an embedded event is not a settlement %s", (s) => {
  const r = read("订单详情", s, "合计 14 元");
  expect(r.purchasePriceCents).toBeNull();
  expect(r.evidence?.paidCents).toBeUndefined();
});
it("a repeated field must agree with the chosen charge before using a total", () => {
  const r = read(
    "交易成功",
    "原价 99 元",
    "优惠 15 元",
    "付款成功 99 元",
    "实付 84 元",
  );
  expect(r.purchasePriceCents).toBeNull();
  expect(r.evidence?.paidCents).toBeUndefined();
});
it("a receipt link below an itemized order cannot replace its two items with a merchant", () => {
  const r = read(
    "支付成功",
    "商户 静园",
    ["原木立架", "29 元"],
    ["双层吊篮", "34 元"],
    "合计已付 63 元",
    "账单详情",
  );
  expect(r.reviewReason).toBe("products");
  expect(r.candidates?.map((c) => c.name)).toEqual(["原木立架", "双层吊篮"]);
  expect(r.orderTotalCents).toBe(6300);
  expect(r.purchasePriceCents).toBeNull();
});
it("a fallback heading cannot override a structured product below a masked contact", () => {
  const r = read(
    "订单记录",
    "收货人 甲乙",
    "店铺 云海",
    "商品名: 漆碗",
    ["原价", "运费", "优惠"],
    ["100", "8", "-5"],
    "支付成功 103 元",
  );
  expect(r).toMatchObject({
    storeName: "云海",
    name: "漆碗",
    purchasePriceCents: 10300,
    evidence: {
      originalCents: 10000,
      shippingCents: 800,
      discountCents: 500,
      arithmeticVerified: true,
    },
  });
  expect(JSON.stringify(r)).not.toContain("甲乙");
});
it("a priced product slot survives a transaction header and receipt footer", () => {
  const r = read(
    "交易完成",
    "商户名称 栖霞",
    ["雨披", "45 元"],
    "实付 45 元",
    "账单详情",
  );
  expect(r).toMatchObject({
    storeName: "栖霞",
    name: "雨披",
    purchasePriceCents: 4500,
  });
  expect(r.itemKind).not.toBe("instant");
});
it("a vertically bound completion amount outranks an unsigned total", () => {
  const r = read(
    "订单记录",
    "支付成功",
    "34 元",
    "合计 39 元",
    "原价 39 元",
    "优惠 5 元",
  );
  expect(r).toMatchObject({
    purchasePriceCents: 3400,
    evidence: { paidCents: 3400, arithmeticVerified: true },
  });
});
