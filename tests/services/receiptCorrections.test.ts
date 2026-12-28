import { expect, it } from "vitest";
import { parseOrderScreenshot } from "../../src/services/orderScreenshotParser";
import { screenshotPrice } from "../../src/services/screenshotPrice";
import {
  applyScan,
  startDraft,
  validate,
  edit,
  clearScan,
} from "../../src/pages/workflow";

const vendor = "梧叶堂",
  product = "铜制书夹",
  party = "承接单位",
  day = "2026-06-18";
function scan(...rows: string[]) {
  const lines = rows.flatMap((row, i) => {
    const cols = row.split("|");
    return cols.map((text, j) => ({
      text,
      box: {
        x: 0.05 + (0.85 * j) / cols.length,
        y: 0.04 + i * 0.072,
        width: 0.72 / cols.length,
        height: 0.031,
      },
    }));
  });
  return parseOrderScreenshot({
    imageWidth: 978,
    imageHeight: 1560,
    lines: lines.reverse(),
  });
}
for (const freight of ["配送费", "运费", "邮费"]) {
  for (const heading of ["", "交易完成", "购物清单", "订单详情"]) {
    it("keeps goods separate from sellers " + heading + " " + freight, () => {
      for (const options of [[], ["雾银款"]]) {
        const r = scan(
          ...(heading ? [heading] : []),
          vendor,
          product,
          ...options,
          freight + " 6 元",
          "实付 53 元",
        );
        expect(r).toMatchObject({
          name: product,
          storeName: vendor,
          purchasePriceCents: 5300,
        });
        expect(applyScan(startDraft(day), r).kind).toBe("durable");
      }
    });
  }
}
for (const shop of ["玉杓百货", "店铺 玉杓百货"]) {
  it.each([
    ["折叠式", 1.6, null],
    ["带抽屉", 2, null],
    ["绒面 36 码", 1.6, null],
    ["36 码", 1.6, "36 码"],
    ["折叠式", 2.6, "折叠式"],
    ...["加厚款", "中码", "小型", "琥珀色", "双件装", "简版", "大号"].map(
      (tail) => [tail, 1.6, tail] as const,
    ),
  ] as const)(
    "assigns %s at %s line heights under " + shop,
    (tail, gap, spec) => {
      const item = "南枝竹木收纳架";
      const lines = [
        "我的订单",
        shop,
        item,
        tail,
        "配送费 3 元",
        "实付 48 元",
      ].map((text, i) => ({
        text,
        box: {
          x: 0.08,
          y: 0.05 + i * 0.08 + (i === 3 ? gap * 0.04 - 0.08 : 0),
          width: 0.65,
          height: 0.04,
        },
      }));
      for (const order of [lines, [...lines].reverse()]) {
        expect(
          parseOrderScreenshot({
            lines: order,
            imageWidth: 840,
            imageHeight: 1600,
          }),
        ).toMatchObject({
          storeName: "玉杓百货",
          name: spec ? item : item + " " + tail,
          skuSpec: spec,
          purchasePriceCents: 4800,
        });
      }
    },
  );
}
it("retains actual meal receipts and plain payments", () => {
  for (const [r, price] of [
    [scan("外卖", vendor, "主菜 炖豆", "配送费 3 元", "实际支付 29 元"), 2900],
    [scan("付款凭证", "收款商户 " + vendor, "支付金额 29 元"), null],
  ] as const)
    expect(r).toMatchObject({
      name: vendor,
      storeName: vendor,
      itemKind: "instant",
      purchasePriceCents: price,
    });
});
it.each([
  "购货单",
  "购物单",
  "电子单",
  "交易单",
  "消费单",
  "结算单",
  "收款单",
  "付款单",
  "购置凭单",
  "电子确认单",
  "交易凭证",
])("keeps %s out of the merchant slot", (heading) => {
  for (const top of [
    vendor + "|" + heading,
    heading + "|" + vendor,
    vendor + "　" + heading,
  ]) {
    const r = scan(top, "明细|" + product, "付款日期 " + day, "实付 29 元");
    expect(r).toMatchObject({ storeName: vendor, name: product });
  }
});
it.each(["受理联", "归档副本", "对账简版"])(
  "does not consume an unknown heading as a business value %s",
  (heading) => {
    const r = scan(
      vendor + "|" + heading,
      "明细|" + product,
      "交易完成",
      "实付 29 元",
    );
    expect(r.name).toBe(product);
    expect(r.storeName).not.toBe(heading);
  },
);
const line = (left: string, right: string, reverse: boolean) =>
  reverse ? right + "|" + left : left + "|" + right;
