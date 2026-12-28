import { it, expect } from "vitest";
import {
  applyScan,
  edit,
  startDraft,
  scanChoice,
  confirmScanPrice,
} from "../src/pages/workflow";
import { parseOrderScreenshot } from "../src/services/orderScreenshotParser";
import { draft } from "../src/pages/position";
import { normalizeOcr } from "../src/services/photo";
const raw = {
  imageWidth: 600,
  imageHeight: 900,
  lines: ["支付成功", "青禾小铺", "实付 ¥28.00", "付款时间2026-11-2712:05"].map(
    (text, i) => ({
      text,
      box: { x: 0.1, y: 0.1 + i * 0.08, width: 0.65, height: 0.05 },
    }),
  ),
};
it("preserves a compact timestamp and requires a currency decision before applying ¥", () => {
  const result = parseOrderScreenshot(normalizeOcr(raw));
  expect(result).toMatchObject({
    purchaseDate: "2026-11-27",
    occurredTime: "12:05",
    purchasePriceCents: 2800,
  });
  const d = applyScan(startDraft("2026-12-27"), result);
  expect(d.paid).toBe("");
  expect(confirmScanPrice(d, result).paid).toBe("28.00");
  expect(confirmScanPrice(edit(d, { paid: "15" }), result).paid).toBe("15");
});
it("switches only the selected order, preserves edits and drops previous evidence", () => {
  const r = parseOrderScreenshot(raw);
  const one = scanChoice(r, {
    name: "秋山",
    purchasePriceCents: 1300,
    priceCurrency: "CNY",
    sourceBoxes: [],
  });
  const first = applyScan(startDraft("2026-12-27"), one);
  const two = scanChoice(r, {
    name: "昼云",
    purchasePriceCents: null,
    sourceBoxes: [],
  });
  expect(applyScan(edit(first, { name: "手改" }), two)).toMatchObject({
    name: "手改",
    paid: "",
  });
  expect(two.evidence).toBeUndefined();
});
it("keeps a holding's explicit currency without treating market value as close", () => {
  expect(
    draft(undefined, {
      symbol: "AB",
      market: "US",
      currency: "EUR",
      marketValue: "65",
    }),
  ).toMatchObject({ currency: "EUR", price: "", selected: false });
});
it("does not import matching numbers with conflicting currency evidence", () => {
  const result = parseOrderScreenshot({
    ...raw,
    lines: [
      "账单详情",
      "支付成功",
      "-28.00元",
      "实付 USD 28.00",
      "付款时间 2026-11-27 12:05",
    ].map((text, i) => ({
      text,
      box: { x: 0.1, y: 0.1 + i * 0.08, width: 0.65, height: 0.05 },
    })),
  });
  expect(result.priceCurrency).toBeUndefined();
  expect(applyScan(startDraft("2026-12-27"), result).paid).toBe("");
});
it("maps sideways lines to upright source coordinates", () => {
  const data = { ...raw, rotation: -90 as const };
  const out = normalizeOcr(data);
  expect(out.imageWidth).toBe(raw.imageHeight);
  expect(out.lines[0].box).toMatchObject({ x: 0.1, width: 0.05, height: 0.65 });
  expect(out.lines[0].box.y).toBeCloseTo(0.25);
});
it.each(["CNY", "USD", "HKD", "EUR", "GBP"])(
  "keeps a separate %s discount cell with its label",
  (unit) => {
    const cell = (text: string, x: number, y: number) => ({
      text,
      box: { x, y, width: 0.24, height: 0.04 },
    });
    const lines = [
      cell("支付成功", 0.35, 0.06),
      cell("松柏食堂", 0.1, 0.21),
      ...["商品金额", "商家优惠", "实付金额"].flatMap((label, i) => [
        cell(label, 0.1, 0.32 + i * 0.1),
        cell(
          [unit + " 32.00", "-" + unit + " 4.00", unit + " 28.00"][i],
          0.68,
          0.32 + i * 0.1,
        ),
      ]),
      cell("付款时间 2026-12-27 12:05", 0.1, 0.65),
    ];
    expect(parseOrderScreenshot({ ...raw, lines })).toMatchObject({
      purchasePriceCents: 2800,
      priceCurrency: unit,
    });
    expect(
      parseOrderScreenshot({
        ...raw,
        lines: [...lines, cell("-" + unit + " 4.00", 0.65, 0.76)],
      }).purchasePriceCents,
    ).toBeNull();
  },
);
it.each(["已全额退款", "已部分退款", "尚未支付"])(
  "never uses a settlement veto as the merchant: %s",
  (status) => {
    const lines = [
      status,
      "松柏食堂",
      "实付金额 CNY 28.00",
      "付款时间 2026-12-27 12:05",
    ].map((text, i) => ({
      text,
      box: { x: 0.1, y: 0.08 + i * 0.13, width: 0.5, height: 0.04 },
    }));
    expect(parseOrderScreenshot({ ...raw, lines })).toMatchObject({
      name: "松柏食堂",
      purchasePriceCents: null,
    });
  },
);
