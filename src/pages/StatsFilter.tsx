import { useState } from "react";
import { Actions } from "../components/Actions";
import { Choice } from "../components/Parts";
import { OwnerChoice } from "./Labels";
import { pulse } from "../services/haptics";
import type { ItemRecord } from "../domain/model";
export type Range = "month" | "year" | "30d" | "all";
export const ranges: Record<Range, string> = {
  month: "本月",
  "30d": "近 30 天",
  year: "本年",
  all: "全部",
};
type Filters = {
  owner: string;
  tag: string;
  time: string;
  scope: string;
  range: Range;
};
export function StatsFilter({
  initial,
  items,
  goods,
  apply,
  close,
}: {
  initial: Filters;
  items: Pick<ItemRecord, "tags">[];
  goods: boolean;
  apply: (v: Filters) => void;
  close: () => void;
}) {
  const [f, set] = useState(initial);
  const tags = Array.from(new Set(items.flatMap((i) => i.tags)));
  return (
    <Actions title="统计筛选" dismissLabel="取消" close={close}>
      <div className="filterMenu stack">
        {!goods && <small>归属同时影响今日估算和历史账</small>}
        <OwnerChoice
          all
          value={f.owner}
          select={(owner) => set({ ...f, owner })}
        />
        {!goods && <small>日期和标签只筛历史账</small>}
        {goods ? (
          <>
            <Choice
              label="统计状态"
              value={f.scope}
              options={[
                ["active", "在役物品"],
                ["all", "全部含已出退役"],
              ]}
              select={(scope) => set({ ...f, scope })}
            />
            <Choice
              label="购买范围"
              options={[
                ["year", "今年"],
                ["all", "全部时间"],
              ]}
              value={f.time}
              select={(time) => set({ ...f, time })}
            />
          </>
        ) : (
          <Choice
            label="总账范围"
            options={Object.entries(ranges)}
            value={f.range}
            select={(range) => set({ ...f, range: range as Range })}
          />
        )}
        <Choice
          label={goods ? "统计标签" : "总账标签"}
          value={f.tag}
          select={(tag) => set({ ...f, tag })}
          options={[
            ["", "全部标签"],
            ...tags.map((t): [string, string] => [t, "#" + t]),
          ]}
        />
        <div className="between">
          <button
            onClick={() =>
              set({
                owner: "",
                tag: "",
                time: "year",
                scope: "active",
                range: "month",
              })
            }
          >
            重置
          </button>
          <button
            className="primary"
            onClick={() => {
              apply(f);
              pulse();
              close();
            }}
          >
            应用
          </button>
        </div>
      </div>
    </Actions>
  );
}
