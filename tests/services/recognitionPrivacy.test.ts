import type { CapacitorConfig } from "@capacitor/cli";
import { expect, it } from "vitest";
import config from "../../capacitor.config";

it("keeps screenshots and vision results out of Android bridge logs even in debug builds", () => {
  // CapConfig prefers the Android override, then the global setting, then debug.
  const app: CapacitorConfig = config;
  expect(app.android?.loggingBehavior ?? app.loggingBehavior ?? "debug").toBe(
    "none",
  );
});
