import { z } from "zod";
import { currency, type Currency } from "../../domain/currency";
import type { VisionTask } from "../vision/types";
import { amountField, minorUnits } from "./fields";

const schema = z.object({
  amount: amountField,
  currency: currency.nullable().catch(null),
});
export function itemPriceTask(
  target: Currency,
): VisionTask<number | null, z.infer<typeof schema>> {
  return {
    id: "item-price",
    regionMode: "none",
    outputSchema: schema,
    instruction:
      "提取当前商品明确的参考现价 amount（主币单位十进制字符串）及图中对应的 ISO 币种 currency。有多个商品、区间、冲突或币种不明时返回 null，不换汇。",
    parseOutput(raw) {
      return raw.currency === target ? minorUnits(raw.amount, target) : null;
    },
  };
}
