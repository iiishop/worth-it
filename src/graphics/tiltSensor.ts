export type TiltListener = (tiltX: number, tiltY: number) => void;
const clamp = (v: number) => Math.max(-1, Math.min(1, v));

export function startTiltSensor(
  element: HTMLElement,
  emit: TiltListener,
  reduced = window.matchMedia("(prefers-reduced-motion: reduce)"),
) {
  let x = 0,
    y = 0,
    tx = 0,
    ty = 0,
    frame = 0;
  let base: [number, number] | undefined;
  function tick() {
    frame = 0;
    x += 0.22 * (tx - x);
    y += 0.22 * (ty - y);
    if (Math.max(Math.abs(x - tx), Math.abs(y - ty)) < 0.001) {
      x = tx;
      y = ty;
    } else frame = requestAnimationFrame(tick);
    emit(x, y);
  }
  function target(a: number, b: number) {
    tx = clamp(a);
    ty = clamp(b);
    if (!frame && (x !== tx || y !== ty)) frame = requestAnimationFrame(tick);
  }
  function orientation({ beta, gamma }: DeviceOrientationEvent) {
    if (
      beta === null ||
      gamma === null ||
      !Number.isFinite(beta) ||
      !Number.isFinite(gamma)
    )
      return;
    base ??= [gamma, beta];
    const angle = ((window.screen.orientation?.angle ?? 0) * Math.PI) / 180;
    const dx = (gamma - base[0]) / 28,
      dy = (((beta - base[1] + 540) % 360) - 180) / 28;
    target(
      dx * Math.cos(angle) + dy * Math.sin(angle),
      dy * Math.cos(angle) - dx * Math.sin(angle),
    );
  }
  function pointer(event: PointerEvent) {
    const rect = element.getBoundingClientRect();
    if (rect.width && rect.height)
      target(
        (2 * (event.clientX - rect.left)) / rect.width - 1,
        (2 * (event.clientY - rect.top)) / rect.height - 1,
      );
  }
  function reset() {
    base = undefined;
    target(0, 0);
  }
  function stop() {
    cancelAnimationFrame(frame);
    frame = x = y = tx = ty = 0;
    base = undefined;
    window.removeEventListener("deviceorientation", orientation);
    window.removeEventListener("orientationchange", reset);
    element.removeEventListener("pointermove", pointer);
    element.removeEventListener("pointerdown", pointer);
    element.removeEventListener("pointerleave", reset);
    element.removeEventListener("pointercancel", reset);
    element.removeEventListener("pointerup", reset);
  }
  function sync() {
    stop();
    emit(0, 0);
    if (reduced.matches) return;
    window.addEventListener("deviceorientation", orientation);
    window.addEventListener("orientationchange", reset);
    element.addEventListener("pointermove", pointer);
    element.addEventListener("pointerdown", pointer);
    element.addEventListener("pointerleave", reset);
    element.addEventListener("pointercancel", reset);
    element.addEventListener("pointerup", reset);
  }
  sync();
  reduced.addEventListener("change", sync);
  return () => {
    stop();
    reduced.removeEventListener("change", sync);
  };
}
