import { expect, it } from "vitest";
import {
  parseOrderScreenshot,
  parseHoldingScreenshot,
} from "../src/services/orderScreenshotParser";
import { screenshotPrice } from "../src/services/screenshotPrice";

function raw(...texts: string[]) {
  return {
    imageWidth: 480,
    imageHeight: 800,
    lines: texts.map((text, i) => ({
      text,
      box: { x: 0.3, y: 0.1 + i * 0.055, width: 0.4, height: 0.03 },
    })),
  };
}
for (const n of [17, 362]) {
  for (const direction of ["before", "after"]) {
    for (const fee of [n, n + 1]) {
      it(`freight ${fee} ${direction} selected ${n} cannot justify JPY`, () => {
        const pair = [`到手价 ¥${n}`, `运费 ${fee} JPY`];
        const input = raw(
          "京东",
          "合成商品",
          ...(direction === "before" ? pair.reverse() : pair),
        );
        const order = parseOrderScreenshot(input);
        expect(order.purchasePriceCents).toBe(n * 100);
        expect(screenshotPrice(input, order, "JPY")).toBeNull();
      });
    }
  }
}
for (const holder of ["客户", "股东", "账户", "投资者"]) {
  for (const separator of ["：", " "]) {
    for (const pending of [true, false]) {
      it(`ownership ${holder} delimiter ${JSON.stringify(separator)} pending ${pending}`, () => {
        const input = raw(
          holder +
            "姓名" +
            separator +
            "合成乙" +
            (pending ? " | 资金账号：" : ""),
          "600321 持仓 17",
          "证券代码 600519",
          "持仓 10",
        );
        const rows = parseHoldingScreenshot(input);
        expect(rows.map((row) => row.symbol)).toEqual(
          pending ? ["600519"] : ["600321", "600519"],
        );
        expect(JSON.stringify(rows)).not.toContain("合成乙");
      });
    }
  }
}
