import { expect, it } from "vitest";
import { parseOrderScreenshot as parse } from "../../src/services/orderScreenshotParser";
import { screenshotPrice } from "../../src/services/screenshotPrice";
import { currencies } from "../../src/domain/currency";
type Band = string | string[];
const seller = "浅濑文具社",
  title = "榉木尺",
  date = "2026-08-02";
function read(...bands: Band[]) {
  const lines = bands.flatMap((row, i) => {
    const cells = typeof row === "string" ? [row] : row;
    return cells.map((text, j) => ({
      text,
      box: {
        x: 0.045 + (0.86 * j) / cells.length,
        y: 0.05 + i * 0.066,
        width: 0.72 / cells.length,
        height: 0.028,
      },
    }));
  });
  return parse({
    imageHeight: 1940,
    imageWidth: 934,
    lines: [
      ...lines.filter((_, i) => i % 2),
      ...lines.filter((_, i) => !(i % 2)),
    ].reverse(),
  });
}
type Result = ReturnType<typeof read>;
function blank(r: Result) {
  expect(r.name).toBeNull();
  expect(r.storeName).toBeNull();
  expect(r.warnings).toContain("partial");
}
function withheld(r: Result) {
  expect(r.purchasePriceCents).toBeNull();
  expect(r.evidence?.paidCents).toBeUndefined();
  for (const unit of currencies) expect(screenshotPrice(r, unit)).toBeNull();
}
it.each(["个人订单", "购物明细", "购货记录", "订单列表"])(
  "preserves product and seller below %s",
  (heading) => {
    const r = read(
      heading,
      seller,
      title,
      "浅灰",
      "配送费 6 元",
      "实际支付 83 元",
    );
    expect(r).toMatchObject({
      storeName: seller,
      name: title,
      skuSpec: "浅灰",
      purchasePriceCents: 8300,
    });
    expect(r.itemKind).toBeUndefined();
  },
);
it("retains a plain receipt", () => {
  expect(
    read("付款凭证", "交易完成", "收款方 " + seller, "实付 83 元"),
  ).toMatchObject({ storeName: seller, name: seller, itemKind: "instant" });
});
it.each(["购货凭单", "交易确认单", "电子收据"])(
  "separates heading from an optional shop %s",
  (heading) => {
    for (const v of [[heading, seller], [seller, heading], heading]) {
      expect(
        read(v, ["明细", title], "已付款 83 元", "下单日期 " + date),
      ).toMatchObject({
        storeName: typeof v === "string" ? null : seller,
        name: title,
      });
    }
  },
);
const key = "受领单位";
it.each(["   ", "　", "|"])(
  "uses only the visible business value after %j",
  (gap) => {
    const r = read(
      "交易凭证",
      "交易已完成",
      gap === "|" ? [key, seller] : key + gap + seller,
      "付款金额 83 元",
    );
    expect(r).toMatchObject({
      name: seller,
      storeName: seller,
      purchasePriceCents: 8300,
    });
    expect(JSON.stringify(r)).not.toContain(key);
  },
);
it.each(["往来全称", "往来全称" + seller, "开票名称" + seller, "收款机构"])(
  "requires a value boundary for %s",
  (text) => {
    const r = read("付款凭证", text, "付款金额 83 元");
    blank(r);
    expect(r.purchasePriceCents).toBeNull();
    expect(r.evidence?.paymentStatus).toBe("unknown");
  },
);
it.each([0, 1, 2])(
  "ignores integer badges in dated basket headers at %i",
  (index) => {
    const top = [seller, date];
    top.splice(index, 0, "912");
    const r = read(
      top,
      [title, "布面本"],
      ["单品实付", "单品实付"],
      ["37 元", "46 元"],
      "总计已付 83 元",
    );
    expect(r).toMatchObject({
      storeName: seller,
      purchaseDate: date,
      orderTotalCents: 8300,
      purchasePriceCents: null,
    });
    expect(r.candidates?.map((c) => c.purchasePriceCents)).toEqual([
      3700, 4600,
    ]);
  },
);
it("a badge under a completion notice is not a charge", () => {
  const r = read("支付成功", [seller, date, "815"]);
  withheld(r);
});
for (const row of [
  ["促销额", "−12 元"],
  "会员礼遇 -12 元",
  "让利 −12 元",
  ["让利", "-12 元"],
  "-12 元",
]) {
  it("retains a separate payment and verifies " + JSON.stringify(row), () => {
    const r = read(
      "订单记录",
      title,
      "原价 91 元",
      row,
      "物流费 4 元",
      "实付 83 元",
    );
    expect(r).toMatchObject({
      name: title,
      purchasePriceCents: 8300,
      evidence: {
        paymentStatus: "paid",
        arithmeticVerified: true,
        originalCents: 9100,
        discountCents: 1200,
        shippingCents: 400,
      },
    });
  });
  it("refuses a mismatched payment for " + JSON.stringify(row), () => {
    const r = read("订单记录", title, "原价 91 元", row, "实付 85 元");
    withheld(r);
    expect(r.fieldReviews).toContainEqual(
      expect.objectContaining({ code: "conflict" }),
    );
  });
}
it.each(["", "支付成功", "合计 79 元", "交易完成"])(
  "never promotes a negative adjustment to a payment %s",
  (tail) => {
    for (const row of [
      ["让利", "-12 元"],
      "让利 −12 元",
      "-12 元",
      "立减 12 元",
    ]) {
      const r = read("订单记录", title, "原价 91 元", row, tail);
      withheld(r);
      expect(r.evidence?.paymentStatus).not.toBe("paid");
      expect(r.warnings).toContain("partial");
    }
  },
);
it("does not use arithmetic to select a currency", () => {
  const r = read("订单记录", title, "原价 91 元", "让利 -12 元", "实付 ¥79");
  expect(r.priceCurrency).toBeUndefined();
  expect(screenshotPrice(r, "CNY")).toBeNull();
});
it("retains gross total and signed saving in an itemized receipt", () => {
  const r = read(
    seller,
    ["品名", "金额", "数量"],
    ["粉饼", "31", "1"],
    ["糖球", "60", "3"],
    ["合计", "91"],
    ["让利", "−12"],
    ["实收", "79 元"],
  );
  expect(r).toMatchObject({
    name: seller,
    purchasePriceCents: 7900,
    evidence: {
      originalCents: 9100,
      discountCents: 1200,
      arithmeticVerified: true,
    },
  });
});
for (const mirror of [true, false]) {
  const pair = (a: string, b: string) => (mirror ? [b, a] : [a, b]);
  const panel = (value: string) =>
    read(
      "交易凭证",
      pair(value, "83 元"),
      pair(key, "付款金额"),
      "已付款",
      "余额 123 元",
    );
  it("binds an inferred receipt column, mirrored " + mirror, () => {
    expect(panel(seller)).toMatchObject({
      name: seller,
      storeName: seller,
      purchasePriceCents: 8300,
    });
  });
  it.each([
    "持有人 虚拟乙",
    "开户人 虚拟丙",
    "账户 Z123",
    "邮箱 demo@example.invalid",
    "余额 38 元",
    "复制",
    "查看账单",
    "返回",
    "37 元",
  ])("rejects interference %s, mirror " + mirror, (text) => {
    const r = panel(text);
    blank(r);
    expect(JSON.stringify(r)).not.toMatch(
      /虚拟|Z123|example|受领单位|余额|复制|查看账单|返回/,
    );
  });
}
it.each(["下单日期", "支付时间"])(
  "an order date is not proof of a debit: %s",
  (label) => {
    const r = read(
      "订单列表",
      title,
      "交易完成",
      "原价 91 元",
      "-12 元",
      label + " " + date,
    );
    withheld(r);
    expect(r.evidence?.paymentStatus).not.toBe("paid");
  },
);
it("keeps two charges distinct from a labeled saving", () => {
  const r = read(
    "订单详情",
    title,
    "原价 91 元",
    "立减 3 元",
    "让利 -12 元",
    "实付 76 元",
  );
  expect(r).toMatchObject({
    purchasePriceCents: 7600,
    evidence: { discountCents: 1500, arithmeticVerified: true },
  });
});
it("a key with no column value never falls through as a free-standing business", () => {
  const r = read("付款凭证", "交易完成", "支付金额 83 元", key, "账户 虚拟甲");
  blank(r);
  expect(r.purchasePriceCents).toBe(8300);
});
it.each([
  "余额 17 元",
  "持有人 虚拟乙",
  "查看订单",
  "邮箱 demo@example.invalid",
])("discards a non-business value across a clear boundary %s", (value) => {
  const r = read("支付凭证", "交易完成", key + "　" + value, "支付金额 83 元");
  blank(r);
  expect(JSON.stringify(r)).not.toMatch(/虚拟|example|受领单位|查看订单/);
});
it("unreadable inverted cell does not take the value from another row", () => {
  const r = read("交易凭证", "83 元", [key, "支付金额"], "交易完成");
  blank(r);
});
it.each([key, key + seller, "来款机构", "来款机构" + seller])(
  "requires separation for an unidentified field in a bare receipt %s",
  (field) => {
    const r = read("交易凭证", field, "支付金额 83 元");
    blank(r);
    expect(r.purchasePriceCents).toBeNull();
    expect(r.evidence?.paymentStatus).toBe("unknown");
  },
);
it.each([
  "手机 1234",
  "手机 ***",
  "联系电话 123",
  "余额",
  "账户余额",
  "手机",
  "返回首页",
])("never uses a partial identity or UI field as a column peer %s", (field) => {
  const r = read("付款凭证", [field, "83 元"], [key, "支付金额"], "交易完成");
  blank(r);
  expect(JSON.stringify(r)).not.toContain(field);
});
it.each(["39 元", "手机 1234", "账户 虚拟丙", "查看账户"])(
  "a second amount or private cell does not supply an identity %s",
  (field) => {
    const r = read("交易凭证", "交易完成", [key, field], "支付金额 83 元");
    blank(r);
    expect(JSON.stringify(r)).not.toContain(key);
  },
);
it("a negative before its unknown label is not a debit", () => {
  const r = read("订单列表", title, ["−12 元", "促销额"]);
  withheld(r);
  expect(r.evidence?.discountCents).toBe(1200);
  expect(r.name).toBe(title);
});
it("an impossible signed adjustment does not validate a smaller charge", () => {
  const r = read("订单详情", title, "原价 91 元", "让利 -112 元", "实付 85 元");
  withheld(r);
  expect(r.fieldReviews?.some((v) => v.code === "conflict")).toBe(true);
});
it("ordinary status and vendor peers remain independent", () => {
  for (const row of [
    ["已付款", seller],
    [seller, "已付款"],
  ])
    expect(read("交易凭证", row, "支付金额 83 元")).toMatchObject({
      storeName: seller,
      name: seller,
    });
});
it.each([
  "关闭",
  "余额 38 元",
  "查看账单",
  "83 元",
  "返回首页",
  "下载",
  "手机 1234",
])("a readable key cannot authorize a non-business value %s", (field) => {
  for (const row of [["收款商户", field], "收款商户　" + field]) {
    const r = read("交易凭证", row, "支付金额 83 元", "交易完成");
    blank(r);
    expect(r.purchasePriceCents).toBe(8300);
  }
});
it("a missing second key is not enough to identify a merchant", () => {
  const r = read(
    "付款凭证",
    "交易完成",
    [key, "83 元"],
    "付款金额",
    "余额 18 元",
  );
  blank(r);
  expect(JSON.stringify(r)).not.toContain(key);
});
it("a dated order subtotal cannot turn a bare reduction into a wallet posting", () => {
  const r = read(
    "订单记录",
    title,
    "订单金额 91 元",
    "-12 元",
    "支付时间 " + date,
  );
  withheld(r);
  expect(r.evidence?.paymentStatus).not.toBe("paid");
});
