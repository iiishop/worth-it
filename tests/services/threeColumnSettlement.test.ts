import { it, expect } from "vitest";
import { parseOrderScreenshot } from "../../src/services/orderScreenshotParser";
for (const inverted of [true, false])
  for (const mirrored of [true, false])
    for (const pending of [true, false])
      for (const conflict of [true, false]) {
        it(`three-column settlement, values first=${inverted}, reversed=${mirrored}, pending=${pending}, conflict=${conflict}`, () => {
          const table = [
            ["原价", "优惠", "实付"],
            ["95 元", "-12 元", conflict ? "87 元" : "83 元"],
          ];
          if (inverted) table.reverse();
          if (mirrored) table.forEach((r) => r.reverse());
          const r = parseOrderScreenshot({
            imageWidth: 974,
            imageHeight: 1740,
            lines: [["订单记录"], [pending ? "未付清" : "已付款"], ...table]
              .flatMap((row, i) =>
                row.map((text, j) => ({
                  text,
                  box: {
                    x: 0.05 + 0.31 * j,
                    y: 0.04 + i * 0.09,
                    width: 0.24,
                    height: 0.039,
                  },
                })),
              )
              .reverse(),
          });
          expect(r.evidence).toMatchObject({
            originalCents: 9500,
            discountCents: 1200,
          });
          expect(r.purchasePriceCents).toBe(pending || conflict ? null : 8300);
          if (pending) expect(r.evidence?.paymentStatus).toBe("unpaid");
          else expect(r.evidence?.arithmeticVerified).toBe(!conflict);
        });
      }
