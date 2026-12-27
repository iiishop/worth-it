import { it, expect } from "vitest";
import {
  parseOrderScreenshot as parse,
  parseHoldingScreenshot as holdings,
} from "../../src/services/orderScreenshotParser";
import { screenshotPrice } from "../../src/services/screenshotPrice";

type Row = string | string[];
function frame(data: Row[], scale = 1) {
  const lines = data.flatMap((r, i) => {
    const parts = typeof r === "string" ? [r] : r;
    return parts.map((text, j) => ({
      text,
      box: {
        x: 0.04 + (scale * j * 0.92) / parts.length,
        y: 0.03 + i * 0.08 * scale,
        width: (0.7 * scale) / parts.length,
        height: 0.034 * scale,
      },
    }));
  });
  return { lines: lines.reverse(), imageWidth: 1100, imageHeight: 1720 };
}
const seller = "澄溪陶社",
  piece = "云纹茶盏",
  day = "2026-06-21";
const order = (...rows: Row[]) => parse(frame(rows));
for (const scale of [1, 0.63]) {
  const read = (...rows: Row[]) => parse(frame(rows, scale));
  it.each(["订单记录", "交易成功", "交易完成", "购物清单", ""])(
    "keeps the purchased item under %s at " + scale,
    (h) => {
      expect(
        read(
          h,
          "商户名称 " + seller,
          piece,
          "支付成功",
          "实付 53 元",
          "下单日期 " + day,
        ),
      ).toMatchObject({
        storeName: seller,
        name: piece,
        purchasePriceCents: 5300,
      });
    },
  );
  it("separates modifiers from a delivery charge " + scale, () => {
    const r = read(
      "商家 " + seller,
      "物流费 3 元",
      piece,
      "月白款",
      "交易完成",
      "实际支付人民币",
      "53.00",
      ["抵用", "原价"],
      ["-20", "70"],
    );
    expect(
      [r.name, r.skuSpec].filter(Boolean).join("").replace(/\s/g, ""),
    ).toBe(piece + "月白款");
    expect(r).toMatchObject({
      priceCurrency: "CNY",
      purchasePriceCents: 5300,
      evidence: {
        paymentStatus: "paid",
        arithmeticVerified: true,
        discountCents: 2000,
        shippingCents: 300,
      },
    });
  });
  it(
    "contextual header and value to the right of a detail key " + scale,
    () => {
      const r = read(
        [seller, "交易回执"],
        ["明细", piece],
        ["标示价格", "70 元"],
        ["优惠", "17 元"],
        "已付款 53 元",
      );
      expect(r).toMatchObject({
        name: piece,
        storeName: seller,
        purchasePriceCents: 5300,
        evidence: { originalCents: 7000, arithmeticVerified: true },
      });
    },
  );
  it.each([53, 54])("checks column totals for %i at " + scale, (total) => {
    const r = read(
      "购物清单",
      seller + "    " + day,
      "交易成功",
      ["棉线", "棉布"],
      ["单件实付", "单件实付"],
      ["31 元", "22 元"],
      "总计已付 " + total + " 元",
    );
    expect(r).toMatchObject({
      storeName: seller,
      purchaseDate: day,
      priceCurrency: "CNY",
      purchasePriceCents: null,
      orderTotalCents: total * 100,
      evidence: { paymentStatus: "paid" },
    });
    expect(r.candidates?.map((c) => [c.name, c.purchasePriceCents])).toEqual([
      ["棉线", total === 53 ? 3100 : null],
      ["棉布", total === 53 ? 2200 : null],
    ]);
  });
  it.each([true, false])(
    "dates belong to their events regardless of sort %s " + scale,
    (reverse) => {
      const events = [day + " 原支付 70 元", "2026-07-01 部分退款 17 元"];
      const r = read(
        "交易记录",
        piece + "   " + seller,
        ...(reverse ? events.reverse() : events),
        "最终支出 53 元",
      );
      expect(r).toMatchObject({
        name: piece,
        storeName: seller,
        purchaseDate: day,
        priceCurrency: "CNY",
        purchasePriceCents: null,
        evidence: {
          paymentStatus: "partial_refund",
          originalPaidCents: 7000,
          refundCents: 1700,
          netCents: 5300,
        },
      });
    },
  );
  it(
    "projects a paid itemized receipt rather than allocating its rows " + scale,
    () => {
      const r = read(
        seller,
        ["品名", "金额", "数量"],
        ["糖包", "20", "2"],
        ["米糕", "45", "3"],
        ["合计", "65"],
        ["优惠", "12"],
        ["实收", "53 元"],
        "交易日期 " + day,
      );
      expect(r).toMatchObject({
        name: seller,
        storeName: seller,
        itemKind: "instant",
        purchasePriceCents: 5300,
        evidence: { originalCents: 6500, arithmeticVerified: true },
      });
    },
  );
  it(
    "extracts an additive expression without losing the header merchant " +
      scale,
    () => {
      const r = read(
        ["已送达", seller],
        "付款日期 " + day,
        "餐品 60 + 配送 5",
        "已减 12 元",
        "付款成功 53 元",
      );
      expect(r).toMatchObject({
        name: seller,
        storeName: seller,
        purchasePriceCents: 5300,
        evidence: {
          originalCents: 6000,
          shippingCents: 500,
          arithmeticVerified: true,
        },
      });
    },
  );
  it.each([true, false])(
    "inverted merchant and payment columns %s " + scale,
    (reverse) => {
      const rows = [
        [seller, "53 元"],
        ["收款门店", "付款金额"],
      ].map((c) => (reverse ? c.reverse() : c));
      const r = read("支付凭证", ...rows, "已付款", "余额 888 元");
      expect(r).toMatchObject({
        name: seller,
        storeName: seller,
        purchasePriceCents: 5300,
      });
    },
  );
  it.each(["证券", "标的", "基金", "股票"])(
    "inherits issuer above symbol for %s " + scale,
    (label) => {
      const r = holdings(
        frame(
          [
            "持仓明细",
            ["均价", label, "份额", "市值"],
            ["涨跌幅", "代码", "可用", "现价"],
            ["8.5", "晨露纸业", "30", "300"],
            ["1%", "600731", "25", "10"],
          ],
          scale,
        ),
      );
      expect(r[0]).toMatchObject({
        symbol: "600731",
        name: "晨露纸业",
        shares: "30",
        marketValue: "300",
        avgCost: "8.5",
      });
    },
  );
  it.each(["项目", "指标"])(
    "binds transposed names from %s " + scale,
    (key) => {
      const rows = [
        [key, "暮光光学", "晨露纸业"],
        ["成本价", "12.3", "8.5"],
        ["市值", "260", "300"],
        ["证券代码", "600732", "600731"],
        ["份额", "20", "30"],
      ];
      expect(holdings(frame(rows, scale))).toMatchObject([
        { symbol: "600732", name: "暮光光学", avgCost: "12.3" },
        { symbol: "600731", name: "晨露纸业", avgCost: "8.5" },
      ]);
    },
  );
  it("keeps independently labelled properties within a card " + scale, () => {
    const r = holdings(
      frame(
        [
          "持仓明细",
          "600731 晨露纸业",
          ["持有 30 股", "参考市值 300"],
          "每股成本 8.5",
          "600732 暮光光学",
          ["持仓市值 260", "持有 20 股"],
          "现价 13",
        ],
        scale,
      ),
    );
    expect(r[0]).toMatchObject({
      symbol: "600731",
      shares: "30",
      marketValue: "300",
      avgCost: "8.5",
    });
    expect(r[1].avgCost).toBeUndefined();
  });
  it("keeps parallel quotes priced without a selected product " + scale, () => {
    const r = read(
      "报价",
      ["橡木架", "橡木架组合"],
      ["当前售价", "当前售价"],
      ["GBP 20", "GBP 75"],
    );
    expect(r.purchasePriceCents).toBeNull();
    expect(r.candidates).toMatchObject([
      { name: "橡木架", priceCurrency: "GBP", purchasePriceCents: 2000 },
      { name: "橡木架组合", priceCurrency: "GBP", purchasePriceCents: 7500 },
    ]);
    expect(JSON.stringify(r)).not.toContain("unallocated");
  });
}
it.each(["全称", "名称"])(
  "a glued merchant %s remains separate from its label",
  (k) => {
    expect(
      order("消费凭证", "付款成功 53 元", "商户" + k + seller),
    ).toMatchObject({ name: seller, storeName: seller });
  },
);
it.each(["", "◇", "円"])("never borrows a damaged debit unit %s", (u) => {
  const r = order(
    "购物回单",
    "付款成功",
    "920" + u,
    ["定价", "990 円"],
    ["优惠", "70 円"],
  );
  expect(screenshotPrice(r, "JPY")).toBe(u === "円" ? 920 : null);
});
it.each(["◇", "円"])(
  "a current quote does not inherit a historical unit %s",
  (u) => {
    const r = order(
      "价格比较",
      piece,
      "920" + u,
      "当前售价",
      "历史最低 810 円",
    );
    expect(screenshotPrice(r, "JPY")).toBe(u === "円" ? 920 : null);
  },
);
it("keeps completion and currency through a redaction", () => {
  const r = order("消费凭证", "交易完成", "实付 USD ▪▪▪", "收货人 合成丙");
  expect(r).toMatchObject({
    priceCurrency: "USD",
    purchasePriceCents: null,
    evidence: { paymentStatus: "paid" },
  });
  expect(r.evidence?.paidCents).toBeUndefined();
});
it("a redacted full refund has a merchant and an explicit unit", () => {
  const r = order(seller, "全额退款成功 USD 56", "原付已遮挡", "联系人 合成丙");
  expect(r).toMatchObject({
    storeName: seller,
    priceCurrency: "USD",
    purchasePriceCents: null,
    evidence: { paymentStatus: "refunded", refundCents: 5600 },
  });
});
it("a merchant beside an account row remains distinct from the account", () => {
  const r = order(
    "消费凭证",
    seller,
    "交易日期 " + day,
    "已付 53 元",
    "账户 TEST123",
  );
  expect(r).toMatchObject({ storeName: seller, name: seller });
  expect(JSON.stringify(r)).not.toContain("TEST123");
});
it("does not infer merchant from an inverted contact or expose it", () => {
  const r = order(
    "付款凭证",
    ["联系人 合成丙", "53 元"],
    ["收款商户", "支付金额"],
    "交易成功",
  );
  expect(JSON.stringify(r)).not.toContain("合成丙");
});
it("keeps independent quotes separate even when the numbers precede the labels", () => {
  const r = order(
    "销售报价",
    ["松木盒", "松木盒组合"],
    ["EUR 30", "USD 50"],
    ["当前售价", "当前售价"],
  );
  expect(r.purchasePriceCents).toBeNull();
  expect(
    r.candidates?.map((x) => [x.name, x.priceCurrency, x.purchasePriceCents]),
  ).toEqual([
    ["松木盒", "EUR", 3000],
    ["松木盒组合", "USD", 5000],
  ]);
});
it("an unreadable offer does not select its legible neighbour", () => {
  const r = order(
    "销售报价",
    ["松木盒", "松木盒组合"],
    ["当前售价", "当前售价"],
    ["30◇", "USD 50"],
  );
  expect(r.purchasePriceCents).toBeNull();
  expect(r.candidates?.map((c) => [c.name, c.purchasePriceCents])).toEqual([
    ["松木盒", null],
    ["松木盒组合", 5000],
  ]);
});
it("preserves payment metadata without reusing another unit", () => {
  const r = order("交易完成", "币种 GBP", "实际支付 ▪▪▪", "原价 42 元");
  expect(r).toMatchObject({
    priceCurrency: "GBP",
    purchasePriceCents: null,
    evidence: { paymentStatus: "paid" },
  });
  expect(r.evidence?.sourceBoxes.some((b) => b.y === 0.19)).toBe(true);
});
it("rejects an event with a mismatching reported net", () => {
  const r = order(
    day + " 原支付 70 元",
    "2026-07-01 退款成功 12 元",
    "最终支出 60 元",
  );
  expect(r.purchasePriceCents).toBeNull();
  expect(r.evidence?.netCents).toBeUndefined();
});
it("does not restore a hidden name from a transposed identity row", () => {
  const r = holdings(
    frame([
      ["项目", "开户人测试乙", "晨露纸业"],
      ["持有数量", "10", "30"],
      ["证券代码", "600732", "600731"],
      ["成本价", "9", "8.5"],
    ]),
  );
  expect(JSON.stringify(r)).not.toContain("测试乙");
  expect(r.find((i) => i.symbol === "600732")?.shares).toBe("10");
});
it("a contact name between columns is never an inverted business value", () => {
  const r = order(
    "收件人",
    ["合成丙", "13 元"],
    ["收款商户", "付款金额"],
    "交易完成",
  );
  expect(JSON.stringify(r)).not.toContain("合成丙");
});
it("a standalone anonymous voucher still uses the merchant", () => {
  const r = order("付款凭证", "商户名称 " + seller, "交易完成", "实付 57 元");
  expect(r).toMatchObject({
    name: seller,
    storeName: seller,
    itemKind: "instant",
    purchasePriceCents: 5700,
  });
});
it("a sales grid on a genuine order with quantities stays a basket", () => {
  const r = order(
    "订单详情",
    ["品名", "数量", "金额"],
    ["松木盒", "1", "30"],
    ["松木架", "1", "70"],
    "合计已付 100 元",
  );
  expect(r.purchasePriceCents).toBeNull();
  expect(r.reviewReason).toBe("products");
});
it("keeps the two identities on separate boxes in the original purchase event", () => {
  const r = order(
    "交易记录",
    [piece, seller],
    day + " 原支付 70 元",
    "2026-07-01 退回成功 12 元",
    "净支出 58 元",
  );
  expect(r).toMatchObject({
    name: piece,
    storeName: seller,
    purchaseDate: day,
    purchasePriceCents: null,
    evidence: { netCents: 5800 },
  });
});
it("a split merchant and date keep their ownership over the following items", () => {
  const r = order(
    "购物清单",
    [seller, day],
    "交易完成",
    ["纱巾", "手帕"],
    ["单件已付", "单件已付"],
    ["31 元", "22 元"],
    "合计已付 53 元",
  );
  expect(r).toMatchObject({
    storeName: seller,
    purchaseDate: day,
    priceCurrency: "CNY",
    orderTotalCents: 5300,
  });
});
it("aligns a non-metric corner and a fragmented issuer by column", () => {
  const data = frame([
    ["比较项", "暮光", "晨露纸业"],
    ["持仓数量", "20", "30"],
    ["证券代码", "600732", "600731"],
    ["成本价", "12.3", "8.5"],
  ]);
  const left = data.lines.find((r) => r.text === "暮光")!;
  left.box.width /= 2;
  data.lines.push({
    text: "光学",
    box: { ...left.box, x: left.box.x + left.box.width },
  });
  const result = holdings(data);
  expect(result[0].name?.replace(/\s/g, "")).toBe("暮光光学");
  expect(result[1].name).toBe("晨露纸业");
});
it("does not inherit a comparison header from a masked owner section", () => {
  const r = holdings(
    frame([
      "开户人",
      ["比较项", "合成丙", "合成丁"],
      ["持有数量", "20", "30"],
      ["证券代码", "600732", "600731"],
      ["成本价", "12.3", "8.5"],
    ]),
  );
  expect(JSON.stringify(r)).not.toMatch(/合成丙|合成丁/);
});
it("a charge in the completion cell still belongs to the purchased object", () => {
  expect(
    order(
      "交易完成",
      "商户名称 " + seller,
      piece,
      "付款成功 53 元",
      "下单时间 " + day,
    ),
  ).toMatchObject({ storeName: seller, name: piece, purchasePriceCents: 5300 });
});
it("keeps a detail key out of the identity pair on an after-sales event", () => {
  expect(
    order(
      "售后记录",
      ["明细", piece],
      day + " 原支付 70 元",
      "2026-07-01 退回成功 12 元",
      "净支出 58 元",
    ),
  ).toMatchObject({ name: piece, storeName: null, purchasePriceCents: null });
});
