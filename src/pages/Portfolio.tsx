import { useContext, useState } from "react";
import { motion } from "motion/react";
import { Display, Money, Choice, shared, Cover } from "../components/Parts";
import { Owner } from "./Labels";
import { computePortfolioValuation } from "../domain/valuation";
import type { ItemRecord } from "../domain/model";
import { summary } from "../domain/cost";
import { pulse } from "../services/haptics";
import { useQuiet } from "../theme/motion";

export function Portfolio({
  items,
  today,
  open,
}: {
  items: ItemRecord[];
  today: string;
  open: (id: string, origin: string) => void;
}) {
  const [mode, set] = useState<"premium" | "retention">("retention");
  const quiet = useQuiet();
  const v = computePortfolioValuation(items, today, mode);
  if (!v.totalActiveCount) return null;
  return (
    <section className="valuation">
      <div className="between">
        <h2>在役估值</h2>
        <small>
          已填现价 {v.pricedActiveCount} / {v.totalActiveCount} 件
        </small>
      </div>
      {!v.pricedActiveCount ? (
        <p>为在役物品填写现价，查看保值情况</p>
      ) : (
        <>
          <div className="market">
            <Money value={v.totalCurrentMarketCents} />
            <small>估算市值 · 仅计已填现价</small>
          </div>
          <div className="between">
            <small>
              对应原价 <Money value={v.totalOriginalCents} />
            </small>
            <small>
              账面涨跌 <Money value={v.totalDeltaCents} />
            </small>
          </div>
          {v.overallRetentionRate !== null && (
            <div className="between">
              <span className="track grow">
                <span
                  style={{ width: Math.min(100, v.overallRetentionRate) + "%" }}
                />
              </span>
              保值 {v.overallRetentionRate.toFixed(1)}%
            </div>
          )}
          <details>
            <summary>保值与溢价榜</summary>
            <Choice
              style="sort"
              label="估值排行"
              value={mode}
              select={(v) => set(v === "premium" ? "premium" : "retention")}
              options={[
                ["retention", "最保值"],
                ["premium", "买最值"],
              ]}
            />
            {v.mostValueRetainingTop.slice(0, 5).map((row) => {
              const item = items.find((i) => i.id === row.id)!,
                origin = "valuation/" + item.id;
              return (
                <motion.button
                  key={row.id}
                  className="rankRow"
                  layoutId={quiet ? undefined : shared(origin)}
                  onClick={() => open(item.id, origin)}
                >
                  <Cover
                    id={origin}
                    category={item.categoryId}
                    image={item.imageDataUrl}
                  />
                  <span className="grow">{item.name}</span>
                  {mode === "premium" ? (
                    <Money value={row.priceDeltaCents} />
                  ) : (
                    row.retentionRate?.toFixed(1) + "%"
                  )}
                </motion.button>
              );
            })}
            {!v.mostValueRetainingTop.length && (
              <small>零元购入不计算保值率</small>
            )}
          </details>
        </>
      )}
    </section>
  );
}
type Scope = {
  today: string;
  rows: ItemRecord[];
  value: string;
  select: (id: string) => void;
};
export function Ownership({ rows, value, select, today }: Scope) {
  const { owners } = useContext(Display);
  let stats;
  try {
    stats = summary(rows, today);
  } catch {
    return <em>归属合计超出显示范围</em>;
  }
  const total = stats.investment;
  const breakdown = new Map(stats.ownerBreakdown.map((o) => [o.ownerId, o]));
  const rate = (id: string) => (breakdown.get(id)?.basisPoints ?? 0) / 100;
  return (
    <details className="breakdown">
      <summary>
        自用 /{" "}
        {owners.length === 2 && owners[1]?.name === "送女朋友"
          ? "送礼"
          : "其他归属"}
        {value && " · 与全部归属对比"}
      </summary>
      {!!total && (
        <div className="split">
          <span style={{ width: rate("self") + "%" }} />
        </div>
      )}
      {owners.map((o) => (
        <button
          key={o.id}
          className="between ownerLine"
          aria-pressed={o.id === value}
          onClick={() => {
            pulse();
            select(o.id === value ? "" : o.id);
          }}
        >
          <Owner row={o} />
          <small>{breakdown.get(o.id)?.count ?? 0} 件</small>
          <Money value={breakdown.get(o.id)?.investment ?? 0} />
          {total > 0 && rate(o.id) + "%"}
        </button>
      ))}
      {value && <button onClick={() => select("")}>看全部</button>}
    </details>
  );
}
export function Popular({ rows, value, select, today }: Scope) {
  const [mode, set] = useState("amount");
  let tags;
  try {
    tags = summary(rows, today).tagBreakdown;
  } catch {
    return <em>标签合计超出显示范围</em>;
  }
  if (!tags.length) return null;
  return (
    <details className="breakdown">
      <summary>热门标签 · {tags.length}</summary>
      <Choice
        style="sort"
        label="热门标签排序"
        value={mode}
        select={set}
        options={[
          ["amount", "投入"],
          ["count", "件数"],
        ]}
      />
      {tags
        .sort((a, b) =>
          mode === "amount" ? b.investment - a.investment : b.count - a.count,
        )
        .slice(0, 5)
        .map(({ tag: t, ...v }) => (
          <button
            key={t}
            aria-pressed={value === t}
            className="ownerLine between"
            onClick={() => {
              pulse();
              select(t === value ? "" : t);
            }}
          >
            #{t}
            <small>{v.count} 件</small>
            <Money value={v.investment} />
          </button>
        ))}
      <small>一件物品可以有多个标签</small>
    </details>
  );
}
