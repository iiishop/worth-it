import {
  useLayoutEffect,
  useRef,
  type PointerEvent,
  type ReactNode,
} from "react";
import { animate, motion, useIsPresent, useMotionValue } from "motion/react";
import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { cardExpandSpring, sheetSpring, fade, useQuiet } from "../theme/motion";
import { pulse } from "../services/haptics";

const stack = new Set<() => void>();
export function installBack() {
  const back = () => {
    const close = [...stack].at(-1);
    if (close) close();
    else if (Capacitor.getPlatform() === "android") void App.minimizeApp();
  };
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !e.isComposing && !e.repeat) back();
  });
  if (Capacitor.getPlatform() === "android")
    void App.addListener("backButton", back);
}
export function useBack(close: () => void, active = true) {
  const action = useRef(close);
  useLayoutEffect(() => {
    action.current = close;
  });
  useLayoutEffect(() => {
    if (!active) return;
    const run = () => action.current();
    stack.add(run);
    return () => {
      stack.delete(run);
    };
  }, [active]);
}
export function Layer({
  children,
  close,
  detail = false,
  itemId,
  source,
  onEntered,
  label,
  blocked = false,
}: {
  children: ReactNode;
  close: () => void;
  detail?: boolean;
  itemId?: string;
  source?: string;
  onEntered?: () => void;
  label: string;
  blocked?: boolean;
}) {
  const quiet = useQuiet(),
    present = useIsPresent(),
    panel = useRef<HTMLDivElement>(null);
  const y = useMotionValue(0);
  const pointer = useRef<{
    id: number;
    x: number;
    y: number;
    last: number;
    time: number;
    speed: number;
    active: boolean;
  } | null>(null);
  const sheet = !detail;
  useBack(close, present);
  useLayoutEffect(() => {
    if (!present) return;
    const target = document.activeElement as HTMLElement | null;
    panel.current?.focus({ preventScroll: true });
    return () => requestAnimationFrameFocus(target);
  }, [present]);
  useLayoutEffect(() => {
    if (quiet) y.jump(0);
  }, [quiet, y]);
  function start(e: PointerEvent<HTMLDivElement>) {
    if (
      !e.isPrimary ||
      e.button !== 0 ||
      e.clientX < 20 ||
      innerWidth - e.clientX < 20 ||
      blocked
    )
      return;
    const handle = (e.target as Element).closest(
      sheet ? ".handle" : ".cover,.handle,h1",
    );
    if (!handle || (!sheet && panel.current?.scrollTop)) return;
    handle.setPointerCapture(e.pointerId);
    pointer.current = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      last: e.clientY,
      time: e.timeStamp,
      speed: 0,
      active: false,
    };
  }
  function move(e: PointerEvent) {
    const p = pointer.current;
    if (!p || p.id !== e.pointerId) return;
    const dy = e.clientY - p.y,
      dx = Math.abs(e.clientX - p.x);
    if (!p.active) {
      if (dy < -8 || (dx > 8 && dy <= dx * 1.5)) {
        pointer.current = null;
        return;
      }
      if (dy <= 8 || dy <= dx * 1.5) return;
      p.active = true;
    }
    p.speed = (e.clientY - p.last) / Math.max(1, e.timeStamp - p.time);
    p.last = e.clientY;
    p.time = e.timeStamp;
    if (!quiet)
      y.set(Math.max(0, Math.min(96, dy) + Math.max(0, dy - 96) * 0.35));
  }
  function finish(e: PointerEvent) {
    const p = pointer.current;
    if (p?.id !== e.pointerId) return;
    pointer.current = null;
    const dy = p.last - p.y;
    if (
      !blocked &&
      p.active &&
      e.type === "pointerup" &&
      p.speed >= 0 &&
      (dy >= Math.min(innerHeight * 0.2, 120) ||
        (dy >= 24 && p.speed >= 0.65 && e.timeStamp - p.time < 100))
    ) {
      close();
      if (!quiet) animate(y, 0, sheetSpring);
      if (!sheet) pulse();
    } else if (!quiet) animate(y, 0, sheetSpring);
  }
  return (
    <motion.div
      className={"layer " + (sheet ? "bottom" : "")}
      aria-hidden={!present || blocked}
      inert={!present || blocked}
      onClick={(e) => {
        if (e.target === e.currentTarget && sheet) close();
      }}
      initial={{ opacity: sheet ? 0 : 1 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: sheet ? 0 : 1 }}
      transition={{ duration: quiet ? 0.08 : 0.16 }}
    >
      <motion.div
        role="dialog"
        data-anchor={itemId ? "surface" : undefined}
        data-detail-id={itemId}
        data-source={source}
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        ref={panel}
        className={sheet ? "sheet" : "detail"}
        onAnimationComplete={() => {
          if (present) onEntered?.();
        }}
        style={{
          y,
          borderRadius: sheet ? "24px 24px 0 0" : 0,
        }}
        initial={
          sheet
            ? !quiet && { y: "100%" }
            : { opacity: 0, y: quiet ? 0 : 20, scale: quiet ? 1 : 0.97 }
        }
        animate={sheet ? { y: 0 } : { opacity: 1, y: 0, scale: 1 }}
        exit={
          sheet
            ? !quiet
              ? { y: "100%", transition: { duration: 0.2 } }
              : undefined
            : {
                opacity: 0,
                scale: quiet ? 1 : 0.98,
                transition: { duration: quiet ? 0.08 : 0.16 },
              }
        }
        transition={
          quiet
            ? fade
            : sheet
              ? sheetSpring
              : {
                  ...cardExpandSpring,
                  restDelta: 0.1,
                  restSpeed: 2,
                  opacity: { duration: 0.18 },
                }
        }
        onScroll={(e) => {
          if (!sheet)
            e.currentTarget.toggleAttribute(
              "data-scrolled",
              e.currentTarget.scrollTop > 0,
            );
        }}
        onKeyDown={(e) => {
          if (e.key !== "Tab") return;
          const nodes = Array.from(
            e.currentTarget.querySelectorAll<HTMLElement>(
              "button:not(:disabled),a,input,textarea,select",
            ),
          ).filter(
            (el) => !el.closest("[inert]") && el.getClientRects().length,
          );
          if (!nodes.length) return;
          if (
            e.shiftKey &&
            (document.activeElement === nodes[0] ||
              document.activeElement === e.currentTarget)
          ) {
            e.preventDefault();
            nodes.at(-1)?.focus();
          } else if (!e.shiftKey && document.activeElement === nodes.at(-1)) {
            e.preventDefault();
            nodes[0].focus();
          }
        }}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={finish}
        onLostPointerCapture={finish}
      >
        {children}
      </motion.div>
    </motion.div>
  );
}
function requestAnimationFrameFocus(target: HTMLElement | null) {
  requestAnimationFrame(() => {
    if (
      document.querySelector(".layer:not([inert]) [role=dialog]") &&
      !target?.closest("[role=dialog]")
    )
      return;
    const fallback = document.querySelector<HTMLElement>("h1");
    (target?.isConnected ? target : fallback)?.focus({ preventScroll: true });
  });
}
