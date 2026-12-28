import { Finance, ChargeLink, TodayLink } from "./pay/Today";
import { withFixedCosts, poolDaily } from "../data/posting";
import { flowAmount } from "../domain/cashflow";
import { purchase } from "../domain/currency";
import { useContext, useState, useLayoutEffect, useRef } from "react";
import { motion } from "motion/react";
import { Headphones, Milk, Utensils, ChevronRight, Check } from "lucide-react";
import { Choice, Money } from "../components/Parts";
import {
  computeDailyLivingCost,
  spendingSummary,
  roundedDaily,
  naturalCost,
  instantLedger,
} from "../domain/cost";
import { pulse } from "../services/haptics";
import { useQuiet, controlSpring } from "../theme/motion";
import { ranges, type Range } from "./StatsFilter";
import type { Snapshot } from "./Home";
import { type Kind, kinds } from "./Quick";
import type { ItemRecord } from "../domain/model";
const sections = [
  ["durable", "在役好物", Headphones, 1],
  ["consumable", "消耗品", Milk, 4],
  ["instant", "餐饮与日常", Utensils, 3],
] as const;
const day = 86400000;
function periods(start: string, end: string, monthly: boolean) {
  const result: string[] = [];
  const date = new Date(end);
  if (monthly) date.setUTCDate(1);
  const length = monthly ? 7 : 10;
  while (
    date.toISOString().slice(0, length) >= start.slice(0, length) &&
    result.length < 366
  ) {
    result.push(date.toISOString().slice(0, length));
    if (monthly) date.setUTCMonth(date.getUTCMonth() - 1);
    else date.setUTCDate(date.getUTCDate() - 1);
    if (date.getUTCFullYear() < 0) break;
  }
  return result.reverse();
}
export function Living({
  active,
  data,
  today: deviceDay,
  owner,
  range,
  tag,
  open,
  openFlow,
}: {
  active: boolean;
  data: Snapshot;
  today: string;
  owner: string;
  range: Range;
  tag: string;
  openFlow: (id: string) => void;
  open: (id: string, source: string) => void;
}) {
  const today = useContext(Finance)?.today ?? deviceDay;
  const [part, expand] = useState(""),
    [monthly, group] = useState(false),
    [period, pick] = useState(""),
    [category, filter] = useState("");
  const quiet = useQuiet(),
    chart = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (chart.current) chart.current.scrollLeft = chart.current.scrollWidth;
  }, [owner, tag, monthly, range, category, active]);
  useLayoutEffect(() => {
    pick("");
    filter("");
  }, [owner, tag, range]);
  useLayoutEffect(() => group(range === "year" || range === "all"), [range]);
  if (!active) return null;
  const rows = data.items.filter(
    (i) =>
      (!owner || i.ownerId === owner) &&
      !i.isReceivedGift &&
      i.purchaseDate <= today,
  );
  const items = rows.filter((i) => !tag || i.tags.includes(tag));
  const flows = data.flows.filter(
    (f) =>
      f.direction === "living" &&
      f.date <= today &&
      (!owner || f.ownerId === owner) &&
      (!tag || f.tags.includes(tag)),
  );
  // Imported item category IDs are user data, so reserve a distinct key.
  let fixedId = "recurring";
  while (data.categories.some((c) => c.id === fixedId)) fixedId += "-";
  const categories = [...data.categories, { id: fixedId, name: "周期扣费" }];
  const start =
    range === "month"
      ? today.slice(0, 7) + "-01"
      : range === "year"
        ? today.slice(0, 4) + "-01-01"
        : range === "30d"
          ? new Date(Date.parse(today) - 29 * day).toISOString().slice(0, 10)
          : items.reduce(
              (v, i) => (v < i.purchaseDate ? v : i.purchaseDate),
              flows.reduce((v, f) => (v < f.date ? v : f.date), today),
            );
  const days = (Date.parse(today) - Date.parse(start)) / day + 1;
  let daily, spending, trend, total, poolCost;
  const payments = flows.filter((f) => f.date >= start);
  const visiblePayments = !category || category === fixedId ? payments : [];
  const visible = items.filter(
    (i) => i.purchaseDate >= start && (!category || i.categoryId === category),
  );
  try {
    daily = computeDailyLivingCost(items, days, today);
    poolCost = poolDaily(data.pools, today, owner, tag);
    total = withFixedCosts(
      daily.totalDailyLivingCents + poolCost,
      data.postings,
      data.flows,
      today,
      owner,
      tag,
      data.charges,
    );
    const paid = payments.map((f) => ({
      ...f,
      categoryId: fixedId,
      amount: flowAmount(f),
    }));
    spending = spendingSummary(items, today, { range }, paid);
    trend = !category
      ? spending
      : spendingSummary(visible, today, {}, category === fixedId ? paid : []);
    if (!Number.isSafeInteger(daily.totalDailyLivingCents)) throw Error();
  } catch {
    return <em>合计超出范围，请调整筛选</em>;
  }
  const currentCategory = categories.find(
    (c) =>
      c.id === category &&
      spending.categories.some((g) => g.categoryId === category),
  );
  if (category && !currentCategory) {
    filter("");
    pick("");
  }
  function paymentRow(f: (typeof payments)[number]) {
    return (
      <button className="line" key={f.id} onClick={() => openFlow(f.id)}>
        <span>
          <b>{f.note ?? "周期扣费"}</b>
          <small>{f.date} · 本人实付</small>
        </span>
        <Money value={flowAmount(f)} />
      </button>
    );
  }
  const fixed =
    total === null ? null : total - daily.totalDailyLivingCents - poolCost;
  const pct = (n: number) =>
    total ? Math.round((10000 * n) / total) / 100 : 0;
  const values = monthly
    ? new Map(trend.months.map((m) => [m.month, m.amount]))
    : new Map(trend.days.map((d) => [d.date, d.amount]));
  const dates = periods(start, today, monthly);
  const peak = Math.max(1, ...dates.map((d) => values.get(d) ?? 0));
  const selected = visible.filter((i) => i.purchaseDate.startsWith(period));
  const toggle = (k: Kind) => {
    pulse();
    expand(part === k ? "" : k);
  };
  function row(
    i: ItemRecord,
    caption: string,
    amount: React.ReactNode,
    contribution?: number,
  ) {
    return (
      <button
        key={i.id}
        className="line"
        onClick={() => open(i.id, "living-" + i.id)}
      >
        <span>
          <b>{i.name}</b>
          <small>{caption}</small>
        </span>
        {amount}
        {contribution !== undefined && (
          <span className="contribution">
            本期折算 <Money daily value={contribution} />
          </span>
        )}
      </button>
    );
  }
  function reset() {
    pick("");
    filter("");
  }
  return (
    <div className="stack living">
      <small className="scopeLine">
        {data.owners.find((o) => o.id === owner)?.name ?? "全部归属"} ·{" "}
        {ranges[range]}
        {tag && " · #" + tag}
      </small>
      <div className="totals">
        <div>
          <small>总支出</small>
          <Money value={spending.totalCents} />
        </div>
      </div>
      <section className="stack ledgerCategories">
        {" "}
        <h2>支出分类</h2>
        {[...spending.categories]
          .sort((a, b) => b.amount - a.amount)
          .map((c) => (
            <button
              className="line"
              style={{ backgroundSize: c.basisPoints / 100 + "% 5px" }}
              key={c.categoryId}
              aria-pressed={category === c.categoryId}
              onClick={() => {
                pulse();
                pick("");
                filter(category === c.categoryId ? "" : c.categoryId);
              }}
            >
              {category === c.categoryId && <Check size={18} />}
              <span>
                {categories.find((r) => r.id === c.categoryId)?.name} ·{" "}
                {c.basisPoints / 100}%
              </span>
              <Money value={c.amount} />
            </button>
          ))}
        {category && visiblePayments.map(paymentRow)}
        {category &&
          visible.map((i) =>
            row(
              i,
              i.purchaseDate,
              <Money currency={i.currency} value={i.purchasePrice} />,
            ),
          )}
      </section>
      <section className="sunrise">
        <h2>每日开机成本</h2>
        <div className="display">
          {total === null ? "待核" : <Money value={total} daily />}
        </div>
        <small>
          {start} — {today}
          <br />
          {total === null
            ? "周期扣费待核，请检查汇率或扣费计划"
            : items.length
              ? "在役好物按今天，消耗和日常按有效 " +
                daily.effectiveDays +
                " 天"
              : total
                ? null
                : "暂无记录"}
        </small>
        {poolCost > 0 && (
          <small>
            储值额度池 · 总体日均 <Money value={poolCost} daily />
          </small>
        )}
        {fixed !== null && fixed > 0 && (
          <small>
            固定扣费 <Money value={fixed} daily />
            ，按服务天数分摊
          </small>
        )}
        <div className="livingBar">
          {sections.map(
            ([k, name, , n]) =>
              total !== null &&
              daily[`${k}DailyCents`] > 0 && (
                <button
                  key={k}
                  aria-label={name + "占比"}
                  style={{ width: pct(daily[`${k}DailyCents`]) + "%" }}
                  onClick={() => toggle(k)}
                >
                  <motion.i
                    key={quiet ? "static" : "animated"}
                    style={{ background: "var(--plot-" + n + ")" }}
                    initial={quiet ? false : { scaleX: 0 }}
                    animate={{ scaleX: 1, scaleY: part === k ? 1.22 : 1 }}
                    transition={quiet ? { duration: 0 } : controlSpring}
                  />
                </button>
              ),
          )}
          {poolCost > 0 && (
            <span
              style={{
                width: pct(poolCost) + "%",
                background: "var(--plot-5)",
              }}
            />
          )}
          {fixed !== null && fixed > 0 && (
            <span
              style={{ width: pct(fixed) + "%", background: "var(--plot-6)" }}
            />
          )}
        </div>
        {!total && <small>暂无可计算的占比</small>}
        {sections.map(([k, name, Icon, n]) => {
          const entries = daily.contributions.filter(
            (c) => c.row.itemKind === k,
          );
          return (
            <div key={k}>
              <button
                className="legendRow"
                aria-label={name}
                aria-expanded={part === k}
                onClick={() => toggle(k)}
              >
                <Icon size={19} color={"var(--plot-" + n + ")"} />
                <span>
                  {name}
                  <small>{pct(daily[`${k}DailyCents`])}%</small>
                </span>
                <Money value={daily[`${k}DailyCents`]} />
                {part === k ? <Check size={16} /> : <ChevronRight size={16} />}
              </button>
              {part === k && (
                <motion.div
                  key={quiet ? "static" : "animated"}
                  initial={quiet ? false : { opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={quiet ? { duration: 0 } : controlSpring}
                >
                  {!entries.length ? (
                    <small>当前范围暂无记录</small>
                  ) : k === "instant" ? (
                    <>
                      <small>
                        合计 <Money value={daily.instant} /> ÷{" "}
                        {daily.effectiveDays} 天
                      </small>
                      {instantLedger(entries.map((e) => e.row)).map((g) => (
                        <div key={g.date}>
                          <small>
                            {g.date} · <Money value={g.subtotalCents} />
                          </small>
                          {g.items.map((i) =>
                            row(
                              i,
                              i.occurredTime ?? "时间未记",
                              <Money
                                currency={i.currency}
                                value={i.purchasePrice}
                              />,
                            ),
                          )}
                        </div>
                      ))}
                    </>
                  ) : (
                    entries.map(({ row: i, days, overlap }) =>
                      row(
                        i,
                        i.purchaseDate +
                          " · " +
                          (k === "durable"
                            ? "陪伴 " + days + " 天"
                            : (i.status === "finished" ? "定格" : "在用") +
                              " " +
                              days +
                              " 天 · 重合 " +
                              overlap +
                              " 天") +
                          " · 单品日均",
                        <Money value={naturalCost(i, today).daily} />,
                        k === "consumable"
                          ? roundedDaily(
                              new Map([
                                [days, BigInt(purchase(i)) * BigInt(overlap)],
                              ]),
                              daily.effectiveDays,
                            )
                          : undefined,
                      ),
                    )
                  )}
                </motion.div>
              )}
            </div>
          );
        })}
        {data.charges.length > 0 && (
          <>
            <div className="payLine">
              固定扣费 · 今天{" "}
              {fixed === null ? (
                "待核"
              ) : (
                <>
                  {pct(fixed)}% <Money value={fixed} daily />
                </>
              )}
            </div>
            <ChargeLink />
          </>
        )}
        <TodayLink stats />
      </section>
      <section className="stack">
        <div className="between">
          {currentCategory && (
            <button
              className="soft categoryChip"
              aria-label="清除分类筛选"
              onClick={() => {
                pulse();
                reset();
              }}
            >
              {currentCategory.name} ×
            </button>
          )}
          <h2>本期真实支出</h2>
          <Money value={trend.totalCents} />
        </div>
        <Choice
          label="实付走势"
          value={monthly ? "m" : "d"}
          options={[
            ["d", "按日"],
            ["m", "按月"],
          ]}
          select={(v) => {
            group(v === "m");
            pick("");
          }}
        />
        <div className="histogram" ref={chart}>
          {dates.map((d) => (
            <button
              key={d}
              aria-label={d}
              aria-pressed={period === d}
              onClick={() => {
                pulse();
                pick(period === d ? "" : d);
              }}
            >
              <motion.i
                key={quiet ? "static" : "animated"}
                initial={quiet ? false : { scaleY: 0 }}
                animate={{ scaleY: (values.get(d) ?? 0) / peak }}
                transition={quiet ? { duration: 0 } : controlSpring}
              />
              <small>{d.slice(monthly ? 2 : 5)}</small>
            </button>
          ))}
        </div>
        {dates[0] > start.slice(0, monthly ? 7 : 10) && (
          <small>图示最近 366 期</small>
        )}
        {period && (
          <div>
            <b>
              {period} · <Money value={values.get(period) ?? 0} />
            </b>
            {visiblePayments
              .filter((f) => f.date.startsWith(period))
              .map(paymentRow)}
            {sections.map(([k]) =>
              selected
                .filter((i) => i.itemKind === k)
                .map((i) =>
                  row(
                    i,
                    kinds[k] + " · " + i.purchaseDate,
                    <Money currency={i.currency} value={i.purchasePrice} />,
                  ),
                ),
            )}
          </div>
        )}
      </section>
    </div>
  );
}
