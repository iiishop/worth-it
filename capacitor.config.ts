import type { CapacitorConfig } from "@capacitor/cli";
export default {
  appId: "top.deardeer.worthit",
  appName: "WorthIt",
  webDir: "dist",
  // The bridge logs plugin arguments (images) and results (vision responses) in debug builds.
  android: { loggingBehavior: "none" },
  plugins: { CapacitorHttp: { enabled: false } },
} satisfies CapacitorConfig;
