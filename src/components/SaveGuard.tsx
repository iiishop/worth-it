import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

// A successful write can outlive the gesture that submitted it. Invalidate
// only its hit shield, leaving the transaction and receipt intact.
export function useSaveGuard(paused: boolean) {
  const [{ session, rect }, set] = useState<{
    session: number;
    rect?: DOMRect;
  }>({ session: 0 });
  useLayoutEffect(() => {
    if (paused) set((current) => ({ session: current.session + 1 }));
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
  const held = useRef(false);
  const expired = useRef(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      expired.current = true;
      if (!held.current) clear();
    }, 320);
    return () => clearTimeout(timer);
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
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        held.current = true;
      }}
      onLostPointerCapture={() => {
        if (expired.current) clear();
        else held.current = false;
      }}
    />
  );
}
