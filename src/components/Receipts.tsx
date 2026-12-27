import { useEffect, useRef, useState } from "react";
import { animate, motion, useMotionValue } from "motion/react";
import { Check, X } from "lucide-react";
import { toastSpring, useQuiet, fade } from "../theme/motion";
import { pulse } from "../services/haptics";
import { Money } from "./Parts";
import type { ItemRecord } from "../domain/model";
import type { CashFlowRecord } from "../domain/cashflow";
export type Receipt = {
  key: number;
  message: string;
  draftKey?: string;
  flow?: CashFlowRecord;
  removed?: ItemRecord;
  change?: { after: ItemRecord; before?: ItemRecord };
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
export function Receipts({
  queue,
  paused,
  remove,
  view,
  undo,
  undoFlow,
}: Props) {
  const r = queue[0],
    quiet = useQuiet(),
    x = useMotionValue(0);
  const swiped = useRef(false);
  const reversible = r.removed ?? r.change?.after ?? r.flow;
  const [collapsed, hide] = useState(false),
    [focus, hold] = useState(false),
    [drag, touch] = useState(false),
    [failed, fail] = useState(false);
  const [active, setActive] = useState(!document.hidden);
  const receipt = useRef<HTMLElement>(null);
  const [visible, see] = useState(!reversible);
  useEffect(() => {
    if (!reversible || !receipt.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => see(entry.intersectionRatio >= 0.99),
      { threshold: [0, 0.99] },
    );
    observer.observe(receipt.current);
    return () => observer.disconnect();
  }, [r]);
  const [seconds, tick] = useState(9);
  const time = useRef(reversible ? 8500 : 2400);
  useEffect(() => {
    function check() {
      setActive(!document.hidden && document.hasFocus());
    }
    window.addEventListener("focus", check);
    window.addEventListener("blur", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.removeEventListener("focus", check);
      window.removeEventListener("blur", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
  useEffect(() => {
    if (paused || !visible || !active || focus || drag || failed) return;
    const start = performance.now(),
      timer = setTimeout(() => remove(r), time.current);
    const clock = reversible
      ? setInterval(
          () =>
            tick(
              Math.max(
                0,
                Math.ceil((time.current - performance.now() + start) / 1000),
              ),
            ),
          250,
        )
      : undefined;
    return () => {
      clearInterval(clock);
      clearTimeout(timer);
      time.current -= performance.now() - start;
    };
  }, [paused, visible, active, focus, drag, failed, r, remove]);
  function inspect() {
    if (!r.view || paused) return;
    // The flow sheet pauses this receipt's remaining undo time.
    if (!r.flow) remove(r);
    view(r.view);
  }
  function dismiss() {
    pulse();
    if (reversible && !failed) {
      hide(true);
      hold(false);
      touch(false);
      x.jump(0);
    } else remove(r);
  }
  async function restore() {
    if (!reversible || paused) return;
    if (
      await ("direction" in reversible
        ? undoFlow(reversible)
        : undo(reversible, r.change))
    )
      remove(r);
    else fail(true);
  }
  return (
    <aside
      ref={receipt}
      className="receipts"
      hidden={paused}
      onFocus={() => hold(true)}
      onBlur={() => hold(false)}
      onPointerDown={() => touch(true)}
      onPointerUp={() => touch(false)}
      onPointerCancel={() => touch(false)}
    >
      {collapsed ? (
        <button className="paper" onClick={restore}>
          {failed
            ? "恢复失败，重试"
            : r.change || r.flow
              ? "撤销操作"
              : "撤销删除"}
        </button>
      ) : (
        <>
          {!quiet &&
            queue
              .slice(1, 3)
              .reverse()
              .map((t) => (
                <div
                  className="behind"
                  key={t.key}
                  style={{
                    transform:
                      "translateY(-" +
                      queue.indexOf(t) * 8 +
                      "px) scale(" +
                      (1 - queue.indexOf(t) * 0.05) +
                      ")",
                  }}
                />
              ))}
          <motion.div
            role="status"
            className={
              r.flow || r.change || r.message.startsWith("已保存")
                ? "toast celebrate"
                : "toast"
            }
            style={{ x }}
            initial={quiet ? false : { y: 16, opacity: 0 }}
            animate={{ opacity: 1, y: 0 }}
            transition={quiet ? fade : toastSpring}
          >
            {reversible && !quiet && (
              <i
                className="countdown"
                style={{
                  animation: "countdown 8.5s linear both",
                  animationPlayState:
                    paused || !visible || !active || focus || drag || failed
                      ? "paused"
                      : "running",
                }}
              />
            )}
            {(r.flow || r.change || r.message.startsWith("已保存")) &&
              !quiet && <Burst />}
            <motion.span
              className="grow"
              onPointerDown={() => {
                swiped.current = false;
              }}
              onClick={() => {
                if (!swiped.current) inspect();
              }}
              onPanStart={() => {
                swiped.current = true;
                touch(true);
              }}
              onPan={(_, info) => {
                if (!quiet) x.set(info.offset.x);
              }}
              onPanEnd={(e, { offset, velocity }) => {
                touch(false);
                const width =
                  (e.target as Element)?.closest?.(".toast")?.clientWidth ??
                  innerWidth - 32;
                if (
                  Math.abs(offset.x) >= width * 0.35 ||
                  (Math.abs(offset.x) >= 24 &&
                    Math.sign(offset.x) * velocity.x >= 650)
                )
                  dismiss();
                else animate(x, 0, toastSpring);
              }}
            >
              <Check size={16} />
              {failed ? (
                "操作失败，请核对后重试"
              ) : (
                <>
                  {r.message}
                  {r.flow && (
                    <>
                      {" "}
                      <Money
                        currency={r.flow.currency}
                        value={r.flow.amountCents}
                        sign={r.flow.direction === "income" ? "+" : "−"}
                      />
                    </>
                  )}
                </>
              )}
              {queue.length > 1 && <small> · 另 {queue.length - 1} 条</small>}
            </motion.span>
            {reversible && <small aria-hidden>{seconds} 秒</small>}
            {reversible && <button onClick={restore}>撤销</button>}
            {r.view && <button onClick={inspect}>查看</button>}
            <button aria-label="收起提示" onClick={dismiss}>
              <X size={18} />
            </button>
          </motion.div>
        </>
      )}
    </aside>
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
