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
      include: ["src/domain/cost.ts"],
      thresholds: { 100: true },
    },
  },
});
