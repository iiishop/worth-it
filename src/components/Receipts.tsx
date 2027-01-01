import "./receipts.css";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { animate, motion, useMotionValue } from "motion/react";
import {
  Check,
  X,
  Trash2,
  Undo2,
  CircleAlert,
  ChevronDown,
} from "lucide-react";
import { toastSpring, useQuiet, fade } from "../theme/motion";
import { pulse } from "../services/haptics";
import { Money } from "./Parts";
import type { ItemRecord } from "../domain/model";
import type { CashFlowRecord } from "../domain/cashflow";
export type Receipt = {
  key: number;
  message: string;
  investment?: boolean;
  charge?: { key: string; restore: () => Promise<void>; skip?: boolean };
  draftKey?: string;
  flow?: CashFlowRecord;
  removed?: ItemRecord;
  change?: { after: ItemRecord; before?: ItemRecord; usage?: boolean };
  view?: string;
};
type Props = {
  queue: Receipt[];
  paused: boolean;
  remove: (r: Receipt) => void;
  view: (id: string) => void;
  undoFlow: (row: CashFlowRecord) => Promise<boolean>;
  undo: (item: ItemRecord, change?: Receipt["change"]) => Promise<boolean>;
};

// Home keys the entire stack by its head, but retains each surviving object.
// Keep clocks scoped to those objects, including during pagination and remounts.
type Clock = {
  left: number;
  compact: boolean;
  failed: boolean;
  pending: boolean;
  seen?: boolean;
};
const undoDuration = 8500;
const clocks = new WeakMap<Receipt, Clock>();
function clockFor(r: Receipt) {
  let clock = clocks.get(r);
  if (!clock) {
    clock = {
      left: r.removed || r.change || r.flow || r.charge ? undoDuration : 2400,
      compact: false,
      failed: false,
      pending: false,
    };
    clocks.set(r, clock);
  }
  return clock;
}

// Animate only presentation offsets. Neither scrolling nor the animation
// itself should change the measured space available to the stack.
type Placement = { top: number; height: number; animation?: Animation };
function moveTo(
  el: HTMLElement,
  top: number,
  previous: Placement | undefined,
  quiet: boolean,
): Placement {
  const height = el.offsetHeight;
  if (previous?.top === top && !quiet) return { ...previous, height };
  const shift = previous?.animation
    ? parseFloat(getComputedStyle(el).translate.split(" ")[1]) || 0
    : 0;
  previous?.animation?.cancel();
  if (!previous || quiet || !el.animate) return { top, height };
  const delta = previous.top + shift - top;
  if (Math.abs(delta) < 1) return { top, height };
  const reveal = Math.max(0, height - previous.height);
  return {
    top,
    height,
    animation: el.animate(
      [
        {
          translate: "0 " + delta + "px",
          clipPath: "inset(0 0 " + reveal + "px)",
        },
        { translate: "0 0", clipPath: "inset(0)" },
      ],
      {
        duration: 380,
        fill: "backwards",
        easing: "cubic-bezier(.32,.1,.22,1)",
      },
    ),
  };
}

