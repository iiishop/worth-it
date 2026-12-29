import { onBackground } from "./onBackground";
import { useCallback, useLayoutEffect, useRef, useState } from "react";

// A successful write can outlive the gesture that submitted it. Invalidate
// only its hit shield, leaving the transaction and receipt intact.
export function useSaveGuard(paused: boolean) {
  const [{ session, rect }, set] = useState<{
    session: number;
    rect?: DOMRect;
  }>({ session: 0 });
  useLayoutEffect(() => {
    const invalidate = () =>
      set((current) => ({ session: current.session + 1 }));
    if (paused) invalidate();
    else return onBackground(invalidate);
  }, [paused]);
  function protect(rect: DOMRect) {
    if (!paused)
      set((current) =>
        current.session === session ? { session, rect } : current,
      );
  }
  const clear = useCallback(() => {
    set((current) =>
      current.rect === rect ? { session: current.session } : current,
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
    let timer = window.setTimeout(clear, 520);
    function consume(event: Event) {
      event.preventDefault();
      event.stopPropagation();
    }
    function down(event: PointerEvent) {
      consume(event);
      held.add(event.pointerId);
      window.clearTimeout(timer);
      guard.setPointerCapture(event.pointerId);
    }
    function release(event: PointerEvent) {
      consume(event);
      if (held.delete(event.pointerId) && !held.size)
        timer = window.setTimeout(clear, 520);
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
