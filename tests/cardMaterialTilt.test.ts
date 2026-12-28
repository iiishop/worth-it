// @vitest-environment jsdom
import { afterEach, it, expect, vi } from "vitest";
import { startTiltSensor } from "../src/graphics/tiltSensor";
afterEach(() => vi.unstubAllGlobals());
function setup(matches = false) {
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    frames.set(++id, fn);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const flush = () => {
    for (const [key, fn] of [...frames]) {
      frames.delete(key);
      fn(0);
    }
  };
  const media = Object.assign(new EventTarget(), { matches });
  const element = document.createElement("div");
  element.getBoundingClientRect = () => new DOMRect(50, 100, 200, 100);
  const emit = vi.fn();
  const stop = startTiltSensor(element, emit, media as MediaQueryList);
  const move = () =>
    element.dispatchEvent(
      new MouseEvent("pointermove", { clientX: 300, clientY: 100 }),
    );
  const orient = (beta: number | null, gamma: number) =>
    window.dispatchEvent(
      Object.assign(new Event("deviceorientation"), { beta, gamma }),
    );
  return { media, frames, flush, stop, move, orient, emit, element };
}
it("calibrates the first usable pose, filters across wrap, cancels on cleanup", () => {
  const { orient, flush, emit, frames, stop } = setup();
  orient(null, 1);
  orient(175, 20);
  expect(frames.size).toBe(0);
  orient(-171, 48);
  flush();
  expect(emit).toHaveBeenLastCalledWith(0.22, 0.11);
  stop();
  orient(0, 0);
  orient(45, 30);
  expect(frames.size).toBe(0);
});
it("coalesces pointer input, clamps and settles without idle frames", () => {
  const { move, emit, frames, flush, stop, element } = setup();
  move();
  move();
  expect(frames.size).toBe(1);
  flush();
  expect(emit).toHaveBeenLastCalledWith(0.22, -0.22);
  for (let i = 0; i < 40; i++) flush();
  expect(emit).toHaveBeenLastCalledWith(1, -1);
  expect(frames.size).toBe(0);
  element.dispatchEvent(new Event("pointercancel"));
  for (let i = 0; i < 40; i++) flush();
  expect(emit).toHaveBeenLastCalledWith(0, 0);
  stop();
});
it("never schedules reduced motion and immediately clears pending tilt", () => {
  const { media, move, emit, frames, flush, stop } = setup(true);
  move();
  expect(frames.size).toBe(0);
  media.matches = false;
  media.dispatchEvent(new Event("change"));
  move();
  flush();
  expect(frames.size).toBe(1);
  media.matches = true;
  media.dispatchEvent(new Event("change"));
  expect(emit).toHaveBeenLastCalledWith(0, 0);
  expect(frames.size).toBe(0);
  stop();
});
