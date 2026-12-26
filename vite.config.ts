import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
export default defineConfig({
  plugins: [react(), tailwind()],
  build: {
    rollupOptions: { output: { manualChunks: { storage: ["dexie", "zod"] } } },
  },
  test: {
    coverage: {
      provider: "v8",
      include: [
        "src/domain/cost.ts",
        "src/domain/itemKind.ts",
        "src/services/payment.ts",
        "src/services/orderScreenshotParser.ts",
        "src/services/orderScreenshotPrivacy.ts",
      ],
      thresholds: { 100: true },
    },
  },
});
