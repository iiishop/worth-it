import { it, expect } from "vitest";
import { parseOrderScreenshot as parse } from "../../src/services/orderScreenshotParser";
import { screenshotPrice } from "../../src/services/screenshotPrice";

const shop = "崖间工房",
  product = "浮雕笔架",
  kit = product + "套装";
type Band = string | string[];
function frame(...bands: Band[]) {
  return {
    imageWidth: 960,
    imageHeight: 1600,
    lines: bands
      .flatMap((row, i) => {
        const cells = typeof row === "string" ? [row] : row;
        return cells.map((text, j) => ({
          text,
          box: {
            x: 0.07 + (0.87 * j) / cells.length,
            y: 0.04 + i * 0.071,
            width: 0.73 / cells.length,
            height: 0.029,
          },
        }));
      })
      .reverse(),
  };
}
it.each(["霜蓝", "亚麻", "XL", "小号", "藤编款"])(
  "binds a subordinate option %s in a shipping order",
  (option) => {
    const r = parse(
      frame(
        "订单记录",
        "商家 " + shop,
        product,
        option,
        "配送费 2 元",
        "实收 37 元",
      ),
    );
    expect(r).toMatchObject({
      storeName: shop,
      name: product,
      skuSpec: option,
    });
  },
);
it("keeps the merchant as the name on a plain receipt", () => {
  expect(
    parse(frame("消费凭证", "收款商户 " + shop, "支付成功 37 元")),
  ).toMatchObject({ name: shop, storeName: shop, itemKind: "instant" });
});
it.each(["交易收据", "付款凭证", "电子单据", "结算回单"])(
  "separates %s from the merchant in split and joined headers",
  (label) => {
    for (const header of [[label, shop], shop + "    " + label]) {
      expect(
        parse(
          frame(header, ["明细", product], "实付 37 元", "交易日期 2026-05-01"),
        ),
      ).toMatchObject({ name: product, storeName: shop });
    }
  },
);
it.each(["已部分退还", "已经全额退款", "累计已退款", "已 实际 退费"])(
  "preserves dated events and both owners for %s",
  (event) => {
    const refunded = event.includes("全额") ? 86 : 14;
    for (const joined of [true, false]) {
      const r = parse(
        frame(
          "交易记录",
          joined ? product + "   " + shop : [product, shop],
          "2026-05-01 原付 86 元",
          joined
            ? "2026-05-07 " + event + " " + refunded + " 元"
            : ["2026-05-07", event, refunded + " 元"],
          "最终支出 " + (86 - refunded) + " 元",
        ),
      );
      expect(r).toMatchObject({
        name: product,
        storeName: shop,
        purchaseDate: "2026-05-01",
        purchasePriceCents: null,
        evidence: {
          originalPaidCents: 8600,
          refundCents: refunded * 100,
          netCents: (86 - refunded) * 100,
        },
      });
    }
  },
);
it.each(["费用项目", "消费明细", "项目名称", "服务内容"])(
  "uses the table schema and collected payment for %s",
  (label) => {
    for (const split of [true, false]) {
      const rows = [
        ["金额", label, "数量"],
        ["32", "粗陶碟", "2"],
        ["23", "小方盘", "1"],
      ].map((row) => (split ? row : row.join("｜")));
      const r = parse(
        frame(shop, ...rows, "合计 55 元", "优惠 6 元", "实收 49 元"),
      );
      expect(r).toMatchObject({
        storeName: shop,
        name: shop,
        itemKind: "instant",
        purchasePriceCents: 4900,
        evidence: {
          originalCents: 5500,
          paymentStatus: "paid",
          arithmeticVerified: true,
        },
      });
    }
  },
);
function offers(
  names = [product, kit],
  prices = ["27 元", "62 元"],
  ...units: string[]
) {
  return frame(...units, names, ["当前价", "当前价"], prices);
}
for (const reversed of [false, true]) {
  it.each([product, kit])(
    "matches only the whole target %s, reversed=" + reversed,
    (targetName) => {
      const names = reversed ? [kit, product] : [product, kit];
      const input = offers(names, reversed ? ["62 元", "27 元"] : undefined);
      const r = parse(input, { targetName });
      expect(r).toMatchObject({
        selectedCandidateIndex: names.indexOf(targetName),
        name: targetName,
        purchasePriceCents: targetName === kit ? 6200 : 2700,
        priceCurrency: "CNY",
        reviewReason: null,
      });
      expect(r.candidates).toEqual(parse(input).candidates);
      expect(r.fieldReviews).toBeUndefined();
      expect(screenshotPrice(r, "USD")).toBeNull();
    },
  );
}
it("normalizes width, case and spacing without deleting punctuation", () => {
  const r = parse(offers([product, "Leaf   M-2"]), {
    targetName: " ＬＥＡＦ M-2 ",
  });
  expect(r.selectedCandidateIndex).toBe(1);
});
it.each([
  ["no target", offers(), undefined],
  ["blank", offers(), "  "],
  ["substring", offers(), "笔架"],
  ["punctuation", offers([product, "Leaf M-2"]), "Leaf M2"],
  ["duplicate", offers([kit, kit]), kit],
  ["same price", offers([kit, kit], ["62 元", "62 元"]), kit],
  ["normalized duplicate", offers(["Leaf M", "Leaf Ｍ"]), "leaf m"],
  ["ambiguous symbol", offers(undefined, ["27 元", "¥62"]), kit],
  ["conflicting unit", offers(undefined, ["27 元", "USD 62 元"]), kit],
  [
    "conflicting declaration",
    offers(undefined, ["27 元", "62 元"], "币种 USD"),
    kit,
  ],
  [
    "contradictory declarations",
    offers(undefined, ["27 元", "62 元"], "币种 USD", "币种 CNY"),
    kit,
  ],
] as const)(
  "keeps options but makes no selection for %s",
  (_, input, targetName) => {
    const r = parse(input, { targetName });
    expect(r.name).toBeNull();
    expect(r.purchasePriceCents).toBeNull();
    expect(r.priceCurrency).toBeUndefined();
    expect(r.selectedCandidateIndex).toBeUndefined();
    expect(r.candidates).toHaveLength(2);
  },
);
it("does not preselect a basket line even when totals agree", () => {
  const r = parse(
    frame(
      [product, kit],
      ["单件实付", "单件实付"],
      ["27 元", "62 元"],
      "合计已付 89 元",
    ),
    { targetName: kit },
  );
  expect(r.candidates).toHaveLength(2);
  expect(r.selectedCandidateIndex).toBeUndefined();
  expect(r.purchasePriceCents).toBeNull();
});
it("checks every offer panel for duplicate names before preview", () => {
  const r = parse(
    frame(
      [product, kit],
      ["当前价", "当前价"],
      ["25 元", "62 元"],
      [product, "细口瓶"],
      ["当前价", "当前价"],
      ["32 元", "59 元"],
    ),
    { targetName: product },
  );
  expect(r.selectedCandidateIndex).toBeUndefined();
  expect(r.purchasePriceCents).toBeNull();
  expect(r.candidates?.map((c) => c.name)).toEqual([
    product,
    kit,
    product,
    "细口瓶",
  ]);
});
it("does not pick between two current amounts for the same column", () => {
  const r = parse(
    frame(
      [product, kit],
      ["当前价", "当前价"],
      ["25 元", "62 元"],
      ["当前价", "当前价"],
      ["32 元", "59 元"],
    ),
    { targetName: product },
  );
  expect(r.selectedCandidateIndex).toBeUndefined();
  expect(r.purchasePriceCents).toBeNull();
});
it("keeps the item from a joined detail key and value", () => {
  expect(
    parse(frame([shop, "消费收据"], "明细   " + product, "实付 37 元")),
  ).toMatchObject({ name: product, storeName: shop });
});
it.each(["材质:陶瓷", "规格:轻量", "尺码:XL", "颜色:橄榄"])(
  "preserves explicit option %s",
  (opt) => {
    const r = parse(
      frame("商家 " + shop, product, opt, "配送费 2 元", "实收 37 元"),
    );
    expect(r.name).toBe(product);
    expect(r.skuSpec).toContain(opt.split(":")[1]);
  },
);
it("does not require an option to be shorter than a short title", () => {
  const r = parse(
    frame("商家 " + shop, "衣架", "原木", "配送费 2 元", "实收 37 元"),
  );
  expect(r).toMatchObject({ name: "衣架", skuSpec: "原木" });
});
it.each([true, false])(
  "keeps a completed return separate from its purchase, split=%s",
  (split) => {
    const refund = ["2026-05-07", "已完成", "部分退回", "14 元"];
    const r = parse(
      frame(
        "交易记录",
        [product, shop],
        "2026-05-01 原付 86 元",
        split ? refund : refund.join(" "),
        "最终支出 72 元",
      ),
    );
    expect(r).toMatchObject({
      name: product,
      storeName: shop,
      purchaseDate: "2026-05-01",
      purchasePriceCents: null,
      evidence: { refundCents: 1400, netCents: 7200 },
    });
  },
);
it("keeps a tightly spaced size when it cannot be a title continuation", () => {
  const input = frame(
    "商户 " + shop,
    product,
    "M",
    "配送费 2 元",
    "实收 37 元",
  );
  for (const line of input.lines) line.box.y *= 0.7;
  expect(parse(input)).toMatchObject({ name: product, skuSpec: "M" });
});
