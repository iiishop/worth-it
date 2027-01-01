import { Gift } from "lucide-react";
import { useContext, useLayoutEffect, useRef, useState } from "react";
import { motion, useInView } from "motion/react";
import { Actions } from "../components/Actions";
import { Cover, Display, Original, groupedAmount } from "../components/Parts";
import { cost } from "../domain/cost";
import { purchase, currencyPrefix, formatCurrency } from "../domain/currency";
import type { ItemRecord } from "../domain/model";
import { pulse } from "../services/haptics";
import { controlSpring, useQuiet } from "../theme/motion";
import { statuses } from "./workflow";

type Anchor = { id: string; top: number };
// A shorter card may need a temporary offset. Keep it local to that card's
// lifetime, including when the gallery is hidden behind another tab.
const clipped = new WeakMap<
  HTMLElement,
  { desired: number; applied: number }
>();
function firstCard(grid: HTMLElement, shift = 0): Anchor | undefined {
  for (const card of grid.querySelectorAll<HTMLElement>(".card")) {
    const box = card.getBoundingClientRect();
    if (box.bottom > shift) {
      const top = box.top - shift;
      if (top >= innerHeight) break;
      const saved = clipped.get(card);
      return {
        id: card.dataset.itemId!,
        top: saved && Math.abs(top - saved.applied) <= 1 ? saved.desired : top,
      };
    }
  }
}
function alignCard(grid: HTMLElement, anchor: Anchor) {
  const card = grid.querySelector<HTMLElement>(
    `[data-item-id="${CSS.escape(anchor.id)}"]`,
  );
  if (!card) return;
  const box = card.getBoundingClientRect();
  // Keep a strip visible even if the old offset exceeds the new card height.
  const top = Math.max(anchor.top, 10 - box.height);
  if (top !== anchor.top)
    clipped.set(card, { desired: anchor.top, applied: top });
  else clipped.delete(card);
  window.scrollBy(0, box.top - top);
  return true;
}

export type ScrollPosition = { y: number; card?: Anchor };
const homeGrid = () =>
  document.querySelector<HTMLElement>('.gridlist[data-source="home"]');
export function rememberPosition(): ScrollPosition {
  const grid = homeGrid();
  return {
    y: scrollY,
    card: scrollY && grid?.clientWidth ? firstCard(grid) : undefined,
  };
}
export function restorePosition(position?: ScrollPosition) {
  const grid = homeGrid();
  if (grid?.clientWidth && position?.card && alignCard(grid, position.card))
    return;
  window.scrollTo(0, position?.y ?? 0);
}

