import { chineseDate } from "../components/Parts";
import { useContext, useState, useRef, useEffect } from "react";
import { motion } from "motion/react";
import {
  Coffee,
  Utensils,
  Bus,
  ShoppingBag,
  ReceiptText,
  Sun,
  Moon,
  Cookie,
} from "lucide-react";
import { Actions } from "../components/Actions";
import { Cover, Display, ItemDaily, Money } from "../components/Parts";
import {
  cost,
  addDaily,
  roundedDaily,
  averageConsumptionDays,
  instantLedger,
  spendingSummary,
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
const icons = {
  coffee: Coffee,
  lunch: Utensils,
  transport: Bus,
  daily: ShoppingBag,
  other: ReceiptText,
  breakfast: Sun,
  dinner: Moon,
  snack: Cookie,
};
export function Journal({ items, today, open }: ListProps) {
  const { owners } = useContext(Display);
  let groups, month;
  try {
    groups = instantLedger(items);
    month = spendingSummary(items, today, { range: "month" }).totalCents;
  } catch {
    return <em>金额合计超出范围，请调整筛选</em>;
  }
  return (
    <div className="journal">
      <small>今日支出</small>
      <div className="display">
        <Money
          value={groups.find((g) => g.date === today)?.subtotalCents ?? 0}
        />
      </div>
      <small>
        本月支出 <Money value={month} /> · 仅即时消费
      </small>
      {groups.map((g) => (
        <section key={g.date}>
          <div className="between">
            <small>
              {g.date === today ? "今天" : g.date} · {g.items.length} 笔
            </small>
            {g.date !== today && <Money value={g.subtotalCents} />}
          </div>
          {g.items.map((i) => {
            const Icon = icons[i.quickPreset ?? "other"];
            return (
              <button
                key={i.id}
                data-item-id={i.id}
                className="entry"
                onClick={() => open(i.id)}
              >
                <span>
                  <Icon size={17} />
                </span>
                <div>
                  {i.name}
                  <small>
                    {i.occurredTime ?? "时间未记"} ·{" "}
                    {owners.find((o) => o.id === i.ownerId)?.name}
                  </small>
                </div>
                <Money currency={i.currency} value={i.purchasePrice} />
              </button>
            );
          })}
        </section>
      ))}
    </div>
  );
}
export function Cycle({
  item,
  today,
  items,
  action,
  busy,
  open,
}: {
  item: ItemRecord;
  today: string;
  items: ItemRecord[];
  action: BatchAction;
  busy: boolean;
  open?: (id: string) => void;
}) {
  const { owners } = useContext(Display);
  const [editing, edit] = useState(false),
    [price, set] = useState(formatCurrency(item.purchasePrice, item.currency)),
    [quantity, change] = useState(item.quantity ?? "");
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
        {open && (
          <Cover
            anchor="photo"
            category={item.categoryId}
            image={item.imageDataUrl}
          />
        )}
        <div>
          {open && <b data-anchor="title">{item.name}</b>}
          <small>
            {owner} · {item.quantity || "一批"}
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
      {open ? (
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
          <button
            className="soft"
            onClick={() => open?.(successor.id)}
            disabled={!open}
          >
            已复购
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
          <small>
            按上次 <Money currency={item.currency} value={item.purchasePrice} />{" "}
            · 今天 · {owner}
            <br />
            只在记物新增记录
          </small>
          <button
            onClick={() => {
              pulse();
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
          close={() => {
            if (!busy) edit(false);
          }}
        >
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
              edit(false);
              await action(item, { purchasePrice: paid, quantity }, rect);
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
  items,
  today,
  open,
  action,
  all,
  busy,
}: { action: BatchAction; all: ItemRecord[]; busy: boolean } & ListProps) {
  const quiet = useQuiet();
  const active = items.filter(
    (i) => i.status === "active" && i.purchaseDate <= today,
  );
  const totals = new Map<number, bigint>();
  for (const i of active)
    addDaily(totals, cost(i, today).days, BigInt(purchase(i)));
  const finishedOnly =
    items.length > 0 && items.every((i) => i.status === "finished");
  return (
    <div className="cycles">
      {finishedOnly ? (
        <small>
          已用完 {items.length} 件 · 购入合计{" "}
          <Money value={items.reduce((sum, r) => sum + purchase(r), 0)} />
        </small>
      ) : (
        <small>
          在用 {active.length} 件 · 在用日均{" "}
          <Money value={roundedDaily(totals)} daily /> · 已用完{" "}
          {items.filter((i) => i.status === "finished").length} 件
        </small>
      )}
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
  item,
  today,
  action,
  items,
  busy,
}: {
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
        <Cycle {...{ item, today, action, items, busy }} />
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
