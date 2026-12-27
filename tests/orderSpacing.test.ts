import { expect, it } from "vitest";
import { parseOrderScreenshot } from "../src/services/orderScreenshotParser";
import { privateRows } from "../src/services/orderScreenshotPrivacy";

const display = "合成显示器 1920×1080";
function order(title: string, ...parts: string[]) {
  const lines = [
    "京东",
    title,
    ...parts,
    "实付款 ¥88",
    "下单时间 2026-01-01",
  ].map((text, i) => {
    const column = i >= 2 && i < 2 + parts.length;
    return {
      text,
      box: {
        x: column ? 0.84 : 0.32,
        y: 0.12 + i * 0.05,
        width: column ? 0.1 : 0.45,
        height: 0.026,
      },
    };
  });
  return { lines, imageWidth: 480, imageHeight: 800 };
}

for (const title of ["合成耳机", display]) {
  it.each(["×", "x", "X", "*", "Ｘ", "＊"])(
    title + " keeps a separate %s quantity under OCR spacing changes",
    (mark) => {
      for (const gap of ["", " ", "　", "\u00a0", "\u200b", "\t"]) {
        for (const digit of ["2", "２"]) {
          const input = order(title, mark + gap + digit);
          const result = parseOrderScreenshot(input);
          expect(result, JSON.stringify([mark, gap, digit])).toMatchObject({
            reviewReason: "quantity",
            purchasePriceCents: null,
            thumbnailCropBox: null,
          });
          if (title === display) {
            // The display resolution and count together look like a masked phone.
            expect(privateRows(input.lines).has(input.lines[1])).toBe(true);
            expect(result.name).toBeNull();
            expect(JSON.stringify(result)).not.toContain("1920");
          }
        }
      }
    },
  );
  it.each(["数量：2", "共 ２ 件", "× １ ０"])(
    title + " requires review for %s",
    (label) => {
      expect(parseOrderScreenshot(order(title, label))).toMatchObject({
        reviewReason: "quantity",
        purchasePriceCents: null,
        thumbnailCropBox: null,
      });
    },
  );
  it(title + " keeps a clear single item", () => {
    expect(parseOrderScreenshot(order(title, "共1件"))).toMatchObject({
      name: title,
      reviewReason: null,
      purchasePriceCents: 8800,
    });
  });
}
it.each(["×", "x", "＊"])("keeps a split masked %s count", (mark) => {
  expect(parseOrderScreenshot(order(display, mark, "２"))).toMatchObject({
    reviewReason: "quantity",
    purchasePriceCents: null,
    thumbnailCropBox: null,
  });
});
it("does not silently accept a masked resolution and quantity in one box", () => {
  expect(parseOrderScreenshot(order(display + " × 2"))).toMatchObject({
    reviewReason: "quantity",
    purchasePriceCents: null,
    thumbnailCropBox: null,
    name: null,
  });
});
