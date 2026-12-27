import "fake-indexeddb/auto";
import { historyForItem } from "../src/domain/priceHistory";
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
    priceCurrency: "CNY",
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

it("shows both restored Shanghai days and re-exports both after an editor price change", async () => {
  const db = new Library("calendar");
  await db.initialize();
  try {
    const raw = {
      ...item,
      currentPrice: 40,
      currentPriceUpdatedAt: Date.parse("2025-01-01T16:01:00Z"),
      priceHistory: [
        {
          source: "purchase" as const,
          priceCents: 101,
          recordedAt: "2024-02-27T16:00:00.000Z",
        },
        {
          source: "manual" as const,
          priceCents: 30,
          recordedAt: "2025-01-01T15:59:00.000Z",
        },
        {
          source: "manual" as const,
          priceCents: 40,
          recordedAt: "2025-01-01T16:01:00.000Z",
        },
      ],
    };
    await db.saveItem(raw);
    await db.importBackup(await db.exportBackup());
    const base = (await db.items.get(item.id))!;
    expect(historyForItem(base).map((p) => p.priceCents)).toEqual([
      101, 30, 40,
    ]);
    const next = validate(
      edit(startDraft(today, base), { current: "0.60" }),
      today,
    );
    expect(next.errors).toEqual({});
    await commit(db, base, next.item);
    const exported = JSON.parse(await db.exportBackup()).items[0];
    expect(exported.priceHistory).toEqual([
      expect.objectContaining({ source: "purchase", priceCents: 101 }),
      ...raw.priceHistory.slice(1),
      expect.objectContaining({ source: "manual", priceCents: 60 }),
    ]);
  } finally {
    await db.delete();
  }
});

it.each(["CNY", undefined, "JPY"] as const)(
  "only applies %s offer units to a JPY draft with CNY base",
  (priceCurrency) => {
    const draft = startDraft(today, {
      ...item,
      currency: "JPY",
      fxRateToBase: "0.048",
      sourceUrl: url,
    });
    const next = recognize(recognize(draft, 1, url), 1, url, {
      status: "success",
      priceCurrency,
      currentPrice: 15,
      channel: "京东",
    });
    expect(next.current).toBe(priceCurrency === "JPY" ? "15" : "");
    expect(validate(next, today).item.currentPrice).toBe(
      priceCurrency === "JPY" ? 15 : undefined,
    );
  },
);
