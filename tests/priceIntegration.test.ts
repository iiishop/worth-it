import "fake-indexeddb/auto";
import { expect, it } from "vitest";
import { Library } from "../src/data/library";
import { initializePrice } from "../src/services/priceTracker";
import {
  edit,
  startDraft,
  validate,
  commit,
  recognize,
} from "../src/pages/workflow";
import { item } from "./item";

const today = "2026-01-01";
const url = "https://item.jd.com/1";
const initial = initializePrice(
  { ...item, sourceUrl: url, currentPrice: 200 },
  Date.parse(today),
);

it("round-trips strict history and preserves it across a cloned edit, settlement and clear", async () => {
  const db = new Library("trend");
  await db.initialize();
  try {
    await db.saveItem(initial);
    const backup = await db.exportBackup();
    await db.importBackup(backup);
    expect(await db.items.get(item.id)).toEqual(initial);
    const renamed = validate(
      edit(startDraft(today, initial), { name: "新名称" }),
      today,
    ).item;
    await commit(db, initial, renamed);
    expect(renamed.priceHistory).toEqual(initial.priceHistory);
    const sold = validate(
      edit(startDraft(today, renamed), {
        status: "sold",
        refund: "2",
        current: "",
      }),
      today,
    ).item;
    await commit(db, renamed, sold);
    expect(sold.currentPrice).toBeUndefined();
    expect(sold.currentPriceUpdatedAt).toBeUndefined();
    expect(sold.priceHistory).toEqual(initial.priceHistory);
    expect(sold.lastPriceAutoCheckAt).toEqual(initial.lastPriceAutoCheckAt);
    const broken = JSON.parse(backup);
    broken.items[0].priceHistory[0].source = "unknown";
    await expect(db.importBackup(JSON.stringify(broken))).rejects.toThrow();
    expect(await db.items.get(item.id)).toEqual(sold);
    const { categories, settings } = broken;
    await db.importBackup(
      JSON.stringify({
        version: 1,
        categories,
        settings,
        items: [{ ...item, currentPrice: 1, currentPriceUpdatedAt: 123 }],
      }),
    );
    expect((await db.items.get(item.id))?.currentPriceUpdatedAt).toBe(123);
  } finally {
    await db.delete();
  }
});
it("tracks public offers separately from overriding edits", () => {
  const draft = edit(startDraft(today), { name: "样品", paid: "4" });
  const parsed = recognize(recognize(draft, 1, url), 1, url, {
    status: "success",
    channel: "京东",
    currentPrice: 230,
  });
  const saved = validate(parsed, today).item;
  expect(saved.priceHistory?.map((p) => p.source)).toEqual([
    "purchase",
    "auto_fetch",
  ]);
  expect(saved.lastPriceAutoCheckAt).toBeTruthy();
  const manual = validate(edit(parsed, { current: "3" }), today).item;
  expect(manual.priceHistory?.at(-1)?.source).toBe("manual");
  expect(manual.lastPriceAutoCheckAt).toBeUndefined();
});

it("does not collapse imported observations from adjacent calendar days when just editing the name", () => {
  const history = [
    {
      source: "purchase" as const,
      recordedAt: "2024-02-28T00:00:00.000Z",
      priceCents: item.purchasePrice,
    },
    {
      source: "manual" as const,
      recordedAt: "2025-01-01T23:59:00.000+08:00",
      priceCents: 30,
    },
    {
      source: "manual" as const,
      recordedAt: "2025-01-02T00:01:00.000+08:00",
      priceCents: 40,
    },
  ];
  const base = { ...initial, priceHistory: history, currentPrice: 40 };
  const renamed = validate(
    edit(startDraft(today, base), { name: "新名称" }),
    today,
  ).item;
  expect(renamed.priceHistory).toEqual(history);
});
