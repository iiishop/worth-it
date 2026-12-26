import { Labels, OwnerChoice } from "./Labels";
import { useState, useMemo, useRef } from "react";
import { motion, useInView } from "motion/react";
import { Archive, ChevronDown, PackageOpen } from "lucide-react";
import { cost, summary } from "../domain/cost";
import type { CategoryRecord, ItemRecord } from "../domain/model";
import { pulse } from "../services/haptics";
import { cardExpandSpring, controlSpring, useQuiet } from "../theme/motion";
import {
  Badge,
  Choice,
  Count,
  Cover,
  Mark,
  Money,
  ItemDaily,
  shared,
} from "../components/Parts";
import { statuses } from "./workflow";

export type Filter = {
  owner: string;
  tag: string;
  category: string;
  status: string;
  sort: string;
};
export function matches(i: ItemRecord, f: Filter) {
  return (
    (!f.owner || i.ownerId === f.owner) &&
    (!f.tag || i.tags.includes(f.tag)) &&
    (!f.category || f.category === i.categoryId) &&
    (!f.status || (f.status === "active") === (i.status === "active"))
  );
}
function totals(items: ItemRecord[], today: string) {
  try {
    return summary(items, today);
  } catch {
    return undefined;
  }
}
function Card({
  item,
  today,
  open,
}: {
  item: ItemRecord;
  today: string;
  open: (id: string) => void;
}) {
  const c = cost(item, today),
    quiet = useQuiet(),
    ref = useRef<HTMLButtonElement>(null),
    visible = useInView(ref);
  return (
    <motion.div
      className="cardPosition"
      layout={!quiet && visible ? "position" : false}
      transition={controlSpring}
    >
      <motion.button
        ref={ref}
        data-item-id={item.id}
        layoutId={quiet ? undefined : shared(item.id)}
        transition={cardExpandSpring}
        className="paper card"
        style={{ borderRadius: 20 }}
        onClick={() => open(item.id)}
      >
        <Cover
          id={item.id}
          category={item.categoryId}
          image={item.imageDataUrl}
        />
        <span className="info">
          <motion.span
            layout="position"
            layoutId={!quiet ? shared(item.id, "title") : undefined}
            transition={cardExpandSpring}
            className="title"
          >
            {item.name}
          </motion.span>
          <small className="meta">
            <Mark id={item.categoryId} />
            {item.channel}
            <span>{c.days ? "陪伴 " + c.days + " 天" : "待生效 · 0 天"}</span>
          </small>
          {item.status !== "active" && <small>{statuses[item.status]}</small>}
          <span className="rate">
            <ItemDaily {...c} />
          </span>
          <Badge {...c} />
          <Labels item={item} today={today} />
        </span>
      </motion.button>
    </motion.div>
  );
}

