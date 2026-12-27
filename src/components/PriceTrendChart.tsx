import { useContext, useId, useState, type PointerEvent } from "react";
import {
  formatCurrency,
  currencyPrefix,
  type Currency,
} from "../domain/currency";
import { localDay } from "../domain/cost";
import { summarizePriceTrend, type PricePoint } from "../domain/priceHistory";
import { pulse } from "../services/haptics";
import { useQuiet } from "../theme/motion";
import { Display, chineseDate } from "./Parts";
import "./priceTrend.css";

const labels = {
  purchase: "购入",
  auto_fetch: "自动抓取",
  manual: "手动",
  screenshot_ocr: "截图识别",
};

export function PriceTrendChart({
  currency = "CNY",
  history,
  purchasePriceCents,
}: {
  currency?: Currency;
  history: readonly PricePoint[];
  purchasePriceCents: number;
}) {
  const id = useId();
  const quiet = useQuiet();
  const { currencySymbol } = useContext(Display);
  const [selected, select] = useState<number>();
  const money = (value: number) =>
    currencyPrefix(currency, currencySymbol) + formatCurrency(value, currency);
  if (history.length < 2)
    return (
      <small className="trendHint">
        购入 {money(purchasePriceCents)} · 再记一次现价即可查看走势
      </small>
    );
  const { minCents, maxCents } = summarizePriceTrend(
    purchasePriceCents,
    history,
  );
  const last = history.length - 1;
  const index = Math.min(selected ?? last, last);
  const current = history[index];
  const delta = current.priceCents - purchasePriceCents;
  const description = [
    chineseDate(localDay(new Date(current.recordedAt))),
    labels[current.source],
    money(current.priceCents),
    delta === 0
      ? "与购入价持平"
      : (delta > 0 ? "比购入高 " : "比购入低 ") + money(Math.abs(delta)),
  ].join(" · ");
  // Equal spacing keeps same-day observations and long gaps selectable.
  const y = (price: number) =>
    maxCents === minCents
      ? 50
      : 86 - 72 * ((price - minCents) / (maxCents - minCents));
  const points = history.map((p, i) => ({
    x: (i * 300) / last,
    y: y(p.priceCents),
  }));
  const path = points.reduce((d, p, i) => {
    if (!i) return "M0 " + p.y;
    const prev = points[i - 1],
      mid = (prev.x + p.x) / 2;
    return d + ` C${mid} ${prev.y} ${mid} ${p.y} ${p.x} ${p.y}`;
  }, "");
  function choose(i: number) {
    if (i === selected) return;
    select(i);
    pulse("Light", "price-trend");
  }
  function point(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary) return;
    if (event.type === "pointerdown")
      event.currentTarget.setPointerCapture(event.pointerId);
    else if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const { left, width } = event.currentTarget.getBoundingClientRect();
    choose(
      Math.max(
        0,
        Math.min(last, Math.round(((event.clientX - left) * last) / width)),
      ),
    );
  }
  const extrema = [
    ...new Set(
      [minCents, maxCents].map((value) =>
        history.findIndex((p) => p.priceCents === value),
      ),
    ),
  ].filter((i) => i >= 0);
  return (
    <section className="priceTrend" aria-label="价格走势">
      <div className="trendTitle">
        <strong>价格走势</strong>
        <span>购入 {money(purchasePriceCents)}</span>
      </div>
      <div className="trendPlot" onPointerDown={point} onPointerMove={point}>
        <svg
          viewBox="0 0 300 100"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id={id} x2="0" y2="1">
              <stop stopColor="currentColor" stopOpacity=".32" />
              <stop offset="1" stopColor="currentColor" stopOpacity=".02" />
            </linearGradient>
          </defs>
          <path d={path + " L300 100 H0 Z"} fill={"url(#" + id + ")"} />
          <line
            x2="300"
            y1={y(purchasePriceCents)}
            y2={y(purchasePriceCents)}
            stroke="var(--muted)"
            strokeDasharray="4 4"
          />
          <path
            className={quiet ? undefined : "trendDraw"}
            d={path}
            pathLength="1"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
          />
          {extrema.map((i) => (
            <circle
              key={history[i].recordedAt + history[i].source}
              cx={points[i].x}
              cy={points[i].y}
              r="3"
              fill="currentColor"
            />
          ))}
          <line
            x1={points[index].x}
            x2={points[index].x}
            y1={points[index].y}
            y2="100"
            stroke="currentColor"
            opacity=".6"
          />
          <circle
            cx={points[index].x}
            cy={points[index].y}
            r="4"
            fill="var(--card)"
            stroke="currentColor"
            strokeWidth="2"
          />
        </svg>
        <input
          type="range"
          min={0}
          max={last}
          value={index}
          onChange={(e) => choose(Number(e.target.value))}
          aria-label="查看历史价格"
          aria-valuetext={description}
        />
      </div>
      <div className="trendRange">
        <span>最低 {money(minCents)}</span>
        <span>最高 {money(maxCents)}</span>
      </div>
      <output>{description}</output>
    </section>
  );
}
