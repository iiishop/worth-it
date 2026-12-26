import { Labels, Tags } from "./Labels";
import { toFen } from "../services/shareText";
import { formatMoney } from "../domain/cost";
import { useLayoutEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import {
  ArrowLeft,
  Check,
  Copy,
  Ellipsis,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { Clipboard } from "@capacitor/clipboard";
import type { ItemRecord } from "../domain/model";
import { cost } from "../domain/cost";
import { parseLink } from "../services/linkParser";
import { pulse } from "../services/haptics";
import { cardExpandSpring, useQuiet } from "../theme/motion";
import { Layer } from "../components/Layer";
import {
  Badge,
  Cover,
  Mark,
  Money,
  ItemDaily,
  Original,
  shared,
} from "../components/Parts";
import { Settlement } from "./Editor";
import {
  edit,
  endDate,
  startDraft,
  statuses,
  validate,
  type Draft,
} from "./workflow";

type Props = {
  origin: string;
  item: ItemRecord;
  today: string;
  category: string;
  busy: boolean;
  error: string;
  hasDraft: boolean;
  close: () => void;
  openEditor: () => void;
  write: (before: ItemRecord, after?: ItemRecord) => Promise<boolean>;
};
function Comparison({ item, today }: { item: ItemRecord; today: string }) {
  const c = cost(item, today);
  return (
    <div>
      <Money value={c.net} />
      <p>{c.days} 天</p>
      <ItemDaily {...c} />
    </div>
  );
}
export function Detail({
  origin,
  item,
  today,
  category,
  busy,
  error,
  hasDraft,
  close,
  openEditor,
  write,
}: Props) {
  const [quick, change] = useState<{
    base: ItemRecord;
    tags?: string[];
    price?: string;
  }>();
  async function update() {
    if (!quick) return;
    const { base, price, tags } = quick;
    const now = Math.max(Date.now(), base.updatedAt + 1);
    if (
      await write(base, {
        ...base,
        updatedAt: now,
        ...(tags
          ? { tags }
          : {
              currentPrice: price ? toFen(price) : undefined,
              currentPriceUpdatedAt: price ? now : undefined,
            }),
      })
    )
      change(undefined);
  }
  const [touched, touch] = useState(false);
  const [more, menu] = useState(false),
    [d, set] = useState<Draft>();
  const [reading, loading] = useState(false),
    [notice, report] = useState(""),
    [copy, setCopy] = useState("");
  const request = useRef<AbortController | null>(null),
    timer = useRef<number>(0),
    copies = useRef(0);
  const quiet = useQuiet(),
    c = cost(item, today),
    url = item.sourceUrl;
  const panel = useRef<HTMLDivElement>(null);
  function stop() {
    request.current?.abort();
    loading(false);
  }
  useLayoutEffect(
    () => () => {
      request.current?.abort();
      copies.current++;
      clearTimeout(timer.current);
    },
    [],
  );
  const next = d && validate(d, today);
  useLayoutEffect(() => {
    if (d) panel.current?.scrollIntoView({ block: "nearest" });
  }, [!!d, next?.preview]);
  function back() {
    if (busy) return;
    if (more) menu(false);
    else if (quick) change(undefined);
    else if (d) set(undefined);
    else {
      stop();
      close();
    }
  }
  function editor() {
    stop();
    menu(false);
    set(undefined);
    openEditor();
  }
  function begin(status: ItemRecord["status"]) {
    stop();
    pulse();
    change(undefined);
    touch(false);
    set({ ...startDraft(today, item), status, end: today });
  }
  async function refresh() {
    if (!url || reading || busy) return;
    request.current?.abort();
    const task = new AbortController();
    request.current = task;
    loading(true);
    report("");
    const r = await parseLink(url, task.signal);
    if (task.signal.aborted) return;
    loading(false);
    if (r.currentPrice === undefined) {
      report("暂时取不到现价，可手动更新");
      pulse("Warning");
      return;
    }
    const now = Date.now();
    if (
      await write(item, {
        ...item,
        currentPrice: r.currentPrice,
        currentPriceUpdatedAt: now,
        updatedAt: Math.max(now, item.updatedAt + 1),
      })
    )
      report("现价已更新");
  }
  async function copyLink() {
    const n = ++copies.current;
    clearTimeout(timer.current);
    try {
      await Clipboard.write({ string: url });
      if (n !== copies.current) return;
      pulse();
      setCopy("已复制");
      timer.current = window.setTimeout(() => setCopy(""), 1500);
    } catch {
      if (n === copies.current) {
        setCopy("请长按选择链接");
        pulse("Warning");
      }
    }
  }

  const date = endDate(item);
  return (
    <Layer id={origin} label="物品详情" close={back}>
      <div className="handle" />
      <header>
        <button aria-label="返回" onClick={back}>
          <ArrowLeft />
        </button>
        <span className="grow" />
        <button disabled={busy} onClick={editor}>
          {hasDraft ? "继续填写" : "编辑"}
        </button>
        <button
          disabled={busy}
          aria-expanded={more}
          aria-label="更多"
          onClick={() => {
            stop();
            menu(!more);
            pulse();
          }}
        >
          <Ellipsis />
        </button>
      </header>
      {more && (
        <div className="menu">
          <p>删除「{item.name}」后可在提示中撤销，刷新后失效</p>
          <button
            className="danger"
            disabled={busy}
            onClick={() => write(item)}
          >
            <Trash2 size={18} />
            删除
          </button>
          <button onClick={() => menu(false)}>取消</button>
          {error && <em>{error}</em>}
        </div>
      )}
      <Cover id={origin} category={item.categoryId} image={item.imageDataUrl} />
      <motion.h1
        tabIndex={-1}
        layout="position"
        layoutId={quiet ? undefined : shared(origin, "title")}
        transition={cardExpandSpring}
      >
        {item.name}
      </motion.h1>
      <motion.section
        className="stack"
        initial={quiet ? false : { opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={quiet ? { duration: 0 } : { delay: 0.17, duration: 0.12 }}
        exit={{ opacity: 0, transition: { duration: 0.06 } }}
      >
        <div className="row wrap">
          <Mark id={item.categoryId} />
          {category} · {statuses[item.status]}
          <Badge {...c} />
        </div>
        <Labels item={item} today={today} detail />
        <div className="valuePanel">
          <dl>
            <dt>参考现价</dt>
            <dd>
              <Money value={item.currentPrice} />
            </dd>
          </dl>
          {item.currentPriceUpdatedAt !== undefined && (
            <small>
              更新于 {new Date(item.currentPriceUpdatedAt).toLocaleString()}
            </small>
          )}
          {!quick ? (
            <div className="between">
              <button
                disabled={busy || hasDraft || !!d}
                onClick={() => {
                  stop();
                  change({
                    base: item,
                    price:
                      item.currentPrice === undefined
                        ? ""
                        : formatMoney(item.currentPrice),
                  });
                }}
              >
                更新现价
              </button>
              <button
                disabled={busy || hasDraft || !!d}
                onClick={() => {
                  stop();
                  change({ base: item, tags: item.tags });
                }}
              >
                编辑标签
              </button>
            </div>
          ) : (
            <>
              {quick.tags ? (
                <Tags
                  tags={quick.tags}
                  change={(tags) => change({ ...quick, tags })}
                />
              ) : (
                <label>
                  现价 · 清空可移除
                  <input
                    inputMode="decimal"
                    value={quick.price}
                    onChange={(e) =>
                      change({ ...quick, price: e.target.value })
                    }
                  />
                </label>
              )}
              <div className="between">
                <button onClick={() => change(undefined)}>取消</button>
                <button
                  className="primary"
                  disabled={
                    busy || (!!quick.price && toFen(quick.price) === undefined)
                  }
                  onClick={update}
                >
                  {quick.tags ? "保存标签" : "保存现价"}
                </button>
              </div>
            </>
          )}
        </div>
        <div className="between">
          <div className="display">
            <ItemDaily {...c} />
            {!c.days && <small>待生效</small>}
          </div>
          陪伴 {c.days} 天
        </div>
        {error && !more && <em role="alert">{error}</em>}
        {notice === "结算已更新" && <small role="status">{notice}</small>}
        {d && next ? (
          <div className="stack settlement" ref={panel}>
            <div className="stack settlementFields">
              <Settlement
                d={d}
                change={(patch) => {
                  touch(true);
                  set(edit(d, patch));
                }}
                today={today}
                errors={touched ? next.errors : {}}
              />
              {next.preview && (
                <>
                  <small>净成本 · 陪伴 · 日均</small>
                  <div className="comparison">
                    <Comparison item={item} today={today} />→
                    <Comparison item={next.item} today={today} />
                  </div>
                </>
              )}
            </div>
            <div className="settlementActions">
              <button disabled={busy} onClick={back}>
                取消
              </button>
              <button
                className="primary"
                disabled={busy || Object.keys(next.errors).length > 0}
                onClick={async () => {
                  if (await write(d.base!, next.item)) {
                    set(undefined);
                    report("结算已更新");
                  }
                }}
              >
                {busy
                  ? "保存中…"
                  : d.status === "sold"
                    ? "确认已出"
                    : d.status === "retired"
                      ? "确认退役"
                      : "确认恢复服役"}
              </button>
            </div>
          </div>
        ) : !c.days ? (
          <small>待生效 · 请先调整购买日期再结算</small>
        ) : hasDraft ? (
          <button className="soft" onClick={editor}>
            继续填写或放弃草稿后结算
          </button>
        ) : item.status === "active" ? (
          <div className="pair">
            <button
              disabled={busy}
              className="primary"
              onClick={() => begin("sold")}
            >
              已出闲置
            </button>
            <button
              disabled={busy}
              className="soft"
              onClick={() => begin("retired")}
            >
              已退役
            </button>
          </div>
        ) : (
          <button
            disabled={busy}
            className="soft"
            onClick={() => begin("active")}
          >
            恢复服役中
          </button>
        )}
        <dl className="paper">
          <dt>购入价</dt>
          <dd>
            <Money value={item.purchasePrice} />
          </dd>
          <dt>回血价</dt>
          <dd>
            <Money
              value={item.status === "sold" ? item.resalePrice : undefined}
            />
          </dd>
          <dt>净成本</dt>
          <dd>
            <Money value={c.net} />
          </dd>
          <dt>购买日期</dt>
          <dd>{item.purchaseDate}</dd>
          {date && (
            <>
              <dt>{item.status === "sold" ? "售出日" : "退役日"}</dt>
              <dd>{date}</dd>
            </>
          )}
          <dt>购买渠道</dt>
          <dd>{item.channel}</dd>
        </dl>
        {url ? (
          <>
            <div className="row wrap">
              <Original url={url} />
              <button onClick={copyLink}>
                {copy === "已复制" ? <Check size={16} /> : <Copy size={16} />}
                {copy || "复制"}
              </button>
              <button
                disabled={busy || !!d || !!quick || hasDraft}
                onClick={reading ? stop : refresh}
              >
                <RefreshCw size={16} />
                {reading ? "停止" : "刷新现价"}
              </button>
            </div>
            {copy === "请长按选择链接" && <p>{url}</p>}
            {notice && notice !== "结算已更新" && <p role="status">{notice}</p>}
          </>
        ) : (
          <button onClick={editor}>编辑补充链接</button>
        )}
        {item.note && <p className="note">{item.note}</p>}
      </motion.section>
    </Layer>
  );
}
