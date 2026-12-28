import { it, expect } from "vitest";
import { runVisionTask } from "../../src/services/vision/client";
import type { VisionTask } from "../../src/services/vision/types";
import {
  entryTask,
  selectEntry,
} from "../../src/services/visionTasks/entryTask";
import { holdingsTask } from "../../src/services/visionTasks/holdingsTask";
import { itemPriceTask } from "../../src/services/visionTasks/itemPriceTask";
import {
  matchPaymentHint,
  type PaymentContext,
} from "../../src/services/visionTasks/paymentHint";

const requestDataUrl =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
function replay<T, R>(task: VisionTask<T, R>, output: unknown) {
  return runVisionTask(
    task,
    { requestDataUrl },
    {
      config: {
        baseUrl: "https://example.invalid/v1",
        model: "synthetic",
        apiKey: "test-only",
      },
      transport: async ({ body }) => {
        const [prompt, image] = JSON.parse(body).messages[0].content;
        expect(image.image_url.url).toBe(requestDataUrl);
        expect(prompt.text).toContain(task.instruction);
        return {
          status: 200,
          body: JSON.stringify({
            choices: [{ message: { content: JSON.stringify(output) } }],
          }),
        };
      },
    },
  );
}

const order = {
  kind: "order",
  currency: "CNY",
  orderDate: "2026-06-01",
  paidDate: "2026-06-03",
  sensitiveRegions: [],
};
it.each([
  ["京东", "透辉石测角仪", "41.60", 4160, true],
  ["闲鱼", "铜版蚀刻针 手工打磨", "679.80", 67980, true],
  ["淘宝", "螺钿护指", "259.60", 25960, true],
  ["拼多多", "浮游生物网", "18.9", 1890, false],
  ["合成市集", "合成键盘", "0.01", 1, true],
] as const)(
  "keeps %s paid amount without discount arithmetic or status gates",
  async (channel, name, paidAmount, cents, paid) => {
    const result = await replay(entryTask, {
      ...order,
      channel,
      paidDate: paid ? order.paidDate : null,
      paidAmount,
      discount: "4.30",
      status: "unknown",
      items: [{ name, imageRegion: [250, 720, 400, 900] }],
    });
    expect(result).toMatchObject({
      channel,
      purchaseDate: paid ? order.paidDate : order.orderDate,
      priceCurrency: "CNY",
      name,
      purchasePriceCents: cents,
      imageRegion: { x: 0.72, y: 0.25, width: 0.18, height: 0.15 },
    });
  },
);
it("does not assign group totals or another product's crop to a row", async () => {
  const result = await replay(entryTask, {
    ...order,
    paidAmount: "124.30",
    items: [
      {
        name: "合成键盘",
        paidAmount: "24.30",
        imageRegion: { x: 640, y: 120, width: 230, height: 130 },
      },
      { name: "合成支架", imageRegion: [550, 90, 800, 300] },
    ],
  });
  expect(result).toMatchObject({
    reviewReason: "products",
    orderTotalCents: 12430,
    purchasePriceCents: 2430,
    suggestedCategoryId: "peripheral",
    imageRegion: { x: 0.64, y: 0.12, width: 0.23, height: 0.13 },
  });
  expect(selectEntry(result, 1)).toMatchObject({
    name: "合成支架",
    purchasePriceCents: null,
    imageRegion: { x: 0.09, y: 0.55, width: 0.21, height: 0.25 },
  });
});
it("removes sensitive fields, unsafe crops and invalid values without losing rows", async () => {
  const result = await replay(entryTask, {
    ...order,
    channel: "测试平台",
    storeName: "收货地址 合成小区",
    paidAmount: "-1",
    paidDate: "2026-02-30",
    sensitiveRegions: [[10, 20, 55, 70]],
    items: [
      {
        name: "甲 １３０-００００-００００",
        skuSpec: "订单号 SYNTH",
        imageRegion: [5, 0, 190, 310],
      },
      {
        name: "合成耳机",
        skuSpec: "name@example.invalid",
        imageRegion: [0, 0, 1000, 1000],
      },
      { name: "合成纸巾", imageRegion: [500, 400, 300, 550] },
    ],
  });
  expect(result.storeName).toBeNull();
  expect(result.candidates.map((c) => c.imageRegion)).toEqual([
    null,
    null,
    null,
  ]);
  expect(result.candidates[1].name).toBe("合成耳机");
  expect(JSON.stringify(result)).not.toMatch(/SYNTH|小区|１３０|example|02-30/);
});
it("refuses auto crop if exclusion data is malformed", async () => {
  const result = await replay(entryTask, {
    ...order,
    sensitiveRegions: [{}],
    items: [{ name: "商品", imageRegion: [0, 0, 300, 300] }],
  });
  expect(result.imageRegion).toBeNull();
});
it.each(["payment", "takeout"])(
  "preserves %s as one expense and matches the funding card locally",
  async (kind) => {
    const result = await replay(entryTask, {
      ...order,
      kind,
      paidAmount: "32.50",
      occurredTime: "12:15",
      quickPreset: "lunch",
      storeName: "合成餐厅",
      items: [{ name: "面条" }, { name: "米饭" }],
      paymentHint: { type: "debit", last4: "0123" },
    });
    expect(result).toMatchObject({
      itemKind: "instant",
      purchasePriceCents: 3250,
      occurredTime: "12:15",
      quickPreset: "lunch",
    });
    const context: PaymentContext = {
      currency: "CNY",
      accounts: [
        {
          id: "local-id",
          type: "debit",
          last4: "0123",
          archived: false,
          name: "local-only",
        },
      ],
      pots: [{ id: "pot", accountId: "local-id" }],
      balances: [
        { id: "b", potId: "pot", currency: "CNY" },
        { id: "foreign", potId: "pot", currency: "USD" },
      ],
    };
    expect(matchPaymentHint(result.paymentHint, context)).toEqual(["b"]);
    expect(
      matchPaymentHint({ type: "credit", last4: "0123" }, context),
    ).toEqual([]);
    expect(
      matchPaymentHint(result.paymentHint, {
        ...context,
        accounts: [{ ...context.accounts[0], archived: true }],
      }),
    ).toEqual([]);
    expect(
      matchPaymentHint(
        { type: "ewallet", wallet: "local-only" },
        { ...context, accounts: [{ ...context.accounts[0], type: "ewallet" }] },
      ),
    ).toEqual(["b"]);
  },
);
it("never applies transaction fields from a product photo", async () => {
  const value = await replay(entryTask, {
    ...order,
    kind: "photo",
    paidAmount: "123",
    channel: "合成渠道",
    items: [{ name: "合成键盘", paidAmount: "125" }],
  });
  expect(value).toMatchObject({
    recognitionMode: "product_photo",
    name: "合成键盘",
    channel: null,
    purchasePriceCents: null,
    purchaseDate: null,
  });
});
it("separates markets, omits invalid identities and clears conflicting holding amounts", async () => {
  const rows = await replay(holdingsTask, {
    holdings: [
      {
        market: "CN_A",
        symbol: "000001",
        shares: "12",
        name: "持有人 合成甲",
        avgCost: "10",
      },
      { market: "CN_A", symbol: "000001", shares: "13", avgCost: "10" },
      {
        market: "CN_FUND",
        symbol: "000001",
        shares: "0.123",
        avgCost: "1.3410",
      },
      { market: "US", symbol: "abc", shares: "1.2", avgCost: "2" },
      { market: "US", symbol: "ABC", shares: "1.20", avgCost: "3" },
      { market: "HK", symbol: "12345678901" },
    ],
  });
  expect(rows).toEqual([
    { market: "CN_A", symbol: "000001" },
    { market: "CN_FUND", symbol: "000001", shares: "0.123", avgCost: "1.3410" },
    { market: "US", symbol: "ABC", shares: "1.2" },
  ]);
});
it("requires same-currency, exact minor units for reference prices", async () => {
  for (const [amount, currency, expected] of [
    ["18.01", "CNY", 1801],
    ["1.234", "CNY", null],
    ["66", "JPY", 66],
    ["66.1", "JPY", null],
    ["-3", "USD", null],
    ["9007199254740991", "USD", null],
  ] as const)
    expect(await replay(itemPriceTask(currency), { amount, currency })).toEqual(
      expected,
    );
  expect(
    await replay(itemPriceTask("CNY"), { amount: "88", currency: "USD" }),
  ).toBeNull();
});

it("leaves contradictory amounts and mixed funding hints for review", async () => {
  const result = await replay(entryTask, {
    ...order,
    paidAmount: "35",
    paymentHint: { type: "debit", last4: "1234", wallet: "合成钱包" },
    items: [
      { name: "甲", paidAmount: "35" },
      { name: "乙", paidAmount: "8" },
    ],
  });
  expect(result.candidates.map((c) => c.purchasePriceCents)).toEqual([
    null,
    null,
  ]);
  expect(result.orderTotalCents).toBe(3500);
  expect(result.paymentHint).toBeNull();
});
it("does not project echoed credentials into a draft", async () => {
  await expect(
    replay(entryTask, { ...order, items: [{ name: "test-only" }] }),
  ).rejects.toThrow("VISION_BAD_RESPONSE");
});
it("rejects an unstructured price reply", async () => {
  await expect(
    replay(itemPriceTask("CNY"), { unrelated: true }),
  ).rejects.toThrow("VISION_BAD_RESPONSE");
});
