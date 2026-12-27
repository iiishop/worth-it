import { Living } from "./Living";
import { isDurable } from "../domain/model";
import { useId } from "react";
import { OwnerChoice } from "./Labels";
import { Portfolio, Ownership, Popular } from "./Portfolio";
import { useLayoutEffect, useRef, useEffect, useMemo, useState } from "react";
import { motion } from "motion/react";
import { Check, ChevronRight, ChartNoAxesColumn } from "lucide-react";
import {
  categoryStyle,
  Choice,
  Count,
  Cover,
  Mark,
  Money,
  ItemDaily,
  shared,
} from "../components/Parts";
import { cost, summary } from "../domain/cost";
import type { ItemRecord } from "../domain/model";
import { pulse } from "../services/haptics";
import { cardExpandSpring, controlSpring, useQuiet } from "../theme/motion";
import type { Snapshot } from "./Home";

export type Slice = { label: string; matches: (item: ItemRecord) => boolean };
type Props = {
  owner: string;
  selectOwner: (id: string) => void;
  data: Snapshot;
  today: string;
  open: (id: string, source: string) => void;
  show: (s: Slice) => void;
  add: () => void;
};
type Group = ReturnType<typeof summary>["categories"][number] & {
  name: string;
  color: string;
};
function Ring({
  groups,
  selected,
  total,
  choose,
}: {
  groups: Group[];
  selected?: Group;
  total: number;
  choose: (g: Group) => void;
}) {
  const gradient = useId();
  const quiet = useQuiet(),
    amount = selected?.amount ?? total;
  const outside = amount >= 1000000 || (selected?.name.length ?? 0) > 6;
  let angle = -Math.PI / 2;
  const center = (
    <div className={outside ? "ringBelow" : "ringCenter"}>
      <small>{selected?.name ?? "总投入"}</small>
      <Money value={amount} />
      {selected && <small>{selected.basisPoints / 100}%</small>}
    </div>
  );
  if (!total) return <p>暂无可计算的占比</p>;
  return (
    <div className="donut">
      <svg width="196" height="196" viewBox="0 0 196 196" aria-hidden>
        {groups.map((g, index) => {
          const arc = (g.amount / total) * 2 * Math.PI,
            mid = angle + arc / 2,
            start = angle;
          angle += arc;
          if (!arc) return null;
          const move = selected === g ? 6 : 0;
          return (
            <motion.g
              key={g.categoryId}
              animate={{ x: move * Math.cos(mid), y: move * Math.sin(mid) }}
              transition={quiet ? { duration: 0 } : controlSpring}
            >
              <defs>
                <linearGradient id={gradient + index} x2="1" y2="1">
                  <stop stopColor={g.color} />
                  <stop offset="1" stopColor={g.color} stopOpacity=".62" />
                </linearGradient>
              </defs>
              <motion.circle
                initial={quiet ? false : { strokeDasharray: "0 500" }}
                animate={{
                  strokeDasharray:
                    Math.max(0, arc * 78 - (arc === Math.PI * 2 ? 0 : 2)) +
                    " 500",
                }}
                transition={{ duration: quiet ? 0 : 0.42 }}
                cx="98"
                cy="98"
                r="78"
                fill="none"
                stroke={"url(#" + gradient + index + ")"}
                strokeWidth="22"
                transform={"rotate(" + (start * 180) / Math.PI + " 98 98)"}
                onClick={() => choose(g)}
              />
            </motion.g>
          );
        })}
      </svg>
      {center}
    </div>
  );
}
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
  const quiet = useQuiet(),
    rank = ["daily", "days", "price"].includes(mode);
  return (
    <div className="rankRows">
      {items.map((i, n) => {
        const origin = "stats/" + mode + "/" + i.id,
          c = cost(i, today);
        const ratio =
          mode === "daily"
            ? 1 - n * 0.2
            : mode === "days"
              ? c.days / cost(items[0], today).days
              : i.purchasePrice / (items[0].purchasePrice || 1);
        return (
          <motion.button
            key={i.id}
            className="rankRow"
            layoutId={quiet ? undefined : shared(origin)}
            transition={cardExpandSpring}
            onClick={() => open(i.id, origin)}
          >
            {rank && <small>{n + 1}</small>}
            <Cover id={origin} category={i.categoryId} image={i.imageDataUrl} />
            <span className="rankBody">
              <span className="between">
                <motion.span
                  layout="position"
                  layoutId={quiet ? undefined : shared(origin, "title")}
                  transition={cardExpandSpring}
                >
                  {i.name}
                </motion.span>
                {mode === "days" ? (
                  c.days + " 天"
                ) : mode === "daily" ? (
                  <ItemDaily {...c} />
                ) : (
                  <Money value={i.purchasePrice} />
                )}
              </span>
              {rank ? <Bar ratio={ratio} /> : <small>{i.purchaseDate}</small>}
            </span>
          </motion.button>
        );
      })}
    </div>
  );
}

export function Insights({
  owner,
  selectOwner,
  data: raw,
  today,
  open,
  show,
  add,
}: Props) {
  const [view, switchView] = useState("goods");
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
      <header>
        <h1>统计</h1>
        {view === "goods" && <small>按购买日期 · {items.length} 件</small>}
      </header>
      <Choice
        style="strip modes"
        label="统计视角"
        value={view}
        select={switchView}
        options={[
          ["goods", "好物视角"],
          ["all", "总账视角"],
        ]}
      />
      <div hidden={view !== "all"}>
        <Living
          active={view === "all"}
          data={raw}
          today={today}
          owner={owner}
          selectOwner={selectOwner}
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
        <OwnerChoice all value={owner} select={selectOwner} />
        {tag && (
          <button className="tag" onClick={() => setTag("")}>
            #{tag} ×
          </button>
        )}
        <Choice
          label="统计状态"
          style="sort"
          options={[
            ["active", "在役物品"],
            ["all", "全部含已出退役"],
          ]}
          value={scope}
          select={(s) => {
            status(s);
            say("");
          }}
        />
        <Choice
          label="购买范围"
          style="sort"
          options={[
            ["year", "今年"],
            ["all", "全部时间"],
          ]}
          value={time}
          select={(s) => {
            if (time !== s) reset();
            span(s);
          }}
        />
        {notice && <small role="status">{notice}</small>}
        {!stats ? (
          <em>合计超出显示范围，请核对金额</em>
        ) : (
          <>
            <div className="portfolio">
              <div className="paper metrics kpi" aria-live="polite">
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
              <Ownership
                today={today}
                rows={pool.filter((i) => !tag || i.tags.includes(tag))}
                value={owner}
                select={selectOwner}
              />
              <Portfolio items={items} today={today} open={open} />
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
                  <Ring
                    groups={groups}
                    total={stats.investment}
                    selected={selected}
                    choose={choose}
                  />
                  <div>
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
                          <small>{g.basisPoints / 100}%</small>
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
