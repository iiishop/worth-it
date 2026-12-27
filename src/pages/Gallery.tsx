import { useContext, useLayoutEffect, useRef, useState } from "react";
import { motion, useInView } from "motion/react";
import { Actions } from "../components/Actions";
import { Cover, Display, Original } from "../components/Parts";
import { cost, formatMoney } from "../domain/cost";
import type { ItemRecord } from "../domain/model";
import { pulse } from "../services/haptics";
import { controlSpring, useQuiet } from "../theme/motion";
import { statuses } from "./workflow";

type Props = {
  items: ItemRecord[];
  today: string;
  open: (id: string) => void;
  source: string;
};
export function Gallery({ items, today, open, source }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const previousTop = useRef<number>(undefined);
  // Measure intrinsic text, independent of the current column count or fit.
  useLayoutEffect(() => {
    const grid = host.current!;
    const values = Array.from(
      grid.querySelectorAll<HTMLElement>(".cardMetric"),
    );
    function measure() {
      const width = grid.clientWidth;
      if (!width) return;
      const column = (width - 12) / 2;
      const widths = values.map((v) => v.offsetWidth);
      const rem = parseFloat(getComputedStyle(grid).fontSize);
      const single =
        rem >= 24 ||
        widths.some((w) => w > column - 24) ||
        Math.min((column - 16) * 0.6, 99) + 4.125 * rem + 20 > 190;
      // ResizeObserver runs after the header has reflowed. Reconstruct the
      // pre-resize viewport before selecting a card in the old column layout.
      const top = grid.getBoundingClientRect().top + window.scrollY;
      const shift = top - (previousTop.current ?? top);
      previousTop.current = top;
      if (grid.hasAttribute("data-single") !== single) {
        const anchor = window.scrollY
          ? values
              .find(
                (v) =>
                  v.closest("button")!.getBoundingClientRect().bottom > shift,
              )
              ?.closest("button")
          : null;
        const offset = anchor ? anchor.getBoundingClientRect().top - shift : 0;
        grid.toggleAttribute("data-single", single);
        if (anchor && offset < innerHeight)
          window.scrollBy(0, anchor.getBoundingClientRect().top - offset);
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
    measure();
    return () => observer.disconnect();
  });
  return (
    <div ref={host} className="gridlist" data-source={source}>
      {items.map((item, index) => (
        <Card key={item.id} {...{ item, index, open, today }} />
      ))}
    </div>
  );
}
function Card({
  item,
  index,
  open,
  today,
}: {
  item: ItemRecord;
  index: number;
  open: Props["open"];
  today: string;
}) {
  const { owners, currencySymbol } = useContext(Display);
  const owner = owners.find((o) => o.id === item.ownerId);
  const [actions, showActions] = useState(false);
  const held = useRef(false);
  const ref = useRef<HTMLButtonElement>(null);
  const quiet = useQuiet(),
    visible = useInView(ref);
  const { days, net, daily } = cost(item, today);
  const gift = item.isReceivedGift;
  const badge =
    item.status === "sold"
      ? "已出"
      : item.status === "retired"
        ? "退役"
        : gift
          ? "受赠"
          : item.ownerId === "self"
            ? ""
            : owner?.name;
  const price =
    item.status === "sold"
      ? item.resalePrice
      : item.status === "active"
        ? item.currentPrice
        : undefined;
  const duration = days
    ? (item.status === "active" ? "陪伴 " : "共用 ") + days + " 天"
    : "待生效";
  const sub =
    price === undefined
      ? duration
      : (item.status === "sold" ? "回血 " : "现价 ") +
        currencySymbol +
        formatMoney(price)
          .replace(/\.00$/, "")
          .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const metric = !days
    ? "待生效"
    : net > 0 && net < days
      ? "< " + currencySymbol + "0.01"
      : (daily < 0 ? "−" : "") + currencySymbol + formatMoney(Math.abs(daily));
  return (
    <motion.div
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
        className="card"
        data-item-id={item.id}
        aria-label={[
          item.name,
          statuses[item.status],
          gift ? "受赠" : "",
          owner?.name,
          sub,
          metric + (days ? "/天" : ""),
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
          <span className="title" data-anchor="title">
            {item.name}
          </span>
          <small className="cardSub">
            <span>{sub}</span>
            {sub !== duration && <span>{duration}</span>}
          </small>
          <span className="metricLine">
            <strong
              className="cardMetric"
              data-anchor={days ? "metric" : undefined}
            >
              {metric}
              {!!days && <small>/天</small>}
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
