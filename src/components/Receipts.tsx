import { useEffect, useRef, useState } from "react";
import { animate, motion, useMotionValue } from "motion/react";
import { Check, X } from "lucide-react";
import { toastSpring, useQuiet, fade } from "../theme/motion";
import { pulse } from "../services/haptics";
import type { ItemRecord } from "../domain/model";
export type Receipt = {
  key: number;
  message: string;
  removed?: ItemRecord;
  view?: string;
};
type Props = {
  queue: Receipt[];
  paused: boolean;
  remove: (r: Receipt) => void;
  view: (id: string) => void;
  undo: (item: ItemRecord) => Promise<boolean>;
};
export function Receipts({ queue, paused, remove, view, undo }: Props) {
  const r = queue[0],
    quiet = useQuiet(),
    x = useMotionValue(0);
  const [collapsed, hide] = useState(false),
    [focus, hold] = useState(false),
    [drag, touch] = useState(false),
    [failed, fail] = useState(false);
  const [active, setActive] = useState(!document.hidden);
  const time = useRef(r.removed ? 8500 : 2400);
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
    if (paused || !active || focus || drag || failed) return;
    const start = performance.now(),
      timer = setTimeout(() => remove(r), time.current);
    return () => {
      clearTimeout(timer);
      time.current -= performance.now() - start;
    };
  }, [paused, active, focus, drag, failed, r, remove]);
  function dismiss() {
    pulse();
    if (r.removed) {
      hide(true);
      hold(false);
      touch(false);
      x.jump(0);
    } else remove(r);
  }
  async function restore() {
    if (!r.removed || paused) return;
    if (await undo(r.removed)) remove(r);
    else fail(true);
  }
  return (
    <aside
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
          {failed ? "恢复失败，重试" : "撤销删除"}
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
              r.message.startsWith("已保存") ? "toast celebrate" : "toast"
            }
            style={{ x }}
            initial={quiet ? false : { y: 16, opacity: 0 }}
            animate={{ opacity: 1, y: 0 }}
            transition={quiet ? fade : toastSpring}
          >
            {r.removed && (
              <i
                className="countdown"
                style={{
                  animation: "countdown 8.5s linear both",
                  animationPlayState:
                    paused || !active || focus || drag || failed
                      ? "paused"
                      : "running",
                }}
              />
            )}
            <motion.span
              className="grow"
              onPanStart={() => touch(true)}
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
              {failed ? "恢复失败，请重试" : r.message}
            </motion.span>
            {r.removed && <button onClick={restore}>撤销</button>}
            {r.view && (
              <button
                onClick={() => {
                  remove(r);
                  view(r.view!);
                }}
              >
                查看
              </button>
            )}
            <button aria-label="收起提示" onClick={dismiss}>
              <X size={18} />
            </button>
          </motion.div>
        </>
      )}
    </aside>
  );
}
