import { it, expect } from "vitest";
import { parseOrderScreenshot } from "../src/services/orderScreenshotParser";
import { screenshotPrice } from "../src/services/screenshotPrice";
import { applyScan, startDraft } from "../src/pages/workflow";

function check(rows: string[], expected: number | null) {
  const lines = rows.map((text, i) => ({
    text,
    box: { x: 0.18, y: 0.08 + i * 0.06, width: 0.55, height: 0.035 },
  }));
  const result = parseOrderScreenshot({
    imageWidth: 480,
    imageHeight: 800,
    lines: lines.reverse(),
  });
  expect(JSON.stringify(result)).not.toContain("1234");
  expect(result.purchasePriceCents).toBe(expected);
  expect(screenshotPrice(result, "CNY")).toBeNull();
  if (expected !== null)
    expect(result.fieldReviews?.[0].code).toBe("ambiguous_currency");
  expect(applyScan(startDraft("2026-12-25"), result).paid).toBe("");
  const explicit = parseOrderScreenshot({
    imageWidth: 480,
    imageHeight: 800,
    lines: lines.map((r) => ({ ...r, text: r.text.replace("¥", "CNY ") })),
  });
  expect(screenshotPrice(explicit, "CNY")).toBe(expected);
  expect(screenshotPrice(result, "JPY")).toBeNull();
  expect(applyScan(startDraft("2026-12-25"), explicit).paid).toBe(
    expected === null ? "" : (expected / 100).toFixed(2),
  );
  expect(result.reviewReason).toBe(expected === null ? "payment" : null);
}
for (const channel of ["微信支付", "支付宝", "美团外卖"]) {
  for (const low of ["支付金额 ¥83", "付款金额 ¥83", "消费金额 ¥83"]) {
    it(channel + " only " + low, () => check([channel, low], null));
    for (const [scenario, fields, expected] of [
      ["joined", ["实付款 ¥27"], 2700],
      ["wrapped", ["实付款", "¥27"], 2700],
      ["interrupted", ["实付款", "银行卡尾号 1234", "¥27"], null],
      [
        "interrupted-unit",
        ["实付款（人民币）", "银行卡尾号 1234", "¥27"],
        null,
      ],
      ["incomplete", ["实付款"], null],
      ["unreadable", ["实际支付金额：--"], null],
      ["new-field", ["实付金额", "运费 ¥5"], null],
      ["refund", ["实付 ¥27", "退款成功"], null],
    ] as const) {
      it([channel, low, "first", scenario].join(" "), () =>
        check([channel, low, ...fields], expected),
      );
      it([channel, low, "last", scenario].join(" "), () =>
        check([channel, ...fields, low], expected),
      );
    }
  }
}
for (const channel of ["微信支付", "支付宝"]) {
  it(channel + " status alone does not displace a debit", () =>
    check([channel, "支付成功", "-¥27"], 2700),
  );
  it(channel + " unresolved actual blocks a debit", () =>
    check([channel, "-¥27", "实付款", "银行卡尾号 1234", "¥31"], null),
  );
  it(channel + " unresolved actual blocks a weaker success amount", () =>
    check([channel, "支付成功 ¥83", "实付", "银行卡尾号 1234", "¥31"], null),
  );
}
