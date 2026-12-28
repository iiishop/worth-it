import { z } from "zod";
import { decimal } from "../../domain/currency";
import type { HoldingRecord } from "../../domain/holdings";
import type { VisionTask } from "../vision/types";
import { safeText, textField } from "./fields";

export interface HoldingCandidate {
  market: HoldingRecord["market"];
  symbol: string;
  name?: string;
  shares?: string;
  avgCost?: string;
}
const symbols = {
  CN_A: /^(?:[03468]\d{5}|92\d{4})$/,
  HK: /^\d{5}$/,
  US: /^[A-Z]{1,6}(?:\.[A-Z])?$/,
  CN_FUND: /^\d{6}$/,
};
const row = z.object({
  market: z.enum(["CN_A", "HK", "US", "CN_FUND"]),
  symbol: z.string().trim().toUpperCase(),
  name: textField,
  shares: textField,
  avgCost: textField,
});
const schema = z.object({
  holdings: z.array(row.nullable().catch(null)).max(500),
});

function consensus(values: (string | null | undefined)[], numeric = false) {
  const present = values.filter((v): v is string => !!v);
  const keys = new Set(
    present.map((v) =>
      numeric && v.includes(".") ? v.replace(/0+$/, "").replace(/\.$/, "") : v,
    ),
  );
  return {
    value: keys.size === 1 ? present[0] : undefined,
    conflict: keys.size > 1,
  };
}

function parseOutput({ holdings }: z.infer<typeof schema>) {
  const groups = new Map<string, z.infer<typeof row>[]>();
  for (const item of holdings) {
    if (!item || !symbols[item.market].test(item.symbol)) continue;
    const key = item.market + ":" + item.symbol;
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  return Array.from(groups.values(), (group) => {
    const { market, symbol } = group[0];
    const result: HoldingCandidate = { market, symbol };
    const name = consensus(group.map((v) => safeText(v.name))).value;
    const shares = consensus(
      group.map((v) => v.shares),
      true,
    );
    const cost = consensus(
      group.map((v) => v.avgCost),
      true,
    );
    if (name) result.name = name;
    if (shares.value && decimal.safeParse(shares.value).success)
      result.shares = shares.value;
    if (
      !shares.conflict &&
      cost.value &&
      (decimal.safeParse(cost.value).success || /^0(?:\.0+)?$/.test(cost.value))
    )
      result.avgCost = cost.value;
    return result;
  });
}

export const holdingsTask: VisionTask<
  HoldingCandidate[],
  z.infer<typeof schema>
> = {
  id: "holdings",
  regionMode: "none",
  outputSchema: schema,
  parseOutput,
  instruction:
    "仅逐行读取当前持仓，不含自选、历史、成交或汇总。每行独立返回市场、证券代码（保留前导零）、名称、持有份额 shares 与单位平均成本 avgCost。数字按原精度十进制字符串，不带分隔符。不取可用数量、现价、市值或盈亏，不跨行补值。不确定填 null。",
};
