import { onBackground } from "./onBackground";
import { useWorkspacePaused } from "./PrivateSurface";
import { useDetailFlight } from "./detailFlight";
import {
  useLayoutEffect,
  useRef,
  type PointerEvent,
  type ReactNode,
} from "react";
import { animate, motion, useIsPresent, useMotionValue } from "motion/react";
import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { sheetSpring, fade, useQuiet } from "../theme/motion";
import { pulse } from "../services/haptics";

// Keep nested registrations in their original order across suspension.
const stack = new Set<{ current: (() => void) | null }>();
export function installBack() {
  const back = () => {
    const close = [...stack].reverse().find((entry) => entry.current)?.current;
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
  const paused = useWorkspacePaused();
  const action = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    action.current = paused ? null : close;
  });
  useLayoutEffect(() => {
    if (!active) return;
    stack.add(action);
    return () => {
      stack.delete(action);
    };
  }, [active]);
}
export function Layer({
  children,
  close,
  detail = false,
  slide = false,
  restoreFocus = true,
  itemId,
  source,
  onEntered,
  label,
  blocked = false,
}: {
  children: ReactNode;
  close: () => void;
  detail?: boolean;
  slide?: boolean;
  restoreFocus?: boolean | (() => HTMLElement | null);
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
  const offset = quiet ? 0 : 16;
  const ease = [0.32, 0.72, 0, 1] as const;
  useDetailFlight(panel, detail && !slide, quiet, y, onEntered);
  const paused = useWorkspacePaused();
  useBack(close, present);
  useLayoutEffect(() => {
    function cancelDrag() {
      if (!pointer.current) return;
      pointer.current = null;
      y.jump(0);
    }
    if (paused) cancelDrag();
    else return onBackground(cancelDrag);
  }, [paused, y]);
  useLayoutEffect(() => {
    if (!present || paused) return;
    const target = document.activeElement as HTMLElement | null;
    panel.current?.focus({ preventScroll: true });
    if (restoreFocus)
      return () =>
        requestAnimationFrameFocus(
          typeof restoreFocus === "function" ? restoreFocus() : target,
        );
  }, [present, restoreFocus]);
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
      if (!quiet) {
        if (sheet) animate(y, 0, sheetSpring);
        else
          requestAnimationFrame(() => {
            // Back can dismiss a nested action or be vetoed during a write.
            if (panel.current && !panel.current.closest("[inert]"))
              animate(y, 0, sheetSpring);
          });
      }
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
      initial={sheet ? { opacity: 0 } : false}
      animate={sheet ? { opacity: 1 } : undefined}
      exit={sheet ? { opacity: 0 } : undefined}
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
        style={{ y, borderRadius: sheet ? "24px 24px 0 0" : 0 }}
        initial={
          slide ? { x: offset, opacity: 0 } : sheet && !quiet && { y: "100%" }
        }
        animate={slide ? { x: 0, opacity: 1 } : sheet ? { y: 0 } : undefined}
        exit={
          slide
            ? {
                x: offset,
                opacity: 0,
                transition: { duration: quiet ? 0.08 : 0.21, ease },
              }
            : sheet && !quiet
              ? { y: "100%", transition: { duration: 0.2 } }
              : undefined
        }
        transition={
          quiet ? fade : slide ? { duration: 0.28, ease } : sheetSpring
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
              "button:not(:disabled),a,input,textarea,select,[tabindex='0']:not(:disabled)",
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
    const current =
      target?.isConnected && target.getClientRects().length
        ? target
        : document.querySelector<HTMLElement>("h1");
    current?.focus({ preventScroll: true });
  });
}
