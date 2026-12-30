import { BurnPoolCard } from "../components/BurnPoolCard";
import { analyzePool, type BurnPool } from "../domain/burnPool";
import { chineseDate } from "../components/Parts";
import { useContext, useState, useRef, useEffect } from "react";
import { motion } from "motion/react";
import { Actions } from "../components/Actions";
import { Cover, Display, ItemDaily, Money } from "../components/Parts";
import {
  cost,
  addDaily,
  roundedDaily,
  averageConsumptionDays,
} from "../domain/cost";
import type { ItemRecord } from "../domain/model";
import { pulse } from "../services/haptics";
import { formatCurrency, purchase } from "../domain/currency";
import { parseAmount } from "../services/shareText";
import { useQuiet, controlSpring } from "../theme/motion";
import { Labels } from "./Labels";
import { presets } from "./Quick";

export type BatchAction = (
  row: ItemRecord,
  changes?: { purchasePrice: number; quantity: string },
  rect?: DOMRect,
) => Promise<boolean>;
type ListProps = {
  items: ItemRecord[];
  today: string;
  open: (id: string) => void;
};
export function Cycle({
  item,
  today,
  items,
  action,
  busy,
  open,
  detail = false,
}: {
  item: ItemRecord;
  today: string;
  items: ItemRecord[];
  action: BatchAction;
  busy: boolean;
  open: (id: string) => void;
  detail?: boolean;
}) {
  const { owners } = useContext(Display);
  const [editing, edit] = useState(false),
    [failed, setFailed] = useState(false),
    [price, set] = useState(""),
    [quantity, change] = useState("");
  const paid = parseAmount(price, item.currency);
  const c = cost(item, today),
    done = item.status === "finished",
    quiet = useQuiet();
  const wasActive = useRef(!done);
  const stamp = done && wasActive.current;
  useEffect(() => {
    wasActive.current = !done;
  }, [done]);
  const average = done ? null : averageConsumptionDays(items, item);
  const owner = owners.find((o) => o.id === item.ownerId)?.name;
  const successor = items.find((i) => i.reorderedFrom === item.id);
  const summary = (
    <>
      <div className="batchTitle">
        {!detail && (
          <Cover
            anchor="photo"
            category={item.categoryId}
            image={item.imageDataUrl}
          />
        )}
        <div>
          {!detail && <b data-anchor="title">{item.name}</b>}
          <small>
            {owner} · {item.quantity || "一批"}
            {!detail && (
              <>
                {" "}
                · <Money currency={item.currency} value={item.purchasePrice} />
              </>
            )}
          </small>
          <motion.strong
            data-anchor={c.days ? "metric" : undefined}
            key={String(done)}
            style={{ display: "block" }}
            initial={
              stamp && !quiet ? { rotate: -6, scale: 1.18, opacity: 0 } : false
            }
            animate={{ rotate: 0, scale: 1, opacity: 1 }}
            transition={controlSpring}
          >
            {done
              ? "已用完 · 共 " + c.days + " 天"
              : c.days
                ? "在用第 " + c.days + " 天"
                : "待生效"}
          </motion.strong>
        </div>
      </div>
      <div className="ticks">
        <i
          style={{ left: Math.min(100, (c.days / (average || 1)) * 100) + "%" }}
        />
        {average && (
          <span
            style={{
              left: Math.min(100, (average / Math.max(1, c.days)) * 100) + "%",
            }}
          />
        )}
      </div>
      <small className="between">
        {chineseDate(item.purchaseDate)}{" "}
        <span>
          {average ? "通常 " + Number(average.toFixed(1)) + " 天" : ""}
        </span>
        {item.status === "finished" ? chineseDate(item.finishedDate) : "今天"}
      </small>
    </>
  );
  return (
    <article className="batch">
      {!detail ? (
        <button
          data-item-id={item.id}
          data-anchor="surface"
          data-source="batches"
          className="batchMain"
          onClick={() => open(item.id)}
        >
          {summary}
        </button>
      ) : (
        summary
      )}
      <div className="between">
        <div>
          {done ? "定格 " : c.days ? "今天用完将定格为 " : ""}
          {!!c.days && <ItemDaily {...c} />}
        </div>
        {done && successor ? (
          <button className="soft" onClick={() => open(successor.id)}>
            已复购 · 查看下一批
          </button>
        ) : (
          !!c.days && (
            <button
              className={done ? "soft" : "primary"}
              disabled={busy}
              onClick={(e) =>
                action(item, undefined, e.currentTarget.getBoundingClientRect())
              }
            >
              {done ? "再来一单" : "已用完"}
            </button>
          )
        )}
      </div>
      {done && !successor && (
        <div className="between">
          <small>原价记入今天，仅本机记录</small>
          <button
            onClick={() => {
              pulse();
              set(formatCurrency(item.purchasePrice, item.currency));
              change(item.quantity ?? "");
              setFailed(false);
              edit(true);
            }}
          >
            改价
          </button>
        </div>
      )}
      {editing && (
        <Actions
          title="再来一单"
          dismissLabel="取消"
          close={() => {
            if (!busy) edit(false);
          }}
        >
          {failed && <em role="alert">复购未保存，请核对后重试</em>}
          <label>
            本次实付
            <input
              inputMode="decimal"
              value={price}
              onChange={(e) => set(e.target.value)}
            />
          </label>
          <label>
            数量
            <input value={quantity} onChange={(e) => change(e.target.value)} />
          </label>
          <button
            className="primary"
            disabled={busy || paid === undefined}
            onClick={async (e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              if (paid === undefined) return;
              setFailed(false);
              if (await action(item, { purchasePrice: paid, quantity }, rect))
                edit(false);
              else setFailed(true);
            }}
          >
            确认复购
          </button>
        </Actions>
      )}
    </article>
  );
}
export function Batches({
  entry,
  pools,
  openPool,
  items,
  today,
  open,
  action,
  all,
  busy,
}: {
  entry: React.ReactNode;
  pools: BurnPool[];
  openPool?: (id: string) => void;
  action: BatchAction;
  all: ItemRecord[];
  busy: boolean;
} & ListProps) {
  const quiet = useQuiet();
  const active = items.filter(
    (i) => i.status === "active" && i.purchaseDate <= today,
  );
  const totals = new Map<number, bigint>();
  for (const i of active)
    addDaily(totals, cost(i, today).days, BigInt(purchase(i)));
  const current = pools.filter((p) => p.status === "active");
  let pending = 0;
  for (const pool of current) {
    const { overall } = analyzePool(pool, today);
    if (overall)
      addDaily(totals, overall.days, BigInt(overall.primaryConsumed));
    else pending++;
  }
  const finishedOnly =
    !pools.length &&
    items.length > 0 &&
    items.every((i) => i.status === "finished");
  return (
    <div className="cycles">
      <header className="batchHead">
        {finishedOnly ? (
          <small>
            已用完 {items.length} 件 · 购入合计{" "}
            <Money value={items.reduce((sum, r) => sum + purchase(r), 0)} />
          </small>
        ) : (
          <small>
            在用 {active.length + current.length} 件 · 在用日均{" "}
            <Money value={roundedDaily(totals)} daily /> · 已用完{" "}
            {items.filter((i) => i.status === "finished").length} 件
            {pending > 0 && " · " + pending + " 件待估算"}
          </small>
        )}
        {entry}
      </header>
      {openPool &&
        pools.map((pool) => (
          <BurnPoolCard
            key={pool.id}
            pool={pool}
            today={today}
            onOpen={() => openPool(pool.id)}
          />
        ))}
      {items.map((item) => (
        <motion.div
          key={item.id}
          layout={quiet ? false : "position"}
          transition={controlSpring}
        >
          <Cycle {...{ item, today, open, action, busy }} items={all} />
        </motion.div>
      ))}
    </div>
  );
}
export function JournalDetail({
  open,
  item,
  today,
  action,
  items,
  busy,
}: {
  open: (id: string) => void;
  item: ItemRecord;
  today: string;
  items: ItemRecord[];
  action: BatchAction;
  busy: boolean;
}) {
  return (
    <section className="stack">
      <small>
        {item.itemKind === "instant"
          ? presets[item.quickPreset ?? "other"]
          : "消耗品"}{" "}
        · {item.channel}
      </small>
      <div className="display">
        <Money currency={item.currency} value={item.purchasePrice} />
      </div>
      <p>
        {chineseDate(item.purchaseDate)}{" "}
        {item.itemKind === "instant" && (item.occurredTime ?? "时间未记")}
      </p>
      {item.storeName && <p>{item.storeName}</p>}
      <Labels item={item} />
      {item.itemKind === "consumable" && (
        <Cycle detail {...{ item, today, action, items, open, busy }} />
      )}
      <div className="row wrap">
        {item.tags.map((t) => (
          <small key={t}>#{t}</small>
        ))}
      </div>
      <p className="note">{item.note}</p>
    </section>
  );
}