export function Receipts(props: Props) {
  const { queue, paused } = props;
  const [page, setPage] = useState<number | null>(null);
  const expanded = page !== null && queue.length > 1;
  const pages = Math.ceil(queue.length / 3);
  const current = expanded ? Math.min(page, pages - 1) : 0;
  const stack = useRef<HTMLElement>(null);
  const [held, setHeld] = useState(false);
  const position = useRef<Placement | undefined>(undefined);
  const wasExpanded = useRef(false);
  const rows = useRef(new WeakMap<HTMLElement, Placement>());
  const quiet = useQuiet();
  // A local undo pauses Home while the transaction settles. Keep the
  // remaining cards painted but inert, so the entire stack doesn't blink.
  const hidden = paused && !queue.some((r) => clocks.get(r)?.pending);
  // The top bar contains navigation and filters. Dock above the measured
  // bottom bar, lifting only as far as needed to clear the quick action.
  useLayoutEffect(() => {
    const el = stack.current!;
    const main = el.closest("main");
    const quick = main?.querySelector(".quickLink");
    const dock = main?.querySelector(".dock");
    if (hidden) position.current = undefined;
    if (held && !hidden) {
      const moving = [
        position.current,
        ...Array.from(el.querySelectorAll<HTMLElement>(".islandSlot"), (slot) =>
          rows.current.get(slot),
        ),
      ].flatMap((entry) =>
        entry?.animation?.playState === "running" ? [entry.animation] : [],
      );
      moving.forEach((animation) => animation.pause());
      return () => moving.forEach((animation) => animation.play());
    }
    if (!main || !dock || hidden) return;
    // When the quick button follows a short ledger, moving just above it
    // would cover the entries. Prefer the summary between the two toolbars.
    const summary = main.querySelector(".flowSummary");
    const list = el.querySelector<HTMLElement>(".islandList")!;
    const place = () => {
      // scrollHeight includes animated transforms. Feeding it back into
      // docking can move the button between pointerdown and pointerup.
      const height = list.offsetTop + list.offsetHeight;
      const box = quick?.getBoundingClientRect();
      const bottom = dock.getBoundingClientRect().top;
      const axis = main.querySelector("section:not([hidden]) .textAxis");
      const top = Math.max(0, axis?.getBoundingClientRect().bottom ?? 0);
      const between =
        box && box.height && box.top < bottom - 4 && box.bottom > top;
      const above =
        between &&
        box.top - top > bottom - box.bottom &&
        (expanded || box.bottom > bottom - height);
      let edge = above ? box.top : bottom;
      const start = between && !above ? box.bottom : top;
      const summaryBox = summary?.getBoundingClientRect();
      if (
        !expanded &&
        above &&
        summaryBox &&
        summaryBox.top >= top &&
        summaryBox.bottom < edge &&
        summaryBox.height >= height + 36
      )
        edge = summaryBox.bottom;
      el.style.setProperty("--quick-inset", Math.ceil(bottom - edge) + "px");
      el.style.setProperty(
        "--quick-space",
        Math.floor(edge - start - 4) + "px",
      );
      el.style.setProperty("--tools-height", list.offsetTop + "px");

      const last = position.current;
      position.current = moveTo(
        el,
        el.offsetTop,
        last,
        quiet ||
          (!expanded && !wasExpanded.current && last?.top !== el.offsetTop),
      );
      wasExpanded.current = expanded;
      for (const slot of list.querySelectorAll<HTMLElement>(".islandSlot")) {
        const before = rows.current.get(slot);
        rows.current.set(slot, moveTo(slot, slot.offsetTop, before, quiet));
      }
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(list);
    observer.observe(el);
    observer.observe(dock);
    if (quick) observer.observe(quick);
    observer.observe(main);
    window.addEventListener("scroll", place, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", place);
    };
  });
  const [active, setActive] = useState(!document.hidden);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  useLayoutEffect(() => {
    if (focus && !stack.current?.contains(document.activeElement))
      setFocus(false);
  });
  useEffect(() => {
    const release = () => setHeld(false);
    window.addEventListener("pointerup", release);
    function check() {
      setActive(!document.hidden && document.hasFocus());
      setHeld(false);
      setHover(false);
    }
    window.addEventListener("focus", check);
    window.addEventListener("blur", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("focus", check);
      window.removeEventListener("blur", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
  useEffect(() => {
    if (paused) {
      setHover(false);
      setHeld(false);
      setFocus(false);
    }
  }, [paused]);
  function navigate(next: number | null) {
    pulse();
    setPage(next);
  }
  return (
    <aside
      ref={stack}
      className="receipts islands"
      data-expanded={expanded}
      aria-label="操作通知"
      hidden={hidden}
      inert={paused}
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") setHover(true);
      }}
      onPointerLeave={() => setHover(false)}
      onPointerDown={() => setHeld(true)}
      onPointerUp={() => setHeld(false)}
      onLostPointerCapture={() => setHeld(false)}
      onPointerCancel={() => setHeld(false)}
      onFocus={(e) => setFocus(e.target.matches(":focus-visible"))}
      onBlur={() => setFocus(false)}
    >
      {queue.length > 1 && (
        <div className="stackTools">
          <button
            aria-label={expanded ? "收起通知" : "展开通知"}
            aria-expanded={expanded}
            onClick={() => navigate(expanded ? null : 0)}
          >
            {expanded ? "收起" : "另 " + (queue.length - 1) + " 条"}
            <ChevronDown
              size={16}
              style={{ rotate: expanded ? "180deg" : "0deg" }}
            />
          </button>
          {expanded && pages > 1 && (
            <button
              aria-label="下一组"
              onClick={() => navigate((current + 1) % pages)}
            >
              下一组 {current + 1}/{pages}
            </button>
          )}
        </div>
      )}
      <div className="islandList" key={current}>
        {!expanded &&
          queue
            .slice(1, 3)
            .reverse()
            .map((t) => (
              <motion.div
                key={"back" + t.key}
                aria-hidden
                className="islandBack"
                initial={{ opacity: 0 }}
                animate={{
                  opacity: queue.indexOf(t) === 1 ? 0.9 : 0.6,
                  scale: 1 - queue.indexOf(t) * 0.06,
                  y: queue.indexOf(t) * 8,
                }}
                transition={quiet ? fade : toastSpring}
              />
            ))}
        {queue
          .slice(current * 3, current * 3 + (expanded ? 3 : 1))
          .map((r, index) => (
            <Notice
              key={r.key}
              {...props}
              r={r}
              expanded={expanded}
              index={index}
              running={!paused && active && !held && !hover && !focus}
            />
          ))}
      </div>
    </aside>
  );
}

function Notice({
  r,
  queue,
  paused,
  view,
  remove,
  undoFlow,
  undo,
  expanded,
  index,
  running,
}: Props & { r: Receipt; expanded: boolean; index: number; running: boolean }) {
  const reversible = r.removed ?? r.change?.after ?? r.flow ?? r.charge;
  const isFlow = (t: Receipt) => !!t.flow || !!t.charge;
  const canView = r.view && isFlow(queue[0]) === isFlow(r);
  const clock = clockFor(r);
  const quiet = useQuiet();
  const [compact, collapse] = useState(clock.compact && !expanded);
  useLayoutEffect(() => {
    if (expanded) clock.compact = false;
    collapse(clock.compact);
  }, [clock, expanded]);
  const [failed, fail] = useState(clock.failed);
  const [left, tick] = useState(clock.left);
  const [visible, see] = useState(false);
  const receipt = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const [scrollable, setScrollable] = useState(false);
  useLayoutEffect(() => {
    const body = text.current;
    if (!body || typeof ResizeObserver === "undefined") return;
    const measure = () =>
      setScrollable(body.scrollHeight > body.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    return () => observer.disconnect();
  }, [compact, failed]);
  const panY = expanded || scrollable;
  const x = useMotionValue(0),
    y = useMotionValue(0),
    opacity = useMotionValue(1);
  const closing = useRef(false);
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    time: number;
    axis?: "x" | "y";
  } | null>(null);
  const swiped = useRef(false);
  useLayoutEffect(() => {
    if (paused && drag.current) {
      drag.current = null;
      swiped.current = true;
      x.jump(0);
      y.jump(0);
    }
  }, [paused, x, y]);
  useLayoutEffect(() => {
    clock.seen = true;
    const observer = new IntersectionObserver(
      ([entry]) => see(entry.intersectionRatio >= 0.99),
      { threshold: [0, 0.99] },
    );
    observer.observe(receipt.current!);
    return () => observer.disconnect();
  }, [clock]);
  useLayoutEffect(() => {
    if (!running || !visible || failed || clock.pending || closing.current)
      return;
    const deadline = performance.now() + clock.left;
    const remaining = () => Math.max(0, deadline - performance.now());
    let timer: ReturnType<typeof setTimeout>;
    function update(ms: number) {
      if (reversible) tick(ms);
      if (ms > 0) {
        // Wake only when the displayed second changes. Recompute from the
        // deadline so a delayed callback skips missed ticks without drifting.
        const delay = reversible ? ms % 1000 || 1000 : ms;
        timer = setTimeout(() => update(remaining()), Math.ceil(delay));
        return;
      }
      closing.current = true;
      void animate(opacity, 0, { duration: quiet ? 0.08 : 0.15 }).then(() =>
        remove(r),
      );
    }
    update(clock.left);
    return () => {
      clearTimeout(timer);
      clock.left = remaining();
    };
  }, [
    running,
    compact,
    visible,
    failed,
    clock,
    reversible,
    quiet,
    opacity,
    remove,
    r,
  ]);

  function inspect() {
    if (!r.view || !canView || paused || closing.current || clock.pending)
      return;
    if (!r.flow) remove(r);
    view(r.view);
  }
  async function restore() {
    const item = r.removed ?? r.change?.after;
    if (
      paused ||
      clock.pending ||
      closing.current ||
      (!r.flow && !item && !r.charge)
    )
      return;
    clock.pending = true;
    animate(opacity, 0.55, fade);
    try {
      if (r.charge) {
        await r.charge.restore();
        pulse();
        remove(r);
        return;
      }
      if (await (item ? undo(item, r.change) : undoFlow(r.flow!))) {
        remove(r);
        return;
      }
    } catch {
      // Retain the same retry target if the transaction rejects.
    }
    animate(opacity, 1, fade);
    clock.pending = false;
    clock.failed = true;
    fail(true);
  }
  function dismiss(dx = 0, dy = 0) {
    if (closing.current || clock.pending || paused) return;
    closing.current = true;
    pulse();
    if (!quiet) {
      if (dx)
        animate(x, Math.sign(dx) * innerWidth, {
          duration: 0.2,
          ease: "easeOut",
        });
      else
        animate(y, dy ? -innerHeight : -12, { duration: 0.2, ease: "easeOut" });
    }
    void animate(opacity, 0, { duration: quiet ? 0.08 : 0.2 }).then(() => {
      if (!reversible || compact || failed) return remove(r);
      clock.compact = true;
      closing.current = false;
      x.jump(0);
      y.jump(0);
      collapse(true);
      animate(opacity, 1, fade);
    });
  }
  function reset() {
    drag.current = null;
    animate(x, 0, toastSpring);
    animate(y, 0, toastSpring);
  }
  return (
    <motion.div
      className="islandSlot"
      initial={
        !clock.seen || expanded
          ? {
              opacity: 0,
              y: quiet ? 0 : index ? -24 * index : -18,
              scale: quiet ? 1 : 0.96,
            }
          : false
      }
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={quiet ? fade : { ...toastSpring, delay: index * 0.035 }}
    >
      <motion.div
        className="toast island"
        ref={receipt}
        role="status"
        style={{ x, y, opacity }}
      >
        {reversible && !quiet && (
          <i aria-hidden className="islandTrack">
            <i style={{ transform: "scaleX(" + left / undoDuration + ")" }} />
          </i>
        )}
        {!compact && (
          <span
            className="grow"
            style={{ touchAction: panY ? "pan-y" : "none" }}
            onPointerDown={(e) => {
              if (!e.isPrimary || e.button !== 0 || closing.current) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              swiped.current = false;
              x.stop();
              y.stop();
              drag.current = {
                id: e.pointerId,
                x: e.clientX - x.get(),
                y: e.clientY - y.get(),
                time: e.timeStamp,
              };
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (!d || d.id !== e.pointerId) return;
              const dx = e.clientX - d.x,
                dy = e.clientY - d.y;
              if (!d.axis && Math.max(Math.abs(dx), Math.abs(dy)) > 6) {
                swiped.current = true;
                d.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
              }
              if (quiet) return;
              if (d.axis === "x") x.set(dx);
              if (d.axis === "y" && !panY) y.set(Math.min(0, dy));
            }}
            onLostPointerCapture={() => {
              if (drag.current) reset();
            }}
            onPointerCancel={reset}
            onPointerUp={(e) => {
              const d = drag.current;
              if (!d || d.id !== e.pointerId) return;
              drag.current = null;
              const horizontal = d.axis === "x";
              const distance = horizontal
                ? e.clientX - d.x
                : panY
                  ? 0
                  : Math.min(0, e.clientY - d.y);
              const size = horizontal
                ? receipt.current!.clientWidth
                : Math.max(120, receipt.current!.clientHeight);
              if (
                d.axis &&
                (Math.abs(distance) >= size * 0.35 ||
                  (Math.abs(distance) >= 24 &&
                    (Math.abs(distance) * 1000) / (e.timeStamp - d.time) >=
                      650))
              )
                dismiss(horizontal ? distance : 0, horizontal ? 0 : distance);
              else reset();
            }}
            onClick={() => {
              if (!swiped.current) inspect();
            }}
          >
            <Mark r={r} failed={failed} />
            <span
              ref={text}
              tabIndex={scrollable ? 0 : undefined}
              className="noticeText"
            >
              {failed ? "操作失败，请核对后重试" : r.message}
              {!failed && r.flow && (
                <>
                  {" "}
                  <Money
                    currency={r.flow.currency}
                    value={r.flow.amountCents}
                    sign={r.flow.direction === "income" ? "+" : "−"}
                  />
                </>
              )}
            </span>
          </span>
        )}
        {compact && expanded && (
          <span className="noticeText grow">{r.message}</span>
        )}
        {reversible && !failed && (
          <small aria-hidden>{Math.ceil(left / 1000)} 秒</small>
        )}
        {reversible && (
          <button
            className="reverse"
            onClick={restore}
            aria-label={
              expanded
                ? (failed ? "重试" : "撤销") +
                  " · " +
                  (r.removed?.name ?? r.change?.after.name ?? r.message)
                : undefined
            }
          >
            {failed
              ? "重试"
              : compact
                ? r.removed
                  ? "撤销删除"
                  : "撤销操作"
                : "撤销"}
          </button>
        )}
        {!compact && canView && <button onClick={inspect}>查看</button>}
        <button
          className="closeIsland"
          aria-label={compact ? "关闭提示" : "收起提示"}
          onClick={() => dismiss()}
        >
          <X size={17} />
        </button>
      </motion.div>
    </motion.div>
  );
}

function Mark({ r, failed }: { r: Receipt; failed: boolean }) {
  const quiet = useQuiet();
  const warning = failed || r.draftKey !== undefined;
  const Icon = warning
    ? CircleAlert
    : r.removed
      ? Trash2
      : r.message.includes("恢复") || r.message === "已撤销"
        ? Undo2
        : Check;
  return (
    <motion.i
      className="noticeMark"
      data-kind={
        warning || r.removed ? "danger" : Icon === Check ? "success" : "info"
      }
      initial={quiet ? false : { scale: 0.9, rotate: Icon === Undo2 ? -45 : 0 }}
      animate={{ scale: 1, rotate: 0 }}
      transition={toastSpring}
    >
      {Icon === Check && !quiet ? (
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden>
          <motion.path
            d="M4 12l5 5L20 6"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            initial={{ pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 0.26 }}
          />
        </svg>
      ) : (
        <Icon size={17} />
      )}
    </motion.i>
  );
}
function Burst() {
  return (
    <span className="burst" aria-hidden>
      {Array.from({ length: 12 }, (_, i) => (
        <i
          key={i}
          style={{
            rotate: i * 30 + "deg",
            background: "var(--plot-" + ((i % 7) + 1) + ")",
          }}
        />
      ))}
    </span>
  );
}

export function GainReceipt() {
  const quiet = useQuiet();
  const [visible, show] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => show(false), 1800);
    return () => clearTimeout(timer);
  }, []);
  if (!visible) return null;
  return (
    <div className="gainNotice toast celebrate" role="status">
      {!quiet && <Burst />}
      <Check size={16} />
      买值了 · 现价已更新
    </div>
  );
}
