import { expect, it, vi } from "vitest";
import { parseOrderScreenshot } from "../src/services/orderScreenshotParser";
import type { PaymentContext } from "../src/services/paymentMatch";

function context(...types: ("debit" | "credit" | "ewallet")[]): PaymentContext {
  const accounts = types.map((type, i) => ({
    id: String(i),
    type,
    name: type === "ewallet" ? "微信零钱" : "合成银行",
    last4: type === "ewallet" ? undefined : "0318",
    themeToken: "metal",
    isDefault: false,
    archived: false,
    order: i,
  }));
  const pots = accounts.map(({ id }, order) => ({
    id,
    accountId: id,
    name: "主余额",
    defaultApyBps: 0,
    interestMode: "none" as const,
    isPrimary: true,
    order,
  }));
  const balances = pots.map(({ id }) => ({
    id: "slot" + id,
    potId: id,
    currency: "CNY" as const,
    balanceCents: 1000,
    updatedAt: 0,
  }));
  return { accounts, pots, balances, currency: "CNY" };
}
function candidates(value: string, ctx = context("debit", "ewallet")) {
  const lines = value.split("\n").map((text, i) => ({
    text,
    box: { x: 0.1, y: 0.2 + i * 0.2, width: 0.8, height: 0.04 },
  }));
  return parseOrderScreenshot(
    { lines, imageLabels: [], imageWidth: 800, imageHeight: 1200 },
    ctx,
  ).paymentCandidates;
}
it.each([
  "付款方式：储蓄卡尾号0318",
  "付款方式：微信支付（储蓄卡尾号0318）",
  "付款方式：微信支付（储蓄卡尾号0318）\n收货手机尾号6751",
  "付款方式：微信支付（招商银行储蓄卡尾号0318）",
  "付款方式：微信支付（招商银行储蓄卡（尾号0318））",
  "付款方式：微信支付（尾号0318）",
  "微信支付（储蓄卡尾号0318）\n收货手机尾号6751",
  "尾号0318的储蓄卡",
  "付款方式：尾号0318（储蓄卡）",
  "付款方式：微信支付（储蓄卡尾号0318） 收货手机尾号6751",
  "付款方式：储蓄卡尾号0318\n办信用卡立减20元",
  "储蓄卡尾号0318\n办信用卡立减20元",
  "扣款 账户：云闪付（借记卡尾号 • ０３１８\n尾号6751",
  "支付渠道 Apple Pay - 招行 尾号为 0318）",
  "付款方式：\n储蓄卡尾号 *0318",
  "微信支付 尾号：0318",
  "付款方式：尾号0318\n账户余额 ¥500",
  "储蓄卡尾号0318\n账户余额 ¥500",
])("selects the local funding card in %s", (s) =>
  expect(candidates(s)).toEqual(["slot0"]),
);
it.each([
  "收货手机尾号0318",
  "尾号0318的手机号",
  "尾号0318的订单",
  "收货手机 尾号0318",
  "订单号：尾号0318",
  "付款方式：微信支付 收货手机尾号0318",
  "付款方式：微信支付（尾号0318的手机号）",
  "支付宝订单尾号0318",
  "银行客服电话尾号0318",
  "会员卡尾号0318",
  "尾号0318的快递",
  "尾号0318的任意词",
  "尾号0318 手机",
  "尾号0318 的订单",
  "订单尾号0318（储蓄卡）",
  "银行卡尾号03189",
  "收件人银行尾号0318",
  "付款方式：微信支付\n尾号0318",
  "微信支付",
  "支付宝",
  "账户余额 ¥500",
  "微信支付零钱 信用卡尾号0318",
  "信用卡尾号0318 微信支付零钱",
  "付款方式：微信支付（零钱）+ 储蓄卡尾号0318",
  "微信支付零钱 储蓄卡尾号0318",
  "储蓄卡尾号0318 微信支付零钱",
  "付款方式：储蓄卡 + 微信支付零钱",
  "微信支付零钱 支付宝余额",
  "微信支付（零钱）\n支付宝余额",
  "储蓄卡尾号0318\n信用卡尾号0318",
  "储蓄卡尾号0318\n借记卡尾号1234",
  "储蓄卡尾号0318 尾号1234",
])("declines unrelated or conflicting evidence in %s", (s) =>
  expect(candidates(s)).toEqual([]),
);
it.each([
  "微信支付（零钱）",
  "微信支付 零钱",
  "付款方式：微信支付（零钱） 收货手机尾号0318",
])("identifies an explicit wallet in %s", (s) =>
  expect(candidates(s)).toEqual(["slot1"]),
);
it("keeps type evidence local and exposes all matching IDs", () => {
  const ctx = context("credit", "debit", "debit");
  expect(candidates("付款方式：支付宝（招行信用卡尾号0318）", ctx)).toEqual([
    "slot0",
  ]);
  expect(candidates("京东支付·贷记卡尾号·0318", ctx)).toEqual(["slot0"]);
  expect(candidates("招行储蓄卡尾号0318\n工行储蓄卡尾号0318", ctx)).toEqual([
    "slot1",
    "slot2",
  ]);
  expect(candidates("尾号0318\n办信用卡立减20元", ctx)).toEqual([
    "slot0",
    "slot1",
    "slot2",
  ]);
});
it("keeps split labels attached to their own fields on a baseline", () => {
  const ctx = context("debit", "credit", "ewallet");
  expect(
    candidates("微信支付（储蓄卡 尾号 0318） 收货手机 尾号 6751", ctx),
  ).toEqual(["slot0"]);
  expect(candidates("信用卡 尾号 0318 储蓄卡 尾号 0318", ctx)).toEqual([]);
  expect(candidates("付款方式：储蓄卡 微信支付 零钱", ctx)).toEqual([]);
  expect(candidates("付款方式：微信支付 零钱 储蓄卡", ctx)).toEqual([]);
  expect(candidates("微信支付零钱 信用卡 尾号 0318", ctx)).toEqual([]);
  expect(candidates("微信支付(零钱) 储蓄卡 尾号 0318", ctx)).toEqual([]);
  expect(candidates("付款方式：微信支付（收货手机 尾号 0318）", ctx)).toEqual(
    [],
  );
  expect(candidates("微信支付（尾号 0318 的手机号）", ctx)).toEqual([]);
  expect(
    candidates("付款方式：微信支付（招商银行 储蓄卡 尾号 0318）", ctx),
  ).toEqual(["slot0"]);
});
it("uses local digits and wallet providers regardless of the example number", () => {
  const ctx = context("debit", "ewallet");
  ctx.accounts[0].last4 = "9207";
  ctx.accounts[1].name = "支付宝";
  expect(candidates("支付宝余额", ctx)).toEqual(["slot1"]);
  expect(candidates("支付方式：支付宝（招行借记卡尾号 9207）", ctx)).toEqual([
    "slot0",
  ]);
  expect(
    candidates("付款方式：支付宝（尾号9207 的订单） 收货手机尾号1111", ctx),
  ).toEqual([]);
  expect(candidates("支付宝（尾号92 07）", ctx)).toEqual([]);
  expect(candidates("付款方式：储蓄卡尾号**** + 支付宝余额", ctx)).toEqual([]);
});

