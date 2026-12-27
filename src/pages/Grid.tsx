import { purchase } from "../domain/currency";
import { Ledger } from "./Ledger";
import type { CashFlowRecord } from "../domain/cashflow";
import { Batches, type BatchAction } from "./Journal";
import { kinds, type Kind, presets } from "./Quick";
import { Actions } from "../components/Actions";
import { Labels, OwnerChoice } from "./Labels";
import { useContext, useState, useMemo, useRef } from "react";
import { motion, useInView } from "motion/react";
import {
  computePortfolioValuation,
  computeItemValuation,
} from "../domain/valuation";
import {
  ArrowUp,
  ArrowDown,
  Search,
  Sun,
  Moon,
  SlidersHorizontal,
  Sparkles,
  Archive,
  ChevronDown,
  PackageOpen,
} from "lucide-react";
import { cost, summary } from "../domain/cost";
import type { CategoryRecord, ItemRecord } from "../domain/model";
import { pulse } from "../services/haptics";
import { controlSpring, useQuiet } from "../theme/motion";
import {
  Display,
  Original,
  categoryStyle,
  Choice,
  Count,
  Cover,
  Mark,
  Money,
  ItemDaily,
} from "../components/Parts";
import { statuses } from "./workflow";

export type Filter = {
  scene?: string;
  owner: string;
  tag: string;
  category: string;
  status: string;
  sort: string;
};
export function matches(i: ItemRecord, f: Filter) {
  return (
    (!f.scene || (i.quickPreset ?? "other") === f.scene) &&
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
  index,
  today,
  open,
}: {
  index: number;
  item: ItemRecord;
  today: string;
  open: (id: string) => void;
}) {
  const [actions, showActions] = useState(false);
  const held = useRef(false);
  const v = computeItemValuation(item, today),
    rate = v?.retentionRate,
    win = rate != null && rate >= 100;
  const c = cost(item, today),
    quiet = useQuiet(),
    ref = useRef<HTMLButtonElement>(null),
    visible = useInView(ref);
  return (
    <motion.div
      onContextMenu={(e) => {
        if (!actions) {
          e.preventDefault();
          held.current = true;
          pulse("Medium");
          showActions(true);
        }
      }}
      className="cardPosition"
      data-lifted={actions}
      initial={quiet ? false : { opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      layout={!quiet && visible ? "position" : false}
      transition={{
        ...controlSpring,
        delay: quiet ? 0 : Math.min(index, 5) * 0.028,
        layout: controlSpring,
      }}
    >
      <button
        ref={ref}
        data-item-id={item.id}
        className="paper card"
        style={{ borderRadius: 20 }}
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={() => {
          held.current = false;
        }}
        onPointerCancel={() => {
          held.current = false;
        }}
        onClick={() => {
          if (!held.current) open(item.id);
        }}
      >
        <Cover category={item.categoryId} image={item.imageDataUrl} />
        {v && (
          <span className={"glassBadge " + (win ? "gain" : "")}>
            {win && <Sparkles size={12} />}
            {win ? "买值了" : rate == null ? "保值 —" : "保值"}
            {rate !== null && " " + Number(rate!.toFixed(1)) + "%"}
          </span>
        )}
        <span className="info">
          <span className="title">{item.name}</span>
          <small className="meta">
            <Mark id={item.categoryId} />
            {item.channel} ·
            <span>{c.days ? "陪伴 " + c.days + " 天" : "待生效 · 0 天"}</span>
          </small>
          {item.status !== "active" && <small>{statuses[item.status]}</small>}
          <span className="rate">
            <ItemDaily {...c} />
          </span>
          {v && (
            <span className={"delta " + (win ? "gain" : "")}>
              {v.priceDeltaCents > 0 ? "+" : v.priceDeltaCents < 0 ? "−" : ""}
              <Money value={Math.abs(v.priceDeltaCents)} />
            </span>
          )}
          <Labels item={item} today={today} />
        </span>
        {rate != null && (
          <span className="retention">
            <i
              className={win ? "gain" : ""}
              style={{ width: Math.min(100, rate) + "%" }}
            />
          </span>
        )}
      </button>
      {actions && (
        <Actions title={item.name} close={() => showActions(false)}>
          <button
            className="soft"
            onClick={() => {
              showActions(false);
              open(item.id);
            }}
          >
            查看物品详情
          </button>
          {item.sourceUrl && <Original url={item.sourceUrl} />}
        </Actions>
      )}
    </motion.div>
  );
}

type Props = {
  flows?: CashFlowRecord[];
  openFlow?: (id: string) => void;
  kind?: Kind;
  changeKind?: (k: Kind) => void;
  action?: BatchAction;
  busy?: boolean;
  quick?: () => void;
  continued?: boolean;
  theme?: () => void;
  temporary?: boolean;
  items: ItemRecord[];
  categories: CategoryRecord[];
  today: string;
  filter: Filter;
  update: (filter: Filter) => void;
  open: (id: string) => void;
};
export function Grid({
  theme,
  temporary,
  items: allItems,
  flows,
  openFlow,
  kind = "durable",
  changeKind,
  action,
  busy,
  quick,
  continued,
  categories,
  today,
  filter: f,
  update,
  open,
}: Props) {
  const items = useMemo(
    () => allItems.filter((i) => (i.itemKind ?? "durable") === kind),
    [allItems, kind],
  );
  const [menu, setMenu] = useState(""),
    [keyword, find] = useState("");
  const { owners } = useContext(Display);
  const owner = owners.find((o) => o.id === f.owner);
  const openPanel = (id: string) => {
    setMenu((old) => (old === id ? "" : id));
    pulse();
  };
  const [query, search] = useState("");
  const tags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const i of kind === "instant"
      ? [...allItems, ...(flows ?? [])]
      : items)
      if (
        kind === "instant"
          ? !f.owner || i.ownerId === f.owner
          : "itemKind" in i && matches(i, { ...f, tag: "" })
      )
        for (const tag of i.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    return [...counts.keys()].sort((a, b) => counts.get(b)! - counts.get(a)!);
  }, [items, f, kind, allItems, flows]);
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
    [items, f.status, f.owner, f.tag, f.scene],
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
      if (kind === "consumable") {
        if (a.status !== b.status) return a.status === "active" ? -1 : 1;
        if (
          f.sort === "new" &&
          a.status === "finished" &&
          b.status === "finished"
        )
          return b.finishedDate.localeCompare(a.finishedDate) || tie;
      }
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
            purchase(b) - purchase(a) ||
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
  }, [scope, f, today, kind]);
  const count = (id: string) =>
    scope.filter((i) => i.purchaseDate <= today && (!id || id === i.categoryId))
      .length;
  const results = rows.filter((i) =>
    [i.name, i.channel, ...i.tags]
      .join(" ")
      .toLowerCase()
      .includes(keyword.trim().toLowerCase()),
  );
  const retention = useMemo(() => {
    try {
      return computePortfolioValuation(rows, today).overallRetentionRate;
    } catch {
      return null;
    }
  }, [rows, today]);
  const filtered = f.category || f.status || f.tag || f.owner;
  return (
    <>
      <header className="vaultHeader">
        <h1 tabIndex={-1}>
          {temporary ? (
            "记物"
          ) : (
            <button
              aria-label="切换归属"
              aria-expanded={menu === "owner"}
              onClick={() => openPanel("owner")}
            >
              记物 · {owner?.name ?? "全部"}
              <ChevronDown size={17} />
            </button>
          )}
        </h1>
        {!temporary && (
          <div className="vaultTools">
            <button
              aria-label="搜索物品"
              aria-expanded={menu === "search"}
              onClick={() => openPanel("search")}
            >
              <Search size={19} />
            </button>
            <button aria-label="切换昼夜" onClick={theme}>
              <Sun className="nightMode" size={19} />
              <Moon className="dayMode" size={19} />
            </button>
            <button
              aria-label="筛选与排序"
              aria-expanded={menu === "filter"}
              data-active={!!(f.tag || f.status || f.scene || f.sort !== "new")}
              onClick={() => openPanel("filter")}
            >
              <SlidersHorizontal size={19} />
            </button>
          </div>
        )}
      </header>
      {!temporary && (
        <Choice
          style="strip modes"
          label="形态"
          options={Object.entries(kinds)}
          value={kind}
          select={(v) => changeKind?.(v as Kind)}
        />
      )}
      {menu && (
        <Actions
          title={
            menu === "owner"
              ? "切换归属"
              : menu === "filter"
                ? "筛选与排序"
                : "搜索物品"
          }
          close={() => setMenu("")}
        >
          {menu === "search" && (
            <div className="row searchBox">
              <input
                type="search"
                autoFocus
                aria-label="搜索名称、渠道或标签"
                placeholder="搜索名称、渠道或标签"
                value={keyword}
                onChange={(e) => find(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing)
                    setMenu("");
                }}
              />
              <button
                onClick={() => {
                  find("");
                  setMenu("");
                }}
              >
                取消
              </button>
            </div>
          )}

          {menu === "owner" && (
            <OwnerChoice
              all
              value={f.owner}
              select={(owner) => {
                update({ ...f, owner });
                setMenu("");
              }}
            />
          )}
          {menu === "filter" && (
            <div className="paper filterMenu">
              {kind === "instant" ? (
                <Choice
                  label="筛选场景"
                  value={f.scene ?? ""}
                  options={[["", "全部场景"], ...Object.entries(presets)]}
                  select={(scene) => {
                    update({ ...f, scene });
                    setMenu("");
                  }}
                />
              ) : (
                <div className="tools">
                  <div className="status">
                    <select
                      aria-label="状态筛选"
                      value={f.status}
                      onChange={(e) => {
                        update({ ...f, status: e.target.value });
                        setMenu("");
                        pulse();
                      }}
                    >
                      <option value="">全部状态</option>
                      <option value="active">
                        {kind === "consumable" ? "在用" : "服役中"}
                      </option>
                      <option value="ended">
                        {kind === "consumable" ? "已用完" : "已退役与出闲置"}
                      </option>
                    </select>
                    <ChevronDown size={16} />
                  </div>
                  <Choice
                    label="排序"
                    style="sort"
                    options={[
                      [
                        "new",
                        <>
                          最新
                          <ArrowDown size={13} />
                        </>,
                        "购买最新",
                      ],
                      [
                        "daily",
                        <>
                          日均
                          <ArrowUp size={13} />
                        </>,
                        "日均最低",
                      ],
                      [
                        "price",
                        <>
                          总价
                          <ArrowDown size={13} />
                        </>,
                        "总价最高",
                      ],
                      [
                        "days",
                        <>
                          陪伴
                          <ArrowDown size={13} />
                        </>,
                        "陪伴最久",
                      ],
                    ]}
                    value={f.sort}
                    select={(sort) => {
                      update({ ...f, sort });
                      setMenu("");
                    }}
                  />
                </div>
              )}
              {(tags.length > 0 || f.tag) && (
                <div className="row wrap">
                  {f.tag && (
                    <button
                      className="tag"
                      onClick={() => {
                        update({ ...f, tag: "" });
                        setMenu("");
                      }}
                    >
                      {f.tag} ×
                    </button>
                  )}
                  {tags.length > 0 && (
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
                              setMenu("");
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
            </div>
          )}
        </Actions>
      )}
      {keyword && <button onClick={() => find("")}>搜索 · {keyword} ×</button>}
      {kind === "durable" && (
        <section
          className="paper metrics vault"
          data-rose={owner?.colorToken === "rose"}
          aria-live="polite"
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            e.currentTarget.style.setProperty(
              "--shine",
              ((e.clientX - r.left) / r.width) * 100 + "%",
            );
          }}
        >
          <span className="dust" aria-hidden>
            {Array.from({ length: 14 }, (_, i) => (
              <i
                key={i}
                style={{
                  left: ((i * 37) % 99) + "%",
                  top: ((i * 61) % 93) + "%",
                  animationDelay: -i * 0.63 + "s",
                }}
              />
            ))}
          </span>
          <div className="passFigures">
            <small>
              {filtered ? "筛选投入" : "好物投入"} · {rows.length - future} 件
              {future > 0 && " · " + future + " 件待生效"}
            </small>
            <Money value={visible?.investment} />
            <div className="passDaily">
              <small>
                {temporary ? "范围日均" : f.owner ? "归属日均" : "今日好物日均"}
              </small>
              <Money value={all?.daily} daily />
            </div>
          </div>
          <div className="dial">
            <svg viewBox="0 0 112 112" aria-hidden>
              <circle
                cx="56"
                cy="56"
                r="52"
                fill="none"
                stroke="currentColor"
                strokeDasharray="1 4.445"
                strokeWidth="4"
              />
              <circle
                cx="56"
                cy="56"
                r="45"
                fill="none"
                stroke="currentColor"
                opacity=".18"
                strokeWidth="3"
              />
              <circle
                cx="56"
                cy="56"
                r="45"
                fill="none"
                stroke="currentColor"
                pathLength="100"
                strokeDasharray={Math.min(100, retention ?? 0) + " 100"}
                strokeLinecap="round"
                strokeWidth="3"
                transform="rotate(-90 56 56)"
              />
            </svg>
            <small>在役保值</small>
            <b>
              {retention === null ? "—" : Number(retention.toFixed(1)) + "%"}
            </b>
          </div>
          <span className="spectrum" aria-label="分类投入占比">
            {visible?.categories.map((c) => {
              const record = categories.find((row) => row.id === c.categoryId);
              return (
                c.basisPoints > 0 && (
                  <i
                    key={c.categoryId}
                    title={record?.name + " " + c.basisPoints / 100 + "%"}
                    style={{
                      flex: c.basisPoints,
                      background: categoryStyle(record)[1],
                    }}
                  />
                )
              );
            })}
          </span>
        </section>
      )}
      {(!all || !visible) && <em>合计超出显示范围，请核对金额</em>}
      {!temporary && kind !== "instant" && items.length > 0 && (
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
              ...categories
                .filter(
                  (c) =>
                    f.category === c.id ||
                    scope.some((i) => i.categoryId === c.id),
                )
                .map((c): [string, React.ReactNode] => [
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
        </>
      )}
      {(f.tag || f.status || f.scene) && (
        <button
          className="tag"
          onClick={() => update({ ...f, tag: "", scene: "", status: "" })}
        >
          {[
            f.tag,
            f.scene && presets[f.scene as keyof typeof presets],
            f.status
              ? kind === "consumable"
                ? f.status === "active"
                  ? "在用"
                  : "已用完"
                : f.status === "active"
                  ? "服役中"
                  : "已退役与出闲置"
              : "",
          ]
            .filter(Boolean)
            .join(" · ")}{" "}
          ×
        </button>
      )}
      {kind === "instant" && (
        <Ledger
          items={allItems}
          flows={flows ?? []}
          today={today}
          open={open}
          openFlow={openFlow!}
          filter={f}
          keyword={keyword}
          clear={(scope) => {
            find("");
            update(
              scope
                ? { ...f, tag: "", scene: "", owner: "" }
                : { ...f, scene: "" },
            );
          }}
          quick={quick}
          clearScene={() => update({ ...f, scene: "" })}
        />
      )}
      {kind === "consumable" && action && (
        <Batches
          items={results}
          today={today}
          open={open}
          all={allItems}
          busy={!!busy}
          action={action}
        />
      )}
      {results.length || kind === "instant" ? (
        kind !== "durable" ? null : (
          <div className="gridHost">
            <div className="gridlist">
              {results.map((item, index) => (
                <Card
                  index={index}
                  key={item.id}
                  item={item}
                  today={today}
                  open={open}
                />
              ))}
            </div>
          </div>
        )
      ) : (
        <section className="empty">
          <div className="art">
            <Archive size={52} strokeWidth={1.5} />
            <PackageOpen size={32} />
          </div>
          <h2>
            {items.length || temporary
              ? "这个范围还没有物品"
              : kind === "consumable"
                ? "记录一件正在用的日用品"
                : "记下第一件好物"}
          </h2>
          {temporary ? null : items.length ? (
            <button
              className="soft"
              onClick={() => {
                find("");
                update({
                  ...f,
                  scene: "",
                  status: "",
                  category: "",
                  owner: "",
                  tag: "",
                });
                pulse();
              }}
            >
              清除筛选
            </button>
          ) : kind === "durable" ? (
            <p>粘贴商品链接，或直接填名称和价格</p>
          ) : null}
        </section>
      )}
      {quick && (
        <button className="quickLink" onClick={quick}>
          {continued ? "继续记一笔" : "极速记一笔"}
          <small aria-hidden>长按 ＋</small>
        </button>
      )}
    </>
  );
}