it.each([true, false])(
  "uses an amount edge without a known title, mirror %s",
  (reverse) => {
    const r = scan(
      "记账联",
      line(vendor, "53 元", reverse),
      line(party, "支付金额", reverse),
      "余额 87 元",
    );
    expect(r).toMatchObject({
      storeName: vendor,
      name: vendor,
      itemKind: "instant",
      purchasePriceCents: null,
      evidence: { paymentStatus: "unknown" },
    });
  },
);
it.each(["|", "　", "   ", "/"])(
  "binds the business in the payment body %j",
  (gap) => {
    const r = scan(
      "款项登记",
      "付款时间 " + day,
      ...(party + gap + vendor).split("/"),
      "支付金额 53 元",
      "余额 78 元",
    );
    expect(r).toMatchObject({
      storeName: vendor,
      name: vendor,
      purchasePriceCents: 5300,
    });
  },
);
it.each([
  "持有人 合成甲",
  "手机号 1234",
  "账号 ABC111",
  "住址 虚构楼",
  "余额 88 元",
  "查看账单",
  "关闭",
  "邮箱 a@invalid.test",
  "83 元",
])("keeps vertical interference out of the identity %s", (value) => {
  const r = scan("交易凭证", "付款时间 " + day, party, value, "支付金额 53 元");
  expect(r.storeName).toBeNull();
  expect(r.name).toBeNull();
  expect(JSON.stringify(r)).not.toContain(value);
});
it("does not invent a boundary in a damaged key", () => {
  const r = scan("付款凭证", party + vendor, "支付金额 53 元");
  expect(r.storeName).toBeNull();
  expect(r.fieldReviews?.find((f) => f.field === "name")).toMatchObject({
    code: "missing",
    sourceBoxes: [expect.objectContaining({ y: 0.112 })],
  });
});
const summary = "合计 72 元";
const base = [vendor, "品名|数量|金额", "豆羹|2|40", "茶汤|1|32"];
for (const format of ["让额|19 元", "赠抵 19 元", "减项|19", "酬宾　19 元"]) {
  it("reconciles an observed unsigned reduction " + format, () => {
    const r = scan("币种 CNY", ...base, summary, format, "实收 53 元");
    expect(r).toMatchObject({
      name: vendor,
      storeName: vendor,
      purchasePriceCents: 5300,
      priceCurrency: "CNY",
      evidence: {
        discountCents: 1900,
        originalCents: 7200,
        paidCents: 5300,
        arithmeticVerified: true,
      },
    });
  });
  it("rejects inconsistent reductions " + format, () => {
    const r = scan("币种 CNY", ...base, summary, format, "实收 54 元");
    expect(screenshotPrice(r, "CNY")).toBeNull();
    expect(r.purchasePriceCents).toBeNull();
    expect(r.fieldReviews?.some((x) => x.code === "conflict")).toBe(true);
  });
}
it("uses the shipping and savings already on the receipt", () => {
  const r = scan(
    "订单记录",
    product,
    "商品原价 75 元",
    "运费 4 元",
    "立减 3 元",
    "酬宾|23 元",
    "实付 53 元",
  );
  expect(r).toMatchObject({
    name: product,
    purchasePriceCents: 5300,
    evidence: { discountCents: 2600, arithmeticVerified: true },
  });
});
it("ignores a detached counter and accounts for a split positive adjustment", () => {
  const r = scan(
    "付款凭证",
    "商户 " + vendor,
    "原价 72 元",
    "51",
    "让额|19 元",
    "实付 53 元",
  );
  expect(r.evidence).toMatchObject({
    discountCents: 1900,
    arithmeticVerified: true,
    paidCents: 5300,
  });
});
it.each([
  "退款",
  "应付",
  "支付金额",
  "余额",
  "已付",
  "实付",
  "支付失败",
  "待付款",
])("does not make %s into a reduction", (label) => {
  const r = scan("付款凭证", "原价 72 元", label + "|19 元", "实付 53 元");
  expect(r.evidence?.discountCents).toBeUndefined();
});
it.each(["让额|19 元", "酬宾 19 元"])(
  "never infers a charge from %s",
  (line) => {
    const r = scan("订单记录", product, "原价 72 元", line);
    expect(r.purchasePriceCents).toBeNull();
    expect(r.evidence?.paymentStatus).not.toBe("paid");
  },
);
it("does not infer units or reconcile incompatible units", () => {
  for (const amt of ["USD 19", "19"]) {
    const r = scan("订单记录", product, "原价 72 元", "让额|" + amt, "实付 53");
    expect(r.priceCurrency).toBeUndefined();
    expect(r.evidence?.discountCents).toBeUndefined();
    expect(screenshotPrice(r, "CNY")).toBeNull();
  }
});
it("preserves the merchant as an editable, independently owned draft field", () => {
  const r = scan(
    "订单记录",
    "店铺 " + vendor,
    "商品名称 " + product,
    "实付 53 元",
  );
  const original = applyScan(startDraft(day), r);
  expect(original.storeName).toBe(vendor);
  expect(clearScan(original).storeName).toBe("");
  for (const storeName of ["  林溪文社  ", ""]) {
    const changed = edit(original, { storeName });
    for (const d of [
      changed,
      applyScan(changed, { ...r, storeName: "书房" }),
      clearScan(changed),
    ]) {
      expect(validate(d, day).item.storeName).toBe(
        storeName.trim() || undefined,
      );
    }
  }
});
it("keeps both fields on a dated receipt with an unsigned value taken before the summary", () => {
  const r = scan(
    "收款单",
    "开单日期 " + day,
    party,
    vendor,
    "实收 53 元",
    "原价 72 元",
    "赠抵|19 元",
  );
  expect(r).toMatchObject({
    storeName: vendor,
    name: vendor,
    itemKind: "instant",
    purchasePriceCents: 5300,
    evidence: { discountCents: 1900, arithmeticVerified: true },
  });
});
it("associates an unlabeled column using vertical alignment, including a non-price counter", () => {
  const r = scan(
    "结算联",
    vendor + "|53 元|7",
    party + "|支付金额|笔数",
    "交易完成",
  );
  expect(r).toMatchObject({
    name: vendor,
    storeName: vendor,
    purchasePriceCents: 5300,
  });
});
it("a pasted body without a separate key is not a business", () => {
  const r = scan("对账回单", "付款时间 " + day, party + vendor, "实收 53 元");
  expect(r.name).toBeNull();
  expect(r.storeName).toBeNull();
  expect(r.purchasePriceCents).toBe(5300);
});
it("does not bind a two-word title above a payment body", () => {
  const r = scan(
    "交易完成",
    vendor + "|顾客联",
    "明细|" + product,
    "实付 53 元",
  );
  expect(r.name).toBe(product);
  expect(r.storeName).not.toBe("顾客联");
});
it("a reference number next to a key is not a receipt adjustment", () => {
  const r = scan("订单信息", product, "原价 72 元", "序号|19", "实付 53 元");
  expect(r.evidence?.discountCents).toBeUndefined();
});
it("a credential amount alone does not disambiguate a currency", () => {
  const r = scan(
    "交易凭证",
    "商户 " + vendor,
    "原价 ¥72",
    "赠抵|¥19",
    "实付 ¥53",
  );
  expect(r.priceCurrency).toBeUndefined();
  expect(r.evidence?.discountCents).toBeUndefined();
});
it("unsigned adjustments also reconcile an item subtotal with separate shown paid amount", () => {
  const r = scan("消费单", ...base, summary, "减项|19 元", "实付 53 元");
  expect(r).toMatchObject({
    storeName: vendor,
    name: vendor,
    purchasePriceCents: 5300,
    evidence: { discountCents: 1900, arithmeticVerified: true },
  });
});
it("a subtotal and an unknown adjustment never prove payment", () => {
  const r = scan(...base, summary, "让额 19 元");
  expect(r.purchasePriceCents).toBeNull();
  expect(r.evidence?.paidCents).toBeUndefined();
});
it("a stacked unknown subtotal reduction retains its source and the independent payment", () => {
  const r = scan(
    "付款凭证",
    "商户 " + vendor,
    "原价 72 元",
    "赠抵",
    "19 元",
    "实付 53 元",
  );
  expect(r.evidence).toMatchObject({
    discountCents: 1900,
    paidCents: 5300,
    arithmeticVerified: true,
  });
});
it("a genuine spending record with a delivery fee is still a receipt", () => {
  expect(
    scan("交易凭证", "收款方 " + vendor, "配送费 5 元", "实付 22 元"),
  ).toMatchObject({ name: vendor, storeName: vendor, itemKind: "instant" });
});
it("avoids showing a payment instruction on a one-price detail page", () => {
  const r = scan("商品详情", "现价 26 元");
  expect(r.fieldReviews?.some((f) => f.code === "missing")).not.toBe(true);
});
it("does not promote a subtotal when only a status and unsigned adjustment follow", () => {
  const r = scan(
    "付款凭证",
    "商户 " + vendor,
    "合计 72 元",
    "赠抵|19 元",
    "交易完成",
  );
  expect(r.purchasePriceCents).toBeNull();
  expect(r.evidence?.paidCents).toBeUndefined();
});
it("does not classify an unsigned adjustment as a known saving across currencies", () => {
  const r = scan(
    "交易凭证",
    "商户 " + vendor,
    "原价 72 元",
    "赠抵|USD 19",
    "实付 53 元",
  );
  expect(r.evidence?.discountCents).toBeUndefined();
  expect(r.purchasePriceCents).toBeNull();
  expect(r.fieldReviews?.some((x) => x.code === "conflict")).toBe(true);
});
it("keeps multiple unlabelled amounts unresolved", () => {
  const r = scan(
    "交易凭证",
    "原价 72 元",
    "赠抵|19 元",
    "抵偿|19 元",
    "实收 53 元",
  );
  expect(r.evidence?.discountCents).toBeUndefined();
  expect(r.purchasePriceCents).toBeNull();
});
it("an unrelated private value between two fields cannot become a business", () => {
  const r = scan(
    "结算单",
    "结账时间 " + day,
    party,
    "持有人",
    "合成甲",
    "实收 31 元",
  );
  expect(JSON.stringify(r)).not.toContain("合成甲");
  expect(r.name).toBeNull();
  expect(r.storeName).toBeNull();
});
it("the existing record remains editable without an OCR session", () => {
  const original = validate(
    applyScan(
      startDraft(day),
      scan("付款凭证", "收款方 " + vendor, "实收 27 元"),
    ),
    day,
  ).item;
  const base = startDraft(day, original);
  expect(base.storeName).toBe(vendor);
  expect(
    validate(edit(base, { storeName: "" }), day).item.storeName,
  ).toBeUndefined();
  expect(
    validate(edit(base, { storeName: "拾墨书苑" }), day).item.storeName,
  ).toBe("拾墨书苑");
});
