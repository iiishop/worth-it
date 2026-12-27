import { expect, it } from "vitest";
import { parseOrderScreenshot } from "../src/services/orderScreenshotParser";
import { screenshotPrice } from "../src/services/screenshotPrice";
import { applyScan, startDraft } from "../src/pages/workflow";

// Synthetic receipt. Arrays represent boxes on one baseline, strings separate lines.
function receipt(...rows: (string | string[])[]) {
  const lines = ["京东", "合成商品", ...rows].flatMap((row, i) => {
    const parts = typeof row === "string" ? [row] : row;
    return parts.map((text, k) => ({
      text,
      box: { x: 0.2 + k * 0.24, y: 0.1 + i * 0.065, width: 0.22, height: 0.04 },
    }));
  });
  const order = parseOrderScreenshot({
    imageWidth: 480,
    imageHeight: 800,
    lines,
  });
  return [
    screenshotPrice(order, "CNY"),
    applyScan(startDraft("2026-12-25"), order).paid,
  ];
}
for (const label of ["实付款", "到手价"]) {
  for (const unit of ["JPY", "USD", "HKD", "EUR", "GBP", "日元", "USD/CNY"]) {
    const key = label + "（" + unit + "）";
    const layouts = {
      inline: [key + " ¥47"],
      wrapped: [key, "¥47"],
      columns: [[key, "¥47"]],
      separate: [label, unit, "¥47"],
      suffix: [label + " ¥47", "（" + unit + "）"],
      competing: ["合计 ¥59", key, "¥47"],
      conflicting: [key, "¥47 CNY"],
    };
    for (const [layout, rows] of Object.entries(layouts)) {
      it(`${label} ${unit} ${layout} cannot become CNY`, () => {
        expect(receipt(...rows)).toEqual([null, ""]);
      });
    }
  }
  for (const n of [47, 91]) {
    it(`${label} CNY remains payable independently of fee ${n}`, () => {
      expect(
        receipt(label + "（人民币）", "¥47", "运费 ¥" + n + " JPY"),
      ).toEqual([4700, "47.00"]);
    });
  }
  for (const source of ["人民币", "CNY"]) {
    const key = label + "（" + source + "）";
    for (const [layout, rows] of Object.entries({
      inline: [key + " ¥47"],
      wrapped: [key, "¥47"],
      columns: [[key, "¥47"]],
      competing: ["合计 ¥59", key, "¥47"],
    })) {
      it(`${label} ${source} ${layout} keeps the selected amount`, () => {
        expect(receipt(...rows)).toEqual([4700, "47.00"]);
      });
    }
  }
}
