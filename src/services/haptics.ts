import { Capacitor } from "@capacitor/core";
import { Haptics, ImpactStyle, NotificationType } from "@capacitor/haptics";
let enabled = false;
const last = new Map<string, number>();
export function setHaptics(on: boolean) {
  enabled = on;
}
export function pulse(
  kind: "Light" | "Medium" | "Success" | "Warning" = "Light",
  source: string = kind,
) {
  if (
    (typeof document !== "undefined" && document.hidden) ||
    !enabled ||
    Capacitor.getPlatform() !== "android"
  )
    return;
  const now = performance.now();
  if (now - (last.get(source) ?? -Infinity) < 100) return;
  last.set(source, now);
  const result =
    kind === "Light" || kind === "Medium"
      ? Haptics.impact({ style: ImpactStyle[kind] })
      : Haptics.notification({ type: NotificationType[kind] });
  void result.catch(() => {});
}
