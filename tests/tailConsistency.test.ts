import "fake-indexeddb/auto";
import { it, expect, vi } from "vitest";
import { Library } from "../src/data/library";
import { commit } from "../src/pages/workflow";
import {
  previewPeriod,
  resumeUsage,
  weightedUsage,
} from "../src/domain/infrequentWeight";
import { cost } from "../src/domain/cost";
import { milestone } from "../src/domain/milestone";
import { plusDays } from "../src/domain/civil";
import { item } from "./item";

const purchaseDate = "2026-01-01",
  today = "2026-01-30",
  tomorrow = plusDays(today, 1);
const opts = { purchaseDate, today, netCents: 29000, targetCents: 1000 };
const edit = {
  id: "p",
  mode: "pause" as const,
  startDate: "2026-01-29",
  endDate: today,
};
const open = {
  id: "orig",
  mode: "log" as const,
  startDate: purchaseDate,
  endDate: null,
};

it.each(["log", "decay"] as const)(
  "keeps the open %s curve through a closed edit, restart, restore and undo",
  async (mode) => {
    vi.setSystemTime(new Date(2026, 0, 30, 12));
    const db = new Library("tail-" + mode);
    try {
      await db.initialize();
      const original = await db.saveItem({
        ...item,
        purchaseDate,
        purchasePrice: opts.netCents,
        infrequentPeriods: [{ ...open, mode }],
      });
      for (const endDate of [edit.startDate, today]) {
        const { periods } = previewPeriod(original.infrequentPeriods!, {
          ...edit,
          endDate,
        });
        const preview = { ...original, infrequentPeriods: periods };
        const saved = (await commit(db, original, preview))!;
        db.close();
        await db.open();
        const reopened = (await db.items.get(item.id))!;
        await db.importBackup(await db.exportBackup());
        const restored = (await db.items.get(item.id))!;
        const weights = [original, preview, saved, reopened, restored].map(
          (x) => cost(x, tomorrow).currentWeight,
        );
        expect.soft(weights).toEqual(Array(5).fill(0.5));
        const n = Array.from({ length: 60 }, (_, i) => i + 1).find(
          (i) => cost(preview, plusDays(today, i)).effectiveDays! >= 29,
        );
        expect(n).toBeDefined();
        if (mode === "log" && endDate === today) expect(n).toBe(23);
        for (const row of [preview, saved, reopened, restored]) {
          expect.soft(row.infrequentPeriods).toEqual(periods);
          expect.soft(milestone(row, today)).toMatchObject({
            daysRemaining: n,
            estimatedDate: plusDays(today, n!),
          });
        }
        if (endDate === today) {
          expect(cost(preview, today).currentWeight).toBe(0);
          expect(cost(preview, today).effectiveDays).toBe(
            cost(original, "2026-01-28").effectiveDays,
          );
        }
        await commit(db, restored, original);
        expect(await db.items.get(item.id)).toEqual(original);
      }
    } finally {
      await db.delete();
      vi.useRealTimers();
    }
  },
);

it("distinguishes an inherited tail from explicit recovery, disposal and unrelated future input", () => {
  const { periods } = previewPeriod([open], edit);
  const resumed = resumeUsage(periods, tomorrow);
  expect(
    weightedUsage({ ...opts, today: tomorrow }, resumed).currentWeight,
  ).toBe(1);
  expect(weightedUsage(opts, resumed).milestone).toEqual({
    status: "tracking",
    daysRemaining: 10,
  });
  const now = resumeUsage(periods, today);
  expect(weightedUsage(opts, now).currentWeight).toBe(1);
  expect(weightedUsage({ ...opts, today: tomorrow }, now).currentWeight).toBe(
    1,
  );
  expect(
    weightedUsage({ ...opts, endedOn: today }, periods).periods,
  ).toHaveLength(2);
  for (const future of [
    { ...open, startDate: tomorrow },
    { ...open, startDate: plusDays(today, 2), curveStartDate: purchaseDate },
  ]) {
    expect(weightedUsage(opts, [edit, future])).toEqual(
      weightedUsage(opts, [edit]),
    );
  }
});

it("uses the original scale and remaining exponential area when predicting past today's override", () => {
  const decay = { ...open, mode: "decay" as const, scaleDays: 10 };
  const { periods } = previewPeriod([decay], edit);
  expect(weightedUsage(opts, periods).milestone).toMatchObject({
    status: "resume_required",
  });
  const one = { ...opts, today: purchaseDate, netCents: 2000 };
  const first = previewPeriod([open], {
    ...edit,
    startDate: purchaseDate,
    endDate: purchaseDate,
  }).periods;
  expect(weightedUsage(one, first)).toMatchObject({
    effectiveDays: 0,
    milestone: { status: "tracking", daysRemaining: 3 },
  });
});

it("drops a standalone future input even with an earlier anchor, and cancels a one-day override on recovery", () => {
  const orphan = { ...open, startDate: tomorrow, curveStartDate: purchaseDate };
  expect(weightedUsage(opts, [orphan])).toEqual(weightedUsage(opts, []));
  expect(() => resumeUsage([orphan], today)).toThrow(RangeError);
  const { periods } = previewPeriod([open], { ...edit, startDate: today });
  expect(resumeUsage(periods, today)).toEqual([
    { ...open, endDate: edit.startDate },
  ]);
});
