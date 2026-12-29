import { onBackground } from "./onBackground";
import { useCallback, useLayoutEffect, useRef, useState } from "react";

const transitionGuardMs = 520;

// Once the dock opens the menu, its button can be replaced under the
// fingertip by a different action. Ignore only repeats at that spot.
function guardMenuRepeat() {
  let footprint: DOMRect | undefined;
  let timer: number | undefined;
  function stop() {
    window.clearTimeout(timer);
    window.removeEventListener("click", click, true);
  }
  function click(event: MouseEvent) {
    const target = event.target;
    if (!event.detail || !(target instanceof Element)) return stop();
    const { clientX: x, clientY: y } = event;
    if (!footprint) {
      const add = target.closest(".dock .add");
      if (!add) return stop();
      footprint = add.getBoundingClientRect();
      timer = window.setTimeout(stop, transitionGuardMs);
      return;
    }
    if (
      // Before the sheet settles even the backdrop or Cancel can be here.
      !target.closest(".layer")?.querySelector(".createMenu") ||
      x < footprint.left ||
      x > footprint.right ||
      y < footprint.top ||
      y > footprint.bottom
    )
      return stop();
    event.preventDefault();
    event.stopPropagation();
  }
  window.addEventListener("click", click, true);
  return stop;
}

// A successful write can outlive the gesture that submitted it. Invalidate
// only its hit shield, leaving the transaction and receipt intact.
export function useSaveGuard(paused: boolean) {
  const [{ session, rect, released }, set] = useState<{
    session: number;
    rect?: DOMRect;
    released?: boolean;
  }>({ session: 0 });
  useLayoutEffect(() => {
    const invalidate = () =>
      set((current) => ({ session: current.session + 1 }));
    if (paused) invalidate();
    else return onBackground(invalidate);
  }, [paused]);
  useLayoutEffect(() => {
    if (released && !paused) return guardMenuRepeat();
  }, [released, paused, session]);
  function protect(rect: DOMRect) {
    if (!paused)
      set((current) =>
        current.session === session ? { session, rect } : current,
      );
  }
  const clear = useCallback(() => {
    set((current) =>
      current.rect === rect
        ? { session: current.session, released: true }
        : current,
    );
  }, [rect]);
  return { guard: paused ? undefined : rect, protect, clear };
}

// Survives the sheet exit, including the shorter reduced-motion path.
export function SaveGuard({
  rect,
  clear,
}: {
  rect: DOMRect;
  clear: () => void;
}) {
  const node = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const guard = node.current!;
    const held = new Set<number>();
    // Expire once per save. Captured pointers still finish here even when
    // the shield stops participating in hit testing for new gestures.
    let expired = false;
    const deadline = performance.now() + transitionGuardMs;
    let repeated = false;
    let timer = window.setTimeout(expire, transitionGuardMs);
    function expire() {
      expired = true;
      guard.style.pointerEvents = "none";
      if (!held.size) clear();
    }
    function consume(event: Event) {
      event.preventDefault();
      event.stopPropagation();
    }
    function down(event: PointerEvent) {
      consume(event);
      held.add(event.pointerId);
      guard.setPointerCapture(event.pointerId);
      // Allow one double-tap interval from the first intercepted press.
      // Otherwise the next tap can open a sheet under a still-repeating
      // finger and activate an unrelated action. Never renew on release.
      if (!repeated) {
        repeated = true;
        window.clearTimeout(timer);
        timer = window.setTimeout(
          expire,
          Math.max(deadline - performance.now(), 400),
        );
      }
    }
    function release(event: PointerEvent) {
      consume(event);
      if (held.delete(event.pointerId) && expired && !held.size) clear();
    }
    // React delegates touchstart passively. Cancel compatibility clicks at source.
    guard.addEventListener("touchstart", consume, { passive: false });
    guard.addEventListener("pointerdown", down);
    guard.addEventListener("pointerup", release);
    guard.addEventListener("pointercancel", release);
    guard.addEventListener("lostpointercapture", release);
    guard.addEventListener("click", consume);
    return () => {
      window.clearTimeout(timer);
      guard.style.pointerEvents = "";
      guard.removeEventListener("touchstart", consume);
      guard.removeEventListener("pointerdown", down);
      guard.removeEventListener("pointerup", release);
      guard.removeEventListener("pointercancel", release);
      guard.removeEventListener("lostpointercapture", release);
      guard.removeEventListener("click", consume);
    };
  }, [clear]);
  return (
    <div
      aria-hidden
      className="saveGuard"
      style={{
        left: rect.left - 12,
        top: rect.top - 12,
        width: rect.width + 24,
        height: rect.height + 24,
      }}
      ref={node}
    />
  );
}