it("matches a payment instrument and an exact target quote independently", () => {
  const lines = [
    ["云石托盘", "云石托盘套装"],
    ["当前价", "当前价"],
    ["32 元", "56 元"],
    ["付款方式：储蓄卡尾号0318"],
  ].flatMap((row, i) =>
    row.map((text, j) => ({
      text,
      box: {
        x: 0.07 + j * 0.45,
        y: 0.04 + i * 0.08,
        width: 0.36,
        height: 0.03,
      },
    })),
  );
  const input = { imageWidth: 900, imageHeight: 1500, lines };
  const targetName = "云石托盘套装";
  expect(
    parseOrderScreenshot(input, { ...context("debit"), targetName }),
  ).toMatchObject({
    paymentCandidates: ["slot0"],
    selectedCandidateIndex: 1,
    purchasePriceCents: 5600,
  });
  expect(
    parseOrderScreenshot(input, { targetName, currency: "CNY" })
      .paymentCandidates,
  ).toBeUndefined();
});
it("scopes negation to its funding clause, including OCR word gaps", () => {
  const ctx = context("credit", "ewallet", "debit");
  for (const row of [
    "未使用信用卡尾号0318",
    "付款方式：没有 使用 微信支付 零钱",
    "付款方式：并非 招行 信用卡尾号0318",
  ])
    expect(candidates(row, ctx)).toEqual([]);
  expect(candidates("未使用信用卡尾号0318，储蓄卡尾号0318", ctx)).toEqual([
    "slot2",
  ]);
});
it("keeps a bank name intact when the first character is also a negator", () => {
  expect(candidates("付款方式：未央银行储蓄卡尾号0318")).toEqual(["slot0"]);
});