type Props = {
  temporary?: boolean;
  items: ItemRecord[];
  categories: CategoryRecord[];
  today: string;
  filter: Filter;
  update: (filter: Filter) => void;
  open: (id: string) => void;
};
export function Grid({
  temporary,
  items,
  categories,
  today,
  filter: f,
  update,
  open,
}: Props) {
  const [labels, toggle] = useState(false),
    [query, search] = useState("");
  const tags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const i of items)
      if (matches(i, { ...f, tag: "" }))
        for (const tag of i.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    return [...counts.keys()].sort((a, b) => counts.get(b)! - counts.get(a)!);
  }, [items, f]);
  const all = useMemo(
    () =>
      totals(
        items.filter((i) => !f.owner || i.ownerId === f.owner),
        today,
      ),
    [items, today, f.owner],
  );
  const scope = useMemo(
    () => items.filter((i) => matches(i, { ...f, category: "" })),
    [items, f.status, f.owner, f.tag],
  );
  const { rows, visible, future } = useMemo(() => {
    const rows = scope.filter((i) => matches(i, f)),
      visible = totals(rows, today);
    const metrics = new Map(rows.map((i) => [i.id, cost(i, today)]));
    const order =
      f.sort === "daily" ? visible?.cheapestDaily : visible?.expensive;
    const rank = new Map(order?.map((id, n) => [id, n]));
    rows.sort((a, b) => {
      const left = metrics.get(a.id)!,
        right = metrics.get(b.id)!;
      const tie = a.id.localeCompare(b.id);
      switch (f.sort) {
        case "daily":
          return (
            (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) ||
            Number(
              BigInt(left.net) * BigInt(right.days) -
                BigInt(right.net) * BigInt(left.days),
            ) ||
            tie
          );
        case "price":
          return (
            (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) ||
            b.purchasePrice - a.purchasePrice ||
            tie
          );
        case "days":
          return right.days - left.days || tie;
        default:
          return b.purchaseDate.localeCompare(a.purchaseDate) || tie;
      }
    });
    return {
      rows,
      visible,
      future: rows.filter((i) => i.purchaseDate > today).length,
    };
  }, [scope, f, today]);
  const count = (id: string) =>
    scope.filter((i) => i.purchaseDate <= today && (!id || id === i.categoryId))
      .length;
  const filtered = f.category || f.status || f.tag || f.owner;
  return (
    <>
      <header>
        <h1 tabIndex={-1}>记物</h1>
        <small>
          <Count n={rows.length - future} /> 件
          {future > 0 && " · " + future + " 件待生效"}
        </small>
      </header>
      <section className="paper metrics" aria-live="polite">
        <div>
          <small>{filtered ? "筛选投入" : "总投入"}</small>
          <Money value={visible?.investment} />
        </div>
        <div>
          <small>
            {temporary ? "范围日均" : f.owner ? "归属日均" : "今日全库日均"}
          </small>
          <Money value={all?.daily} daily />
        </div>
      </section>
      {!temporary && items.length > 0 && (
        <>
          <div className="perspective">
            <OwnerChoice
              all
              value={f.owner}
              select={(owner) => update({ ...f, owner })}
            />
            {(tags.length > 0 || f.tag) && (
              <button
                className="tagFilter"
                aria-expanded={labels}
                onClick={() => {
                  toggle(!labels);
                  pulse();
                }}
              >
                标签 {labels ? "−" : "＋"}
              </button>
            )}
          </div>
          {(tags.length > 0 || f.tag) && (
            <div className="row wrap">
              {f.tag && (
                <button
                  className="tag"
                  onClick={() => update({ ...f, tag: "" })}
                >
                  {f.tag} ×
                </button>
              )}
              {labels && (
                <>
                  {tags.length > 6 && (
                    <input
                      aria-label="全部标签"
                      placeholder="搜索全部标签"
                      value={query}
                      onChange={(e) => search(e.target.value)}
                    />
                  )}
                  {tags
                    .filter((t) => t.includes(query))
                    .slice(0, query ? undefined : 6)
                    .map((tag) => (
                      <button
                        className="soft"
                        key={tag}
                        onClick={() => {
                          update({ ...f, tag });
                          toggle(false);
                          search("");
                          pulse();
                        }}
                      >
                        {tag}
                      </button>
                    ))}
                </>
              )}
            </div>
          )}
        </>
      )}
      {(!all || !visible) && <em>合计超出显示范围，请核对金额</em>}
      {!temporary && items.length > 0 && (
        <>
          <Choice
            label="筛选分类"
            options={[
              [
                "",
                <>
                  全部 <Count n={count("")} />
                </>,
              ],
              ...categories.map((c): [string, React.ReactNode] => [
                c.id,
                <>
                  <Mark id={c.id} />
                  {c.name} <Count n={count(c.id)} />
                </>,
              ]),
            ]}
            value={f.category}
            select={(category) => {
              if (category && category === f.category) pulse();
              update({
                ...f,
                category: category === f.category ? "" : category,
              });
            }}
          />
          <div className="tools">
            <div className="status">
              <select
                aria-label="状态筛选"
                value={f.status}
                onChange={(e) => {
                  update({ ...f, status: e.target.value });
                  pulse();
                }}
              >
                <option value="">全部状态</option>
                <option value="active">服役中</option>
                <option value="ended">已退役与出闲置</option>
              </select>
              <ChevronDown size={16} />
            </div>
            <Choice
              label="排序"
              style="sort"
              options={[
                ["new", "最新↓", "购买最新"],
                ["daily", "日均↑", "日均最低"],
                ["price", "总价↓", "总价最高"],
                ["days", "陪伴↓", "陪伴最久"],
              ]}
              value={f.sort}
              select={(sort) => update({ ...f, sort })}
            />
          </div>
        </>
      )}
      {rows.length ? (
        <div className="gridHost">
          <div className="gridlist">
            {rows.map((item) => (
              <Card key={item.id} item={item} today={today} open={open} />
            ))}
          </div>
        </div>
      ) : (
        <section className="empty">
          <div className="art">
            <Archive size={52} strokeWidth={1.5} />
            <PackageOpen size={32} />
          </div>
          <h2>
            {items.length || temporary
              ? "这个范围还没有物品"
              : "记下第一件物品"}
          </h2>
          {temporary ? null : items.length ? (
            <button
              className="soft"
              onClick={() => {
                update({ ...f, status: "", category: "", owner: "", tag: "" });
                pulse();
              }}
            >
              清除筛选
            </button>
          ) : (
            <p>粘贴商品链接，或直接填名称和价格</p>
          )}
        </section>
      )}
    </>
  );
}
