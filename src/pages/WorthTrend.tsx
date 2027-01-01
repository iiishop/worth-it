import { useContext, useState } from "react";
import { motion } from "motion/react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Choice, Display, Money } from "../components/Parts";
import { useQuiet } from "../theme/motion";
import type { Currency } from "../domain/currency";
import type { NetWorthSnapshotRecord as Point } from "../domain/holdings";
import {
  formatCurrencyCounts,
  type CurrencyCount,
} from "../domain/worthHistory";
import { pulse } from "../services/haptics";

export function Breakdown({
  row,
  currency,
  showUnit = false,
}: {
  row: Point;
  currency?: Currency;
  showUnit?: boolean;
}) {
  const { baseCurrency } = useContext(Display);
  const unit = currency ?? row.baseCurrency ?? baseCurrency;
  return (
    <div className="assetReading">
      <div className="between">
        <span className="assetDate">
          <b>{row.date}</b>
          {showUnit && <small className="assetUnit">{unit}</small>}
        </span>
        <Money currency={unit} value={row.totalNetWorthCents} />
      </div>
      <small>
        现金 <Money currency={unit} value={row.cashFlowNetCents} /> · 好物{" "}
        <Money currency={unit} value={row.durableMarketCents} /> · 持仓{" "}
        <Money currency={unit} value={row.holdingsMarketCents} />
      </small>
      {row.missingRateCount ||
      row.missingCloseCount ||
      row.missingDurableCount ? (
        <small>部分估算</small>
      ) : null}
    </div>
  );
}
const day = (r: Point) => Date.parse(r.date) / 86400000;
export function WorthTrend({
  base,
  other = [],
  rows,
  details,
  wallet,
}: {
  base: Currency;
  other?: readonly CurrencyCount[];
  rows: Point[];
  details: () => void;
  wallet?: () => void;
}) {
  const [span, range] = useState("30"),
    [date, select] = useState("");
  const [switched, setSwitched] = useState(false);
  const quiet = useQuiet();
  const end = day(rows.at(-1)!);
  const points = rows.filter(
    (r) => span === "all" || end - day(r) < Number(span),
  );
  const first = day(points[0]);
  const values = points.map((r) => r.totalNetWorthCents);
  const low = Math.min(...values),
    high = Math.max(...values);
  const x = (r: Point) =>
    first === end ? 150 : 8 + (284 * (day(r) - first)) / (end - first);
  const y = (v: number) =>
    low === high ? 72 : 134 - 124 * ((v - low) / (high - low));
  const index = points.findIndex((r) => r.date === date);
  const i = index < 0 ? points.length - 1 : index;
  const current = points[i];
  const groups: Point[][] = [];
  for (const r of points) {
    const prev = groups.at(-1)?.at(-1);
    if (!prev || day(r) - day(prev) > 1) groups.push([]);
    groups.at(-1)!.push(r);
  }
  function pick(n: number) {
    if (n !== i) pulse("Light", "trend");
    select(points[n].date);
  }
  function seek(e: React.PointerEvent<SVGSVGElement>) {
    const box = e.currentTarget.getBoundingClientRect(),
      xp = ((e.clientX - box.left) * 300) / box.width;
    pick(
      points.reduce(
        (best, r, n) =>
          Math.abs(x(r) - xp) < Math.abs(x(points[best]) - xp) ? n : best,
        0,
      ),
    );
  }
  return (
    <>
      <div className="between">
        <b>每日走势</b>
        <Choice
          label="走势区间"
          value={span}
          select={(v) => {
            if (v === span) return;
            setSwitched(true);
            range(v);
            select("");
          }}
          options={[
            ["7", "7 天"],
            ["30", "30 天"],
            ["all", "全部"],
          ]}
        />
      </div>
      <div className="assetReveal" data-switched={switched}>
        <svg
          key={span}
          className="assetPlot"
          viewBox="0 0 300 144"
          preserveAspectRatio="none"
          role="img"
          aria-label={
            base +
            " 净资产走势 · 已记录 " +
            points.length +
            " 天" +
            (other.length
              ? " · 另有 " + formatCurrencyCounts(other) + " 保留原币"
              : "")
          }
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            seek(e);
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) seek(e);
          }}
        >
          <defs>
            <linearGradient id="worthFade" x2="0" y2="1">
              <stop stopColor="var(--brand)" stopOpacity=".35" />
              <stop offset="1" stopColor="var(--brand)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {[12, 72, 132].map((y) => (
            <path
              key={y}
              d={"M0 " + y + "h300"}
              stroke="var(--hairline)"
              strokeDasharray="3 5"
            />
          ))}
          {low < 0 && high > 0 && (
            <path d={"M0 " + y(0) + "h300"} stroke="var(--muted)" />
          )}
          {groups.map((g) => {
            const line =
              "M" +
              g.map((r) => x(r) + " " + y(r.totalNetWorthCents)).join(" L");
            return g.length === 1 ? (
              <circle
                key={g[0].date}
                cx={x(g[0])}
                cy={y(g[0].totalNetWorthCents)}
                r="3"
                fill="var(--accent)"
              />
            ) : (
              <g key={g[0].date}>
                <path
                  d={line + " V144 H" + x(g[0]) + "Z"}
                  fill="url(#worthFade)"
                />
                <path
                  d={line}
                  stroke="var(--accent)"
                  strokeWidth="2.5"
                  strokeLinejoin="round"
                  fill="none"
                />
              </g>
            );
          })}
          <path
            d={"M" + x(current) + " 0v144"}
            stroke="var(--muted)"
            strokeDasharray="3 4"
          />
          <motion.circle
            initial={quiet ? false : { scale: 0.8 }}
            animate={{ scale: 1 }}
            cx={x(current)}
            cy={y(current.totalNetWorthCents)}
            r={5}
            stroke="var(--card)"
            strokeWidth="2"
            fill="var(--accent)"
          />
        </svg>
        {date && (
          <span
            className="assetBubble"
            style={{
              left: Math.max(22, Math.min(78, x(current) / 3)) + "%",
              top: y(current.totalNetWorthCents) < 60 ? 94 : 8,
            }}
          >
            {current.date}
          </span>
        )}
      </div>
      <small className="assetDays">
        {base} · 已记录 {points.length} 天
      </small>
      {other.length > 0 && (
        <small className="assetOtherScope">
          另有 {formatCurrencyCounts(other)}
          保留原币 · 每日明细可查，切回原主币看走势
        </small>
      )}
      <div className="assetNav">
        <button disabled={!i} aria-label="前一天" onClick={() => pick(i - 1)}>
          <ChevronLeft />
        </button>
        <button
          onClick={() => {
            pulse();
            select("");
          }}
        >
          回到最新
        </button>
        <button
          disabled={i === points.length - 1}
          aria-label="后一天"
          onClick={() => pick(i + 1)}
        >
          <ChevronRight />
        </button>
      </div>
      <div aria-live="polite">
        <Breakdown row={current} currency={base} />
        {wallet && current.cashSource === "wallet" && date && (
          <button onClick={wallet}>卡包 · 查看当前余额</button>
        )}
      </div>
      <button onClick={details}>
        查看每日明细
        <ChevronRight size={16} />
      </button>
    </>
  );
}
