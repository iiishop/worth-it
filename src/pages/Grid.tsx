import { purchase } from "../domain/currency";
import { Ledger } from "./Ledger";
import type { CashFlowRecord } from "../domain/cashflow";
import { Batches, type BatchAction } from "./Journal";
import { kinds, type Kind, presets } from "./Quick";
import { Actions } from "../components/Actions";
import { OwnerChoice } from "./Labels";
import { Gallery } from "./Gallery";
import { useContext, useState, useMemo } from "react";
import {
  ArrowUp,
  ArrowDown,
  ListFilter,
  Search,
  SlidersHorizontal,
  Archive,
  ChevronDown,
  PackageOpen,
} from "lucide-react";
import { GoodsOverview } from "./GoodsOverview";
import {
  cost,
  summary,
  additionsToday,
  contributesToday,
} from "../domain/cost";
import type { CategoryRecord, ItemRecord } from "../domain/model";
import { pulse } from "../services/haptics";

import { Display, Choice, Count, Mark, Money } from "../components/Parts";

export type Filter = {
  added?: boolean;
  scene?: string;
  ledger?: {
    month?: string;
    direction?: CashFlowRecord["direction"];
    type?: string;
  };
  ledgerKeyword?: string;
  goodsKeyword?: string;
  owner: string;
  tag: string;
  category: string;
  status: string;
  sort: string;
};
export function matches(i: ItemRecord, f: Filter, today: string) {
  return (
    (!f.added || contributesToday(i, today)) &&
    (!f.scene || (i.quickPreset ?? "other") === f.scene) &&
    (!f.owner || i.ownerId === f.owner) &&
    (!f.tag || i.tags.includes(f.tag)) &&
    (!f.category || f.category === i.categoryId) &&
    (!f.status || (f.status === "active") === (i.status === "active"))
  );
}
export function matchesKeyword(i: ItemRecord, keyword = "") {
  return [i.name, i.channel, ...i.tags]
    .join(" ")
    .toLowerCase()
    .includes(keyword.trim().toLowerCase());
}
function totals(items: ItemRecord[], today: string) {
  try {
    return summary(items, today);
  } catch {
    return undefined;
  }
}
type Props = {
  pools?: import("../domain/burnPool").BurnPool[];
  openPool?: (id: string) => void;
  flows?: CashFlowRecord[];
  openFlow?: (id: string) => void;
  kind?: Kind;
  changeKind?: (k: Kind | "finance") => void;
  action?: BatchAction;
  busy?: boolean;
  quick?: () => void;
  continued?: boolean;
  startConsumable?: () => void;
  consumableDraft?: boolean;
  startGoods?: () => void;
  goodsDraft?: boolean;

  temporary?: boolean;
  items: ItemRecord[];
  categories: CategoryRecord[];
  today: string;
  filter: Filter;
  update: (filter: Filter) => void;
  open: (id: string) => void;
};
export function HomeTabs({
  value,
  select,
}: {
  value: Kind | "finance";
  select: Props["changeKind"];
}) {
  return (
    <Choice
      style="textAxis"
      label="形态"
      options={Object.entries({ ...kinds, finance: "财务" })}
      value={value}
      select={(v) => select?.(v as Kind | "finance")}
    />
  );
}