it.each([
  "未使用",
  "未能使用",
  "没用",
  "从未使用",
  "并 未 能 使 用",
  "没有通过",
])(
  "rejects negated funding even across OCR word boundaries: %s",
  (predicate) => {
    for (const target of [
      "储蓄卡尾号0318",
      "未央银行储蓄卡尾号0318",
      "微信支付（储蓄卡尾号0318）",
      " 微信支付 零钱",
    ])
      expect(candidates("付款方式：" + predicate + target)).toEqual([]);
  },
);
it("preserves the issuer and resolves only the independent affirmative clause", () => {
  const ctx = context("debit", "credit");
  ctx.accounts[1].last4 = "8926";
  for (const sep of ["，", "；", "。"]) {
    const denied = "从未使用信用卡尾号8926";
    const paid = "使用未央银行储蓄卡尾号0318";
    expect(candidates("付款方式：" + denied + sep + paid, ctx)).toEqual([
      "slot0",
    ]);
    expect(candidates("付款方式：" + paid + sep + denied, ctx)).toEqual([
      "slot0",
    ]);
  }
});

it.each([
  "未走银行卡",
  "未走储蓄卡",
  "本次未走招商银行储蓄卡",
  "未绑定银行卡",
  "未通过银行卡",
  "未使用银行卡",
  "未选择银行卡",
  "并非银行卡",
  "未央银行卡",
  "未能银行储蓄卡",
  "无法银行借记卡",
  "无效银行借记卡",
  "否认银行借记卡",
  "从未使用未央银行储蓄卡",
  "无锡银行储蓄卡未启用",
])("discards denied or ambiguous funding: %s", (value) => {
  expect(candidates("付款方式：" + value + "尾号0318")).toEqual([]);
});

it.each(["招商银行储蓄卡", "无 锡 银 行 借记卡", "银行卡", "储蓄卡"])(
  "retains affirmative funding: %s",
  (value) => {
    expect(candidates("付款方式：" + value + "尾号0318")).toEqual(["slot0"]);
  },
);

it("keeps independent funding across receipt separators", () => {
  const ctx = context("debit", "debit");
  ctx.accounts[1].last4 = "7630";
  for (const sep of "，,；;。、+/|!?") {
    for (const denied of ["未走银行卡尾号0318", "储蓄卡尾号0318 未 使 用"]) {
      expect(
        candidates("付款方式：" + denied + sep + "实际使用储蓄卡尾号7630", ctx),
      ).toEqual(["slot1"]);
    }
  }
});

it.each(["未使用", "未绑定"])(
  "never treats a nickname as payment evidence: %s",
  (name) => {
    for (const index of [0, 1]) {
      const ctx = context("debit", "debit");
      ctx.accounts[1].last4 = "7640";
      ctx.accounts[index].name = name;
      for (const archived of [true, false]) {
        ctx.accounts[index].archived = archived;
        expect(candidates("付款方式：" + name + "银行卡尾号0318", ctx)).toEqual(
          [],
        );
      }
    }
  },
);

it("keeps the issuer in either clause order despite a denied suffix", () => {
  const ctx = context("debit", "debit");
  ctx.accounts[1].last4 = "7640";
  ctx.accounts[1].name = "无锡银行";
  const paid = "无锡银行借记卡尾号7640";
  const denied = "银行卡尾号0318（未使用）";
  for (const sep of "，,；;。、+/|!?") {
    for (const row of [denied + sep + paid, paid + sep + denied])
      expect(candidates("付款方式：" + row, ctx)).toEqual(["slot1"]);
  }
});

it("without segmentation rejects all negator characters even in matching names", () => {
  const ctx = context("debit");
  vi.stubGlobal(
    "Intl",
    Object.create(Intl, { Segmenter: { value: undefined } }),
  );
  try {
    for (const name of ["未央银行", "无锡银行", "未使用", "合成银行"]) {
      ctx.accounts[0].name = name;
      for (const prefix of [
        "未 央 银行",
        "无锡银行",
        "未使用",
        "没用",
        "不是",
        "并非",
        "否认",
      ])
        expect(candidates(prefix + "储蓄卡尾号0318", ctx)).toEqual([]);
      expect(candidates("招商银行储蓄卡尾号0318", ctx)).toEqual(["slot0"]);
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
