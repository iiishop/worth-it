import type { CapacitorConfig } from "@capacitor/cli";
export default {
  appId: "top.deardeer.worthit",
  appName: "WorthIt",
  webDir: "dist",
  // Capacitor debug logging includes plugin inputs such as screenshot data URLs.
  android: { loggingBehavior: "none" },
  plugins: { CapacitorHttp: { enabled: false } },
} satisfies CapacitorConfig;
