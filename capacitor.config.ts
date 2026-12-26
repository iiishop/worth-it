import type { CapacitorConfig } from "@capacitor/cli";
export default {
  appId: "top.deardeer.worthit",
  appName: "WorthIt",
  webDir: "dist",
  plugins: { CapacitorHttp: { enabled: false } },
} satisfies CapacitorConfig;
