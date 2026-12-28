import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
export default defineConfig({
  plugins: [react(), tailwind()],
  build: {
    rollupOptions: {
      output: {
        manualChunks: { storage: ["dexie", "zod"], motion: ["motion/react"] },
      },
    },
  },
  test: {
    coverage: {
      provider: "v8",
      include: [
        "src/domain/priceHistory.ts",
        "src/domain/milestone.ts",
        "src/services/priceTracker.ts",
        "src/components/MilestoneProgress.tsx",
        "src/components/PriceTrendChart.tsx",
        "src/domain/accounts.ts",
        "src/domain/cost.ts",
        "src/domain/durableCost.ts",
        "src/domain/startupCost.ts",
        "src/domain/infrequentWeight.ts",
        "src/domain/itemKind.ts",
        "src/services/payment.ts",
        "src/services/appUpdater.ts",
        "src/services/releaseHttp.ts",
        "src/domain/salary.ts",
        "src/domain/payroll.ts",
        "src/domain/civil.ts",
        "src/domain/recurring.ts",
        "src/domain/settlement.ts",
        "src/domain/chargeDates.ts",
        "src/domain/cnCalendar.ts",
        "src/data/posting.ts",
        "src/services/cnHolidaySync.ts",
        "src/services/orderScreenshotParser.ts",
        "src/services/orderScope.ts",
        "src/services/orderScreenshotPrivacy.ts",
      ],
      thresholds: { 100: true },
    },
  },
});
