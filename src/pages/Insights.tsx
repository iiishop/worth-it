import { EyeButton } from "./pay/Privacy";
import { Assets, type AssetProps } from "./Assets";
import { purchase } from "../domain/currency";
import { Living } from "./Living";
import { isDurable } from "../domain/model";
import { StatsFilter, type Range } from "./StatsFilter";

import { Portfolio, Ownership, Popular } from "./Portfolio";
import { useLayoutEffect, useRef, useEffect, useMemo, useState } from "react";

import {
  SlidersHorizontal,
  Check,
  ChevronRight,
  ChartNoAxesColumn,
} from "lucide-react";
import {
  categoryStyle,
  Choice,
  Count,
  Cover,
  Mark,
  Money,
  ItemDaily,
} from "../components/Parts";
import { cost, summary } from "../domain/cost";
import type { ItemRecord } from "../domain/model";
import { pulse } from "../services/haptics";

import type { Snapshot } from "./Home";

export type Slice = { label: string; matches: (item: ItemRecord) => boolean };
type Props = AssetProps & {
  owner: string;
  selectOwner: (id: string) => void;
  data: Snapshot;
  today: string;
  openFlow: (id: string) => void;
  open: (id: string) => void;
  show: (s: Slice) => void;
  add: () => void;
};
type Group = ReturnType<typeof summary>["categories"][number] & {
  name: string;
  color: string;
};
function Bar({ ratio, color }: { ratio: number; color?: string }) {
  return (
    <span className="track">
      <span style={{ width: ratio * 100 + "%", background: color }} />
    </span>
  );
}
function Rows({
  items,
  mode,
  open,
  today,
}: Pick<Props, "today" | "open"> & { items: ItemRecord[]; mode: string }) {
  const rank = ["daily", "days", "price"].includes(mode);
  return (
    <div className="rankRows">
      {items.map((i, n) => {
        const c = cost(i, today);
        const ratio =
          mode === "daily"
            ? 1 - n * 0.2
            : mode === "days"
              ? c.days / cost(items[0], today).days
              : purchase(i) / (purchase(items[0]) || 1);
        return (
          <button key={i.id} className="rankRow" onClick={() => open(i.id)}>
            {rank && <small>{n + 1}</small>}
            <Cover category={i.categoryId} image={i.imageDataUrl} />
            <span className="rankBody">
              <span className="between">
                <span>{i.name}</span>
                {mode === "days" ? (
                  c.days + " 天"
                ) : mode === "daily" ? (
                  <ItemDaily {...c} />
                ) : (
                  <Money currency={i.currency} value={i.purchasePrice} />
                )}
              </span>
              {i.currency !== i.baseCurrency && (
                <small className="fxAmount">
                  {i.currency} · 折合 <Money value={purchase(i)} />
                </small>
              )}
              {rank ? <Bar ratio={ratio} /> : <small>{i.purchaseDate}</small>}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function Insights({
  owner,
  selectOwner,
  data: raw,
  active,
  assets,
  tell,
  layer,
  today,
  open,
  openFlow,
  show,
  add,
}: Props) {
  const [view, switchView] = useState("goods");
  const enabled = raw.settings.investmentsEnabled;
  useLayoutEffect(() => {
    if (!enabled && view === "assets") switchView("all");
  }, [view, enabled]);
  const data = useMemo(
    () => ({ ...raw, items: raw.items.filter(isDurable) }),
    [raw],
  );
  const [scope, status] = useState("active"),
    [time, span] = useState("year"),
    [rank, sort] = useState("daily");
  const [category, select] = useState<Group>(),
    [year, drill] = useState(""),
    [period, pick] = useState("");
  const thisYear = today.slice(0, 4),
    current = time === "year" ? thisYear : year;
  const [filtering, filter] = useState(false);
  const [ledger, setLedger] = useState<{ range: Range; tag: string }>({
    range: "month",
    tag: "",
  });
  const [tag, setTag] = useState("");
  const pool = useMemo(
    () =>
      data.items.filter(
        (i) =>
          i.purchaseDate <= today &&
          (scope === "all" || i.status === "active") &&
          (time === "all" || i.purchaseDate.startsWith(thisYear)),
      ),
    [data, today, scope, time, thisYear],
  );
  const { items, stats, groups, byId, longest } = useMemo(() => {
    const items = pool.filter(
      (i) => (!owner || i.ownerId === owner) && (!tag || i.tags.includes(tag)),
    );
    let stats;
    try {
      stats = summary(items, today);
    } catch {
      return { items };
    }
    const cats = new Map(data.categories.map((c) => [c.id, c]));
    const groups = stats.categories
      .sort((a, b) => b.amount - a.amount)
      .map((g) => {
        const c = cats.get(g.categoryId)!;
        return { ...g, name: c.name, color: categoryStyle(c)[1] };
      });
    const byId = new Map(items.map((i) => [i.id, i]));
    const longest = items
      .map((i) => ({ i, days: cost(i, today).days }))
      .sort((a, b) => b.days - a.days)
      .slice(0, 5)
      .map((e) => e.i);
    return { items, stats, groups, byId, longest };
  }, [data, today, pool, owner, tag]);
  const selected = groups?.find((g) => g.categoryId === category?.categoryId);
  const [notice, say] = useState("");
  useEffect(() => {
    if (category && !selected) {
      say("范围内没有" + category.name + "，已显示全部");
      select(undefined);
    }
    if (!items.length || (period && !period.startsWith(current))) pick("");
    if (year && !items.some((i) => i.purchaseDate.startsWith(year))) {
      drill("");
      pick("");
    }
  }, [category, selected, year, items, period, current]);
  function choose(g: Group) {
    say("");
    select(g === selected ? undefined : g);
    pulse();
  }
  function reset() {
    pick("");
    drill("");
    say("");
  }
  const range =
    (scope === "active" ? "在役" : "全部状态") +
    " · " +
    (time === "year" ? thisYear + " 年" : "全部时间");
  function details(
    mode: string,
    label: string,
    match: (i: ItemRecord) => boolean,
  ) {
    const list = items.filter(match);
    return list.length ? (
      <div>
        <div className="between">
          <strong>
            {label} · {list.length} 件
          </strong>
          <button
            onClick={() =>
              show({
                label:
                  range +
                  " · " +
                  (mode === "period" && year && period ? year + " 年 " : "") +
                  label,
                matches: (i) =>
                  isDurable(i) &&
                  (!owner || i.ownerId === owner) &&
                  (!tag || i.tags.includes(tag)) &&
                  (scope === "all" || i.status === "active") &&
                  (time === "all" || i.purchaseDate.startsWith(thisYear)) &&
                  match(i),
              })
            }
          >
            在物品库查看
            <ChevronRight size={16} />
          </button>
        </div>
        <Rows items={list} mode={mode} open={open} today={today} />
      </div>
    ) : (
      <p>本月没有购入记录</p>
    );
  }
  const amounts = new Map<string, number>();
  for (const m of stats?.months ?? []) {
    const key = current ? m.month : m.month.slice(0, 4);
    amounts.set(key, (amounts.get(key) ?? 0) + m.amount);
  }
  const dates = current
    ? Array.from(
        { length: 12 },
        (_, i) => current + "-" + String(i + 1).padStart(2, "0"),
      )
    : [...amounts.keys()];
  const trend = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, number>());
  const key = JSON.stringify([scope, time, current, tag, owner]);
  const last = dates.reduce(
    (n, k, i) => ((amounts.get(k) ?? 0) > 0 ? i : n),
    -1,
  );
  const anchor =
    last < 0 ? dates.reduce((n, k, i) => (amounts.has(k) ? i : n), -1) : last;
  useLayoutEffect(() => {
    const el = trend.current;
    if (!el) return;
    function align() {
      if (!el?.clientWidth) return;
      const n = positions.current.get(key) ?? anchor;
      const bar = el.children[n] as HTMLElement | undefined;
      if (bar)
        el.scrollLeft = bar.offsetLeft + (bar.offsetWidth - el.clientWidth) / 2;
    }
    align();
    const observer = new ResizeObserver(align);
    observer.observe(el);
    return () => observer.disconnect();
  }, [key, !!items.length, anchor]);
  const max = Math.max(1, ...dates.map((k) => amounts.get(k) ?? 0));
  const label = (k: string) =>
    current ? Number(k.slice(-2)) + " 月" : k + " 年";
  const top = (ids: string[]) => ids.slice(0, 5).map((id) => byId!.get(id)!);
  return (
    <>
      <header className="pageHead">
        <h1>统计</h1>
        <EyeButton />
        {view !== "assets" && (
          <button
            aria-label="统计筛选"
            onClick={() => {
              filter(true);
              pulse();
            }}
          >
            <SlidersHorizontal size={19} />
          </button>
        )}
      </header>
      {filtering && (
        <StatsFilter
          initial={{
            owner,
            tag: view === "goods" ? tag : ledger.tag,
            time,
            scope,
            range: ledger.range,
          }}
          goods={view === "goods"}
          items={
            view === "goods"
              ? data.items
              : [
                  ...raw.items.filter((i) => !i.isReceivedGift),
                  ...raw.flows.filter((f) => f.direction === "living"),
                ]
          }
          close={() => filter(false)}
          apply={(f) => {
            selectOwner(f.owner);
            if (view === "goods") {
              if (time !== f.time) reset();
              span(f.time);
              status(f.scope);
              setTag(f.tag);
              say("");
            } else setLedger({ range: f.range, tag: f.tag });
          }}
        />
      )}
      <Choice
        style="textAxis"
        label="统计视角"
        value={view}
        select={switchView}
        options={[
          ["goods", "好物", "好物视角"],
          ["all", "总账", "总账视角"],
          ...(enabled
            ? [["assets", "净资产", "净资产视角"] as [string, string, string]]
            : []),
        ]}
      />
      {enabled && view === "assets" && (
        <Assets
          key={raw.settings.baseCurrency}
          active={active}
          assets={assets}
          tell={tell}
          layer={layer}
          data={raw}
          today={today}
        />
      )}
      <div hidden={view !== "all"}>
        <Living
          openFlow={openFlow}
          active={view === "all"}
          data={raw}
          today={today}
          owner={owner}
          {...ledger}
          open={open}
        />
      </div>
      <div hidden={view !== "goods"} className="stack insights">
        {!data.items.length && (
          <button
            className="soft"
            onClick={() => {
              pulse();
              switchView("all");
            }}
          >
            查看总账
          </button>
        )}
        <small className="scopeLine">
          {data.owners.find((o) => o.id === owner)?.name ?? "全部归属"} ·{" "}
          {range} · 按购买日期 · {items.length} 件
          {tag && (
            <button className="tag" onClick={() => setTag("")}>
              #{tag} ×
            </button>
          )}
        </small>
        {notice && <small role="status">{notice}</small>}
        {!stats ? (
          <em>合计超出显示范围，请核对金额</em>
        ) : (
          <>
            <div className="kpi totals" aria-live="polite">
              <div>
                <small>总投入</small>
                <Money value={stats.investment} />
              </div>
              <div>
                <small>净成本</small>
                <Money value={stats.net} />
              </div>
              <div>
                <small>
                  {scope === "all" && time === "all" && !owner && !tag
                    ? "全库"
                    : "范围"}
                  日均
                </small>
                <Money daily value={stats.daily} />
              </div>
              <div>
                <small>在役件数</small>
                <b>
                  <Count n={stats.active} />
                </b>
              </div>
            </div>
            {!items.length ? (
              <section className="empty">
                <ChartNoAxesColumn size={42} />
                <h2>这个范围还没有物品</h2>
                <p>暂无可比较的物品</p>
                {data.items.length && (scope !== "all" || time !== "all") ? (
                  <button
                    className="soft"
                    onClick={() => {
                      reset();
                      span("all");
                      status("all");
                      pulse();
                    }}
                  >
                    查看全部时间 · 全部状态
                  </button>
                ) : (
                  <button className="primary" onClick={add}>
                    去记一物
                  </button>
                )}
              </section>
            ) : (
              <>
                <section className="paper stack">
                  <div className="between">
                    <h2>分类投入</h2>
                    {selected ? (
                      <button onClick={() => choose(selected)}>清除选择</button>
                    ) : (
                      <small>按购入金额</small>
                    )}
                  </div>
                  <div>
                    {!stats.investment && <small>暂无可计算的占比</small>}
                    {groups.map((g) => (
                      <button
                        key={g.categoryId}
                        className="shareRow"
                        aria-pressed={g === selected}
                        onClick={() => choose(g)}
                      >
                        <span className="between">
                          <span className="row">
                            <Mark id={g.categoryId} />
                            {g.name}
                            {selected === g && <Check size={16} />}
                          </span>
                          <Money value={g.amount} />
                          <small>
                            {stats.investment ? g.basisPoints / 100 + "%" : "—"}
                          </small>
                        </span>
                        <Bar ratio={g.basisPoints / 10000} color={g.color} />
                      </button>
                    ))}
                  </div>
                  {selected &&
                    details(
                      "category",
                      selected.name,
                      (i) => i.categoryId === selected.categoryId,
                    )}
                </section>
                <div className="topics">
                  {" "}
                  <Ownership
                    today={today}
                    rows={pool.filter((i) => !tag || i.tags.includes(tag))}
                    value={owner}
                    select={selectOwner}
                  />
                  <Portfolio items={items} today={today} open={open} />
                </div>{" "}
                <Popular
                  today={today}
                  rows={pool.filter((i) => !owner || i.ownerId === owner)}
                  value={tag}
                  select={setTag}
                />
                <section className="paper stack">
                  <div className="between">
                    <h2>消费趋势</h2>
                    {year ? (
                      <button
                        onClick={() => {
                          reset();
                          pulse();
                        }}
                      >
                        返回年度
                      </button>
                    ) : (
                      <small>
                        {current ? current + " 年" : "按年 · 点年份看月份"}
                      </small>
                    )}
                  </div>
                  <div
                    className="trend"
                    key={key}
                    ref={trend}
                    onScroll={(e) => {
                      const el = e.currentTarget;
                      if (el.clientWidth && el.scrollWidth > el.clientWidth)
                        positions.current.set(
                          key,
                          el.scrollLeft <= 1
                            ? 0
                            : el.scrollLeft + el.clientWidth >=
                                el.scrollWidth - 1
                              ? el.children.length - 1
                              : Math.floor(
                                  (el.scrollLeft + el.clientWidth / 2) /
                                    el.children[0].clientWidth,
                                ),
                        );
                    }}
                  >
                    {dates.map((k) => (
                      <button
                        key={k}
                        aria-pressed={period === k}
                        onClick={() => {
                          pulse();
                          if (!current) {
                            drill(k);
                            pick("");
                          } else pick(period === k ? "" : k);
                        }}
                      >
                        <span className="axis">
                          <span
                            style={{
                              height: (100 * (amounts.get(k) ?? 0)) / max + "%",
                            }}
                          />
                        </span>
                        {label(k)}
                      </button>
                    ))}
                  </div>
                  {current && (
                    <div key={period} className="between periodBubble">
                      <b>
                        {current} 年{period && " " + label(period)}
                      </b>
                      <Money
                        value={
                          period
                            ? (amounts.get(period) ?? 0)
                            : dates.reduce(
                                (s, k) => s + (amounts.get(k) ?? 0),
                                0,
                              )
                        }
                      />
                    </div>
                  )}
                  {(period || year) &&
                    details(
                      "period",
                      period ? label(period) : year + " 年",
                      (i) => i.purchaseDate.startsWith(period || year),
                    )}
                </section>
                <section className="paper stack">
                  <div className="between">
                    <h2>最值</h2>
                    <small>
                      {rank === "daily" ? "排名" : "陪伴天数"} · Top 5
                    </small>
                  </div>
                  <Choice
                    label="最值排行"
                    value={rank}
                    style="sort"
                    options={[
                      ["daily", "日均最低"],
                      ["days", "陪伴最久"],
                    ]}
                    select={sort}
                  />
                  <Rows
                    items={
                      rank === "daily" ? top(stats.cheapestDaily) : longest
                    }
                    mode={rank}
                    open={open}
                    today={today}
                  />
                </section>
                <section className="paper stack">
                  <div className="between">
                    <h2>最贵单品</h2>
                    <small>购入价 · Top 5</small>
                  </div>
                  <Rows
                    items={top(stats.expensive)}
                    mode="price"
                    open={open}
                    today={today}
                  />
                </section>
              </>
            )}
          </>
        )}
      </div>
    </>
  );
}