type Props = {
  items: ItemRecord[];
  today: string;
  open: (id: string) => void;
  source: string;
  masked?: boolean;
};
export function Gallery({ items, today, open, source, masked = false }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const previousTop = useRef<number>(undefined);
  // Measure intrinsic text, independent of the current column count or fit.
  useLayoutEffect(() => {
    const grid = host.current!;
    const values = Array.from(
      grid.querySelectorAll<HTMLElement>(".cardMetric, .cardExchange"),
    );
    function measure() {
      const width = grid.clientWidth;
      if (!width) return;
      const column = (width - parseFloat(getComputedStyle(grid).columnGap)) / 2;
      const widths = values.map((v) => v.offsetWidth);
      const rem = parseFloat(getComputedStyle(grid).fontSize);
      const single =
        rem >= 24 ||
        widths.some((w, i) => {
          // Reserve space beside the daily amount for the price or duration.
          const side =
            source === "home" && values[i].matches(".cardMetric")
              ? 2.5 * rem
              : 0;
          return w + side > column - 24;
        }) ||
        (source !== "home" &&
          Math.min((column - 16) * 0.6, 99) + 4.125 * rem + 20 > 190);
      // ResizeObserver runs after the header has reflowed. Reconstruct the
      // pre-resize viewport before selecting a card in the old column layout.
      const top = grid.getBoundingClientRect().top + window.scrollY;
      const shift = top - (previousTop.current ?? top);
      previousTop.current = top;
      if (grid.hasAttribute("data-single") !== single) {
        const anchor = window.scrollY ? firstCard(grid, shift) : undefined;
        grid.toggleAttribute("data-single", single);
        if (anchor) alignCard(grid, anchor);
      } else if (shift && window.scrollY > top - shift) {
        // Digit fitting can resize the overview again in the same frame.
        window.scrollBy(0, shift);
      }
      const lines = Array.from(grid.querySelectorAll<HTMLElement>(".cardSub"));
      const fallback = lines.map(
        (el) =>
          el.children.length > 1 &&
          el.children[0].getBoundingClientRect().width > el.clientWidth,
      );
      lines.forEach((el, i) => el.toggleAttribute("data-days", fallback[i]));
      const dayFit = lines.map((el) =>
        Math.min(
          1,
          (el.clientWidth - 1) /
            (el.lastElementChild as HTMLElement).offsetWidth,
        ),
      );
      lines.forEach((el, i) =>
        el.style.setProperty("--day-fit", String(dayFit[i])),
      );
      const limit = (single ? width : column) - 24;
      values.forEach((v, i) =>
        v.style.setProperty(
          "--fit",
          String(Math.min(1, (limit - 1) / widths[i])),
        ),
      );
    }
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    if (grid.parentElement) observer.observe(grid.parentElement);
    values.forEach((v) => observer.observe(v));
    grid.querySelectorAll(".cardSub span").forEach((v) => observer.observe(v));
    measure();
    return () => observer.disconnect();
  });
  return (
    <div ref={host} className="gridlist" data-source={source}>
      {items.map((item, index) => (
        <Card
          key={item.id}
          {...{ item, index, open, today, masked, home: source === "home" }}
        />
      ))}
    </div>
  );
}
function Card({
  item,
  index,
  home,
  masked,
  open,
  today,
}: {
  item: ItemRecord;
  home: boolean;
  masked: boolean;
  index: number;
  open: Props["open"];
  today: string;
}) {
  const { owners, currencySymbol, baseCurrency } = useContext(Display);
  const owner = owners.find((o) => o.id === item.ownerId);
  const [actions, showActions] = useState(false);
  const held = useRef(false);
  const ref = useRef<HTMLButtonElement>(null);
  const quiet = useQuiet(),
    visible = useInView(ref);
  const { days, net, daily, effectiveDays = days } = cost(item, today);
  const infrequent =
    item.status === "active" &&
    item.infrequentPeriods?.some(
      (p) => p.startDate <= today && (!p.endDate || p.endDate >= today),
    );
  const gift = item.isReceivedGift;
  const giftValue = gift && item.status === "active";
  const giftIcon = home && (gift || owner?.icon === "gift");
  const badge =
    item.status === "sold"
      ? "已出"
      : item.status === "retired"
        ? "退役"
        : infrequent
          ? "不常用"
          : gift
            ? "受赠"
            : item.ownerId === "self" || (giftIcon && owner?.id === "partner")
              ? ""
              : owner?.name;
  const price =
    item.status === "sold"
      ? item.resalePrice
      : item.status === "active"
        ? item.currentPrice
        : undefined;
  const daysAnchor = days && item.status === "active" ? "days" : undefined;
  const duration = days
    ? (item.status === "active" ? "陪伴 " : "共用 ") + days + " 天"
    : "待生效";
  const original =
    item.status === "sold"
      ? (item.resaleCurrency ?? item.currency)
      : item.currency;
  const prefix = currencyPrefix(baseCurrency, currencySymbol);
  const sub =
    giftValue || masked || price === undefined
      ? duration
      : (item.status === "sold" ? "回血 " : "现价 ") +
        currencyPrefix(original, currencySymbol) +
        formatCurrency(price, original)
          .replace(/\.00$/, "")
          .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const exchange =
    !giftValue && !masked && item.currency !== baseCurrency
      ? currencyPrefix(item.currency, currencySymbol) +
        groupedAmount(item.purchasePrice, item.currency) +
        " ≈ " +
        prefix +
        groupedAmount(purchase(item), baseCurrency)
      : undefined;
  const metric = giftValue
    ? price === undefined
      ? "收到礼物"
      : masked
        ? "••••"
        : currencyPrefix(original, currencySymbol) +
          groupedAmount(price, original).replace(/\.00$/, "")
    : !days
      ? "待生效"
      : daily === null
        ? "待计算"
        : masked
          ? "••••"
          : net > 0 && net < effectiveDays
            ? "< " + prefix + formatCurrency(1, baseCurrency)
            : (daily < 0 ? "−" : "") +
              prefix +
              formatCurrency(Math.abs(daily), baseCurrency);
  return (
    <motion.div
      className="cardPosition"
      data-lifted={actions}
      initial={quiet ? false : { opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      // Project item reordering only. A column change already places every
      // card at its new width and must not interpolate from the old column.
      layoutDependency={index}
      layout={!quiet && visible ? "position" : false}
      transition={{
        ...controlSpring,
        delay: quiet ? 0 : Math.min(index, 5) * 0.028,
        layout: controlSpring,
      }}
    >
      <button
        ref={ref}
        className="card"
        data-item-id={item.id}
        aria-label={[
          item.name,
          statuses[item.status],
          infrequent ? "不常用" : "",
          gift ? "受赠" : "",
          owner?.name,
          sub,
          exchange,
          (giftValue && price !== undefined ? "参考现价 " : "") +
            metric +
            (!giftValue && days && daily !== null ? "/天" : ""),
          "查看详情",
        ]
          .filter(Boolean)
          .join("，")}
        onPointerDown={() => (held.current = false)}
        onKeyDown={() => (held.current = false)}
        onContextMenu={(e) => {
          e.preventDefault();
          held.current = true;
          showActions(true);
          pulse("Medium");
        }}
        onClick={() => {
          if (!held.current) open(item.id);
          held.current = false;
        }}
      >
        <span className="cardFace" data-anchor="surface">
          <span className="cardPhoto" data-anchor="photo">
            <Cover category={item.categoryId} image={item.imageDataUrl} />
            {badge && (
              <span
                className={"corner " + (gift ? "gift" : "")}
                data-state={item.status}
              >
                {badge}
              </span>
            )}
          </span>
          {giftIcon && <Gift className="cardGift" size={15} aria-hidden />}
          <span className="title" data-anchor="title">
            {item.name}
          </span>
          <small className="cardSub">
            <span data-anchor={sub === duration ? daysAnchor : undefined}>
              {sub}
            </span>
            {sub !== duration && item.status !== "sold" && (
              <span data-anchor={daysAnchor}>{duration}</span>
            )}
          </small>
          {exchange && <span className="cardExchange">{exchange}</span>}
          <span className="metricLine">
            <strong
              className="cardMetric"
              data-anchor={days || giftValue ? "metric" : undefined}
            >
              {metric}
              {!giftValue && !!days && daily !== null && <small>/天</small>}
            </strong>
          </span>
        </span>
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
