import { Finance, ChargeLink } from "./pay/Today";

import { StartupLedger } from "./StartupLedger";
import { flowAmount } from "../domain/cashflow";

import { useContext, useState, useLayoutEffect, useRef } from "react";
import { motion } from "motion/react";
import { Check } from "lucide-react";
import { Choice, Money } from "../components/Parts";
import { spendingSummary } from "../domain/cost";
import { pulse } from "../services/haptics";
import { useQuiet, controlSpring } from "../theme/motion";
import { ranges, type Range } from "./StatsFilter";
import type { Snapshot } from "./Home";
import { kinds } from "./Quick";
import type { ItemRecord } from "../domain/model";
const sections = ["durable", "consumable", "instant"] as const;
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
  const finance = useContext(Finance)!;
  const today = finance?.today ?? deviceDay;
  const [monthly, group] = useState(false),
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
  let spending, trend, summary;
  try {
    summary = finance.startup(owner);
  } catch {
    summary = null;
  }
  const estimate = summary ? (
    <StartupLedger
      showComparison
      data={data}
      summary={summary}
      routes={finance.routes}
      onSalary={finance.earnings}
    />
  ) : (
    <em>估算超出范围，请核对原记录</em>
  );
  const payments = flows.filter((f) => f.date >= start);
  const visiblePayments = !category || category === fixedId ? payments : [];
  const visible = items.filter(
    (i) => i.purchaseDate >= start && (!category || i.categoryId === category),
  );
  try {
    const paid = payments.map((f) => ({
      ...f,
      categoryId: fixedId,
      amount: flowAmount(f),
    }));
    spending = spendingSummary(items, today, { range }, paid);
    trend = !category
      ? spending
      : spendingSummary(visible, today, {}, category === fixedId ? paid : []);
  } catch {
    return (
      <div className="stack living">
        {estimate}
        <em>历史账合计超出范围，请调整筛选</em>
      </div>
    );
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
  const values = monthly
    ? new Map(trend.months.map((m) => [m.month, m.amount]))
    : new Map(trend.days.map((d) => [d.date, d.amount]));
  const dates = periods(start, today, monthly);
  const peak = Math.max(1, ...dates.map((d) => values.get(d) ?? 0));
  const selected = visible.filter((i) => i.purchaseDate.startsWith(period));
  function row(i: ItemRecord, caption: string, amount: React.ReactNode) {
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
      </button>
    );
  }
  function reset() {
    pick("");
    filter("");
  }
  return (
    <div className="stack living">
      {estimate}
      {data.charges.length > 0 && <ChargeLink />}
      <h2>历史账</h2>
      <small>
        日期和标签只筛历史账 · {start} — {today}
      </small>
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
            {sections.map((k) =>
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
