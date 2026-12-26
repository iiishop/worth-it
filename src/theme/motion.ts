import { useSyncExternalStore } from "react";
const spring = (stiffness: number, damping: number, mass = 1) => ({
  type: "spring" as const,
  stiffness,
  damping,
  mass,
});
export const controlSpring = spring(400, 32),
  cardExpandSpring = spring(576, 48),
  sheetSpring = spring(500, 40, 0.8),
  digitRoll = spring(640, 40, 0.625),
  mediaSpring = spring(500, 30, 0.85),
  toastSpring = spring(420, 36);
export const fade = { duration: 0.08 };
const media =
  typeof matchMedia === "function"
    ? matchMedia("(prefers-reduced-motion: reduce)")
    : undefined;
function subscribe(fn: () => void) {
  media?.addEventListener("change", fn);
  return () => media?.removeEventListener("change", fn);
}
export const useQuiet = () =>
  useSyncExternalStore(subscribe, () => !!media?.matches);
