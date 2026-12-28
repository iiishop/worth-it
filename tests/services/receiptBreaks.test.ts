import { it, expect } from "vitest";
import { parseOrderScreenshot } from "../../src/services/orderScreenshotParser";

function box(text: string, x: number, y: number, width = 0.24) {
  return { text, box: { x, y, width, height: 0.026 } };
}
const date = "2026-12-21",
  store = "雾鲸退货社";
const bill = [
  box("微信支付", 0.08, 0.08),
  box("实付 ¥36", 0.08, 0.18),
  box("付款时间：" + date, 0.08, 0.24),
  box("商户名称：" + store, 0.08, 0.32),
];
function check(
  rows: ReturnType<typeof box>[],
  veto: boolean | "unknown",
  plain = false,
) {
  const lines = [...bill, ...rows];
  const input = plain
    ? lines.map(({ text }) => ({
        text,
        box: { x: 0, y: 0, width: 0, height: 0 },
      }))
    : lines.reverse();
  const value = parseOrderScreenshot({
    imageWidth: 1080,
    imageHeight: 1850,
    lines: input,
  });
  expect(value, JSON.stringify(rows)).toMatchObject({
    ...(veto === "unknown" ? { evidence: { paymentStatus: "unknown" } } : {}),
    purchasePriceCents: veto ? null : 3600,
    reviewReason: veto ? "payment" : null,
    storeName: store,
    purchaseDate: date,
  });
  expect(JSON.stringify(value)).not.toContain("1234");
}
function* breaks(text: string) {
  const chars = Array.from(text);
  for (let i = 1; i < chars.length; i++)
    yield [chars.slice(0, i).join(""), chars.slice(i).join("")];
}

it.each([
  "交易成功，部分退款",
  "部分退款",
  "全额退款",
  "未结算",
  "退款到账",
  "支付失败",
  "支付成功",
  "已撤销",
  "待付款",
])("preserves the decision across all internal breaks of %s", (state) => {
  const key = "交易状态",
    veto = state !== "支付成功";
  const guide = box("售后指南", 0.7, 0.9);
  check([box(key + "：" + state, 0.08, 0.47, 0.68), guide], veto);
  for (const [a, b] of breaks(state)) {
    const tail = box(b, 0.34, 0.51);
    const wrapped = [box(key + "：" + a, 0.08, 0.47, 0.68), tail, guide];
    check(wrapped, veto);
    check(wrapped, veto, true);
    check([wrapped[0], box(b + "售后指南", 0.34, 0.51, 0.46)], veto);
    check([box(key, 0.08, 0.47), box(a, 0.34, 0.47), tail, guide], veto);
    check([box(key, 0.08, 0.43), box(a, 0.34, 0.47), tail, guide], veto);
    check([box(key + "：" + a + " " + b, 0.08, 0.47, 0.68), guide], veto);
    check(
      [box(key + "：" + a, 0.08, 0.47, 0.4), box(b, 0.49, 0.47), guide],
      veto,
    );
  }
  const fragments = Array.from(state, (ch, i) =>
    box(ch, 0.34, 0.47 + 0.04 * i, 0.05),
  );
  check([box(key, 0.08, 0.47), ...fragments, guide], veto);
  check([box(key, 0.08, 0.43), ...fragments, guide], veto, true);
});

