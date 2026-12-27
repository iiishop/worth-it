import { useEffect, useRef } from "react";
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
