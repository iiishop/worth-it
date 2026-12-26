// @vitest-environment jsdom
import { it, expect, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Capacitor } from "@capacitor/core";
import { Haptics } from "@capacitor/haptics";
vi.mock(import("@capacitor/haptics"), async (original) => ({
  ...(await original()),
  Haptics: { ...(await original()).Haptics, impact: vi.fn() },
}));
import { pulse, setHaptics } from "../src/services/haptics";
it("responds to live changes in reduced motion without remounting", async () => {
  const query = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", () => query);
  const { useQuiet } = await import("../src/theme/motion");
  function Probe() {
    return <span>{String(useQuiet())}</span>;
  }
  const node = document.createElement("div");
  const root = createRoot(node);
  flushSync(() => root.render(<Probe />));
  expect(node.textContent).toBe("false");
  query.matches = true;
  flushSync(() => {
    query.dispatchEvent(new Event("change"));
  });
  expect(node.textContent).toBe("true");
  root.unmount();
  vi.unstubAllGlobals();
});
it("gates and coalesces native feedback", () => {
  const impact = vi.spyOn(Haptics, "impact").mockResolvedValue();
  const platform = vi.spyOn(Capacitor, "getPlatform");
  setHaptics(true);
  pulse();
  expect(impact).not.toHaveBeenCalled();
  platform.mockReturnValue("android");
  setHaptics(false);
  pulse();
  expect(impact).not.toHaveBeenCalled();
  setHaptics(true);
  pulse();
  pulse();
  expect(impact).toHaveBeenCalledTimes(1);
  vi.restoreAllMocks();
});