it("keeps other roles separate when status values wrap", () => {
  const guide = box("未结算 常见问题", 0.08, 0.9, 0.54);
  check([box("退款", 0.08, 0.47), box("¥5", 0.34, 0.51), guide], true);
  check([box("退款", 0.08, 0.47), box("规则", 0.34, 0.51)], false);
  check([box("交易状态：支付成功", 0.08, 0.47), guide], false);
  check(
    [
      box("交易状态：已", 0.08, 0.47),
      box("退款 银行卡尾号1234", 0.34, 0.51),
      guide,
    ],
    true,
  );
  check(
    [
      box("交易状态：支付成功", 0.08, 0.47),
      box("退款去向：银行卡尾号1234", 0.34, 0.51),
      guide,
    ],
    true,
  );
  check(
    [
      box("交易状态：部分退", 0.08, 0.47, 0.68),
      box("款", 0.34, 0.51),
      box("售后指南", 0.72, 0.51),
    ],
    true,
  );
  check(
    [
      box("交易状态：支付成功", 0.08, 0.47),
      box("菜品：未结算退货星砂 ×1", 0.08, 0.51, 0.54),
      guide,
    ],
    false,
  );
});

it.each([
  "支付失败原因说明",
  "未结算常见问题",
  "部分退款规则",
  "退款到账时间说明",
  "全额退款说明",
])("preserves the help role across all internal breaks of %s", (title) => {
  for (const [a, b] of breaks(title)) {
    for (const guide of [
      [box(a + " " + b, 0.1, 0.9, 0.55)],
      [box(a, 0.1, 0.9, 0.2), box(b, 0.31, 0.9, 0.32)],
    ]) {
      check(guide, false);
      check([box("交易状态：部分退款", 0.08, 0.52), ...guide], true);
      check([box("退款去向：银行卡尾号1234", 0.08, 0.52), ...guide], true);
    }
  }
});

it.each(["未结算", "部分退款", "支付失败"])(
  "does not complete %s with text from a different column or field",
  (state) => {
    // The final character alone is not a settlement fact.
    const first = state.slice(0, -1),
      last = state.slice(-1);
    const inline = box("交易状态：" + first, 0.06, 0.47, 0.42);
    const pair = [
      box("交易状态", 0.06, 0.47, 0.18),
      box(first, 0.36, 0.47, 0.12),
    ];
    for (const start of [[inline], pair]) {
      for (const y of [0.47, 0.51]) {
        check([...start, box(last, 0.49, y, 0.06)], true);
        check([...start, box(last, 0.82, y, 0.06)], "unknown");
        check([...start, box("附注：" + last, 0.49, y, 0.18)], "unknown");
      }
      check([...start, box(last, 0.36, 0.74, 0.06)], "unknown");
      check(
        [...start, box("菜品：" + last + "星云 ×1", 0.36, 0.51)],
        "unknown",
      );
      check(
        [...start, box("售后指南", 0.68, 0.51), box(last, 0.36, 0.55, 0.06)],
        "unknown",
      );
      check([...start, box("退款去向：银行卡尾号1234", 0.63, 0.51)], true);
    }
  },
);
it("never uses a later column to complete a status in the first column", () => {
  check(
    [
      box("交易状态", 0.06, 0.43, 0.18),
      box("未结", 0.36, 0.47, 0.13),
      box("算", 0.82, 0.51, 0.06),
    ],
    "unknown",
  );
  check(
    [
      box("交易状态：未", 0.06, 0.46, 0.4),
      box("结", 0.34, 0.5, 0.05),
      box("算", 0.84, 0.54, 0.05),
    ],
    "unknown",
  );
});

it("keeps a spaced help title intact next to another column", () => {
  for (const guide of [
    "部分退款 规则",
    "支付失败 原因说明",
    "未结算 常见问题",
  ]) {
    const title = box(guide, 0.06, 0.89, 0.4);
    check([title, box("售后指南", 0.7, 0.89)], false);
    check([title, box("交易状态：部分退款", 0.65, 0.89, 0.32)], true);
    check([title, box("退款金额 ¥12", 0.65, 0.89)], true);
  }
});
it("stops joined refund controls at column and section gaps", () => {
  check([box("退款", 0.08, 0.48), box("规则", 0.34, 0.52)], false);
  check([box("退款", 0.08, 0.48), box("规则", 0.78, 0.52)], true);
  check([box("退款", 0.08, 0.48), box("规则", 0.08, 0.88)], true);
});