export function Grid({
  pools = [],
  openPool,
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
  startConsumable,
  consumableDraft,
  startGoods,
  goodsDraft,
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
  const home = kind === "durable" && !temporary;
  const [masked, mask] = useState(false);
  const [menu, setMenu] = useState(""),
    [localKeyword, setLocalKeyword] = useState("");
  const keyword = home
    ? f.goodsKeyword ?? ""
    : kind === "instant" ? f.ledgerKeyword ?? "" : localKeyword;
  function find(value: string) {
    if (kind === "instant") update({ ...f, ledgerKeyword: value });
    else if (home) update({ ...f, goodsKeyword: value });
    else setLocalKeyword(value);
  }
  const { owners } = useContext(Display);
  const owner = owners.find((o) => o.id === f.owner);
  const openPanel = (id: string) => {
    setMenu((old) => (old === id ? "" : id));
    pulse();
  };
  const [pending, stage] = useState(f);
  const [query, search] = useState("");
  const tags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const i of kind === "instant"
      ? [...allItems, ...(flows ?? [])]
      : items)
      if (
        kind === "instant"
          ? !pending.owner || i.ownerId === pending.owner
          : "itemKind" in i && matches(i, { ...pending, tag: "" }, today)
      )
        for (const tag of i.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    return [...counts.keys()].sort((a, b) => counts.get(b)! - counts.get(a)!);
  }, [items, pending, kind, allItems, flows, today]);
  const { all, added } = useMemo(() => {
    const owned = items.filter((i) => !f.owner || i.ownerId === f.owner);
    return {
      all: totals(owned, today),
      added: home ? additionsToday(owned, today) : undefined,
    };
  }, [items, today, f.owner, home]);
  const scope = useMemo(
    () => items.filter((i) => matches(i, { ...f, category: "" }, today)),
    [items, f.status, f.owner, f.tag, f.scene, f.added, today],
  );
  const { rows, visible: total } = useMemo(() => {
    const rows = scope.filter((i) => matches(i, f, today)),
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
        case "new":
          if (home) return b.createdAt - a.createdAt || tie;
          return b.purchaseDate.localeCompare(a.purchaseDate) || tie;
        default:
          return b.purchaseDate.localeCompare(a.purchaseDate) || tie;
      }
    });
    return {
      rows,
      visible,
    };
  }, [scope, f, today, kind, home]);
  const pendingRows =
    menu === "filter"
      ? items.filter((i) => matches(i, { ...pending, category: "" }, today))
      : [];
  const matchingPools = (filter: Filter) =>
    kind !== "consumable" || filter.tag || filter.scene
      ? []
      : pools.filter(
          (p) =>
            p.startDate <= today &&
            (!filter.owner || p.ownerId === filter.owner) &&
            (!filter.status ||
              (filter.status === "active") === (p.status === "active")),
        );
  const listed = matchingPools(f)
    .filter(
      (p) =>
        (!f.category || p.categoryId === f.category) &&
        p.name.toLowerCase().includes(keyword.trim().toLowerCase()),
    )
    .sort((a, b) => b.startDate.localeCompare(a.startDate));
  const count = (id: string) =>
    matchingPools(pending).filter((p) => !id || p.categoryId === id).length +
    pendingRows.filter(
      (i) => i.purchaseDate <= today && (!id || id === i.categoryId),
    ).length;
  const results = rows.filter((i) => matchesKeyword(i, keyword));

  const visible = keyword.trim() ? totals(results, today) : total;
  const future = results.filter((i) => i.purchaseDate > today).length;
  const clear = { category: "", owner: "", tag: "", status: "", sort: "new" };
  const sortLabels: Record<string, string> = {
    new: "最近添加",
    purchase: "购买最新",
    daily: "日均最低",
    price: "总价最高",
    days: "陪伴最久",
  };
  function showFilter() {
    stage(f);
    search("");
    openPanel("filter");
  }
  const filterText = [
    f.added && "今天新添",
    keyword.trim(),
    owner?.name,
    categories.find((c) => c.id === f.category)?.name,
    f.tag,
    f.scene && presets[f.scene as keyof typeof presets],
    f.status &&
      (kind === "consumable"
        ? f.status === "active"
          ? "在用"
          : "已用完"
        : f.status === "active"
          ? "服役中"
          : "已退役与出闲置"),
  ]
    .filter(Boolean)
    .join(" · ");
  const summaryText = [filterText, f.sort !== "new" && sortLabels[f.sort]]
    .filter(Boolean)
    .join(" · ");
  const filtered =
    f.added || keyword.trim() || f.category || f.status || f.tag || f.owner;
  const noMatch = home && !!filtered && !results.length;
  const emptyRange = temporary || items.length > 0 ||
    (kind === "consumable" && pools.length > 0);
  const batchEntry = kind === "consumable" && startConsumable && (
    <button className="primary" onClick={startConsumable}>
      {consumableDraft ? "记消耗品 · 续填" : "记消耗品"}
    </button>
  );
  const hasResults = listed.length > 0 || results.length > 0;
  const batchNoMatch =
    kind === "consumable" && !hasResults && !!(emptyRange || filtered || f.scene);
  function resetBatches() {
    setLocalKeyword("");
    update(clear);
    pulse();
  }
  function resetGoods() {
    update(clear);
    pulse();
  }
  return (
    <>
      <header className="pageHead">
        <h1 className={temporary ? undefined : "sr-only"} tabIndex={-1}>
          {temporary ? "记物" : kinds[kind]}
        </h1>
        {!temporary && (
          <HomeTabs value={kind} select={changeKind} />
        )}

        {!temporary && (
          <div className="row">
            <button
              aria-label="搜索物品"
              aria-expanded={menu === "search"}
              onClick={() => openPanel("search")}
            >
              <Search size={19} />
            </button>
            <button
              aria-label="筛选与排序"
              aria-expanded={menu === "filter"}
              data-active={!!summaryText}
              onClick={showFilter}
            >
              <SlidersHorizontal size={19} />
            </button>
          </div>
        )}
      </header>
      {menu && (
        <Actions
          title={menu === "filter" ? "筛选与排序" : "搜索物品"}
          dismissLabel={menu === "filter" ? "取消" : "完成"}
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

          {menu === "filter" && (
            <div className="filterMenu stack">
              {pending.added && (
                <button
                  className="tag"
                  onClick={() => stage({ ...pending, added: false })}
                >
                  今天新添 ×
                </button>
              )}
              <OwnerChoice
                all
                value={pending.owner}
                select={(owner) => stage({ ...pending, owner })}
              />
              {kind !== "instant" && (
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
                          pending.category === c.id ||
                          pendingRows.some((i) => i.categoryId === c.id),
                      )
                      .map((c): [string, React.ReactNode] => [
                        c.id,
                        <>
                          <Mark id={c.id} />
                          {c.name} <Count n={count(c.id)} />
                        </>,
                      ]),
                  ]}
                  value={pending.category}
                  select={(category) => {
                    if (category && category === pending.category) pulse();
                    stage({
                      ...pending,
                      category: category === pending.category ? "" : category,
                    });
                  }}
                />
              )}
              {kind === "instant" ? (
                <Choice
                  label="筛选场景"
                  value={pending.scene ?? ""}
                  options={[["", "全部场景"], ...Object.entries(presets)]}
                  select={(scene) => {
                    stage({ ...pending, scene });
                  }}
                />
              ) : (
                <div className="tools">
                  <div className="status">
                    <select
                      aria-label="状态筛选"
                      value={pending.status}
                      onChange={(e) => {
                        stage({ ...pending, status: e.target.value });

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
                          {home ? "添加" : "最新"}
                          <ArrowDown size={13} />
                        </>,
                        home ? "最近添加" : "购买最新",
                      ],
                      ...(home
                        ? [
                            [
                              "purchase",
                              <>
                                购买
                                <ArrowDown size={13} />
                              </>,
                              "购买最新",
                            ] as [string, React.ReactNode, string],
                          ]
                        : []),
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
                    value={pending.sort}
                    select={(sort) => {
                      stage({ ...pending, sort });
                    }}
                  />
                </div>
              )}
              {(tags.length > 0 || pending.tag) && (
                <div className="row wrap">
                  {pending.tag && (
                    <button
                      className="tag"
                      onClick={() => {
                        stage({ ...pending, tag: "" });
                      }}
                    >
                      {pending.tag} ×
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
                              stage({ ...pending, tag });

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
              <div className="between">
                <button
                  onClick={() => {
                    stage({
                      ...clear,
                      goodsKeyword: f.goodsKeyword,
                      ledger: f.ledger,
                      ledgerKeyword: f.ledgerKeyword,
                    });
                    search("");
                    pulse();
                  }}
                >
                  重置
                </button>
                <button
                  className="primary"
                  onClick={() => {
                    update(pending);
                    setMenu("");
                    pulse();
                  }}
                >
                  应用
                </button>
              </div>
            </div>
          )}
        </Actions>
      )}
      {!home && !temporary && !batchNoMatch && summaryText && (
        <div className="summaryLine">
          <span>{summaryText}</span>
          <button
            onClick={() => {
              setLocalKeyword("");
              update({ ...clear, ledger: f.ledger });
              pulse();
            }}
          >
            清除
          </button>
        </div>
      )}
      {home && added && (
        <>
          <GoodsOverview
            daily={all?.daily}
            investment={visible?.investment}
            count={results.length - future}
            future={future}
            filtered={!!filtered}
            owner={owner?.name}
            added={added}
            masked={masked}
            toggle={() => {
              mask((value) => !value);
              pulse();
            }}
            showAdded={() => {
              find("");
              update({ ...clear, owner: f.owner, sort: f.sort, added: true });
              pulse();
            }}
          />
          <div className="goodsTools between">
            <div className="goodsRange">
              <button onClick={showFilter}>
                <span>{filterText || "全部好物"}</span>
                <ChevronDown size={17} />
              </button>
              {filtered && !noMatch && (
                <button className="clearGoods" onClick={resetGoods}>清除</button>
              )}
            </div>
            <label>
              <ListFilter size={17} />
              {sortLabels[f.sort]}
              <select
                aria-label="好物排序"
                value={f.sort}
                onChange={(e) => {
                  update({ ...f, sort: e.target.value });
                  pulse();
                }}
              >
                {Object.entries(sortLabels).map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </>
      )}
      {kind === "durable" && temporary && (
        <section className="overview" aria-live="polite">
          <small>范围日均</small>
          <Money value={all?.daily} daily />
          <small>
            {results.length - future} 件 · {filtered ? "筛选投入" : "好物投入"}{" "}
            <Money value={visible?.investment} />
            {future > 0 && " · " + future + " 件待生效"}
          </small>
        </section>
      )}
      {(!all || !visible) && <em>合计超出显示范围，请核对金额</em>}
      {kind === "instant" && (
        <Ledger
          items={allItems}
          flows={flows ?? []}
          today={today}
          open={open}
          openFlow={openFlow!}
          filter={f}
          update={update}
          quick={quick}
        />
      )}
      {kind === "consumable" && action && hasResults && (
        <Batches
          entry={batchEntry}
          pools={listed}
          openPool={openPool}
          items={results}
          today={today}
          open={open}
          all={allItems}
          busy={!!busy}
          action={action}
        />
      )}
      {hasResults || kind === "instant" ? (
        kind !== "durable" ? null : (
          <Gallery
            items={results}
            today={today}
            open={open}
            masked={home && masked}
            source={temporary ? "slice" : "home"}
          />
        )
      ) : (
        <section className={home ? "empty goodsEmpty" : "empty"}>
          <div className="art" aria-hidden>
            <Archive size={52} strokeWidth={1.5} />
            <PackageOpen size={32} />
          </div>
          {kind === "consumable" && !batchNoMatch ? (
            batchEntry
          ) : home && !noMatch ? (
            <>
              <button className="primary" onClick={startGoods}>
                {goodsDraft ? "继续填写好物" : "记下第一件好物"}
              </button>
              <p>粘贴商品链接，或直接填名称和实付</p>
            </>
          ) : (
            <h2>
              {batchNoMatch ? "没有符合条件的消耗记录" : noMatch
                ? "没有符合条件的好物"
                : "这个范围还没有物品"}
            </h2>
          )}
          {(noMatch || batchNoMatch) && (
            <button className="primary" onClick={batchNoMatch ? resetBatches : resetGoods}>清除筛选</button>
          )}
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
