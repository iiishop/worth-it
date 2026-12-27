// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { item as fixture } from "./item";
import { library } from "../src/data/library";
import {
  appendPricePoint,
  historyForItem,
  summarizePriceTrend,
  type PricePoint,
} from "../src/domain/priceHistory";
import {
  initializePrice,
  maybeAutoRefreshPrice,
  refreshPriceNow,
  recordPrice,
} from "../src/services/priceTracker";

const now = new Date(2026, 5, 1, 10).getTime();
const iso = (ms: number) => new Date(ms).toISOString();
const item = {
  ...fixture,
  id: "x",
  status: "active" as const,
  ownerId: "self",
  tags: [],
  categoryId: "other",
  name: "test",
  channel: "其他",
  purchaseDate: "2026-06-01",
  purchasePrice: 500,
  createdAt: now,
  updatedAt: now,
  sourceUrl: "https://shop.example/product",
};
const purchase: PricePoint = {
  recordedAt: iso(new Date(2026, 5, 1).getTime()),
  source: "purchase",
  priceCents: 500,
};
const point = (priceCents: number, time = now): PricePoint => ({
  recordedAt: iso(time),
  priceCents,
  source: "manual",
});
const request = vi.fn<typeof fetch>();
const product = () =>
  new Response(
    '<script type="application/ld+json">{"@type":"Product","offers":{"price":"2.50","priceCurrency":"CNY"}}</script>',
  );
beforeEach(async () => {
  vi.stubGlobal("fetch", request.mockReset());
  await library.items.put(item);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await library.items.clear();
});

it("derives ISO history from legacy milliseconds, including zero prices and missing timestamps", () => {
  expect(historyForItem(item)).toEqual([purchase]);
  expect(
    historyForItem({
      ...item,
      currentPrice: 0,
      currentPriceUpdatedAt: now + 1,
    }),
  ).toEqual([purchase, point(0, now + 1)]);
  expect(
    historyForItem({ ...item, currentPrice: 300, priceHistory: [] }),
  ).toEqual([purchase, point(300)]);
});
it("keeps the purchase and latest observation per local day, independent of insertion order", () => {
  const old = Object.freeze([purchase, point(500)]);
  const refreshed = appendPricePoint(old, point(500, now + 1));
  expect(refreshed).toEqual([purchase, point(500, now + 1)]);
  const changed = appendPricePoint(refreshed, point(400, now + 2));
  expect(appendPricePoint(changed, point(300))).toEqual([
    purchase,
    point(400, now + 2),
  ]);
  const tomorrow = new Date(2026, 5, 2).getTime();
  expect(appendPricePoint(changed, point(400, tomorrow))).toEqual([
    ...changed,
    point(400, tomorrow),
  ]);
});
it("persists cooldown on a wall even when reopening from a stale card", async () => {
  request
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(product());
  expect(await maybeAutoRefreshPrice(item, now)).toEqual({
    status: "blocked_or_unavailable",
    reason: "blocked",
    openUrl: item.sourceUrl,
  });
  expect(await library.items.get(item.id)).toMatchObject({
    lastPriceAutoCheckAt: iso(now),
  });
  expect((await maybeAutoRefreshPrice(item, now + 43200000 - 1)).status).toBe(
    "skipped",
  );
  expect(request).toHaveBeenCalledTimes(1);
  expect((await maybeAutoRefreshPrice(item, now + 43200000)).status).toBe(
    "success",
  );
});
it.each(["manual", "screenshot_ocr"] as const)(
  "rejects a late price after %s",
  async (source) => {
    let resolve!: (response: Response) => void;
    const promise = new Promise<Response>((r) => {
      resolve = r;
    });
    request.mockReturnValueOnce(promise);
    const result = refreshPriceNow(item);
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    await recordPrice(item, 0, source, now + 1);
    resolve(product());
    expect((await result).status).toBe("stale");
    expect(await library.items.get(item.id)).toMatchObject({
      currentPrice: 0,
      currentPriceUpdatedAt: now + 1,
      priceHistory: [purchase, { ...point(0, now + 1), source }],
    });
  },
);
it("retains purchase, extrema and 120 recent days", () => {
  let history = [purchase];
  for (let i = 0; i < 130; i++)
    history = appendPricePoint(
      history,
      point(i === 0 ? 0 : i === 1 ? 900 : 300, now + i * 86400000),
    );
  expect(history).toHaveLength(123);
  expect(history.slice(0, 3)).toEqual([
    purchase,
    point(0),
    point(900, now + 86400000),
  ]);
  expect(summarizePriceTrend(500, history)).toEqual({
    minCents: 0,
    maxCents: 900,
    latestCents: 300,
    deltaFromPurchaseCents: -200,
    trendDirection: "down",
  });
  expect(summarizePriceTrend(500, []).trendDirection).toBe("flat");
  expect(summarizePriceTrend(500, [point(600)]).trendDirection).toBe("up");
});
it("seeds a parsed offer without another fetch and allows immediate manual refresh", async () => {
  const initial = initializePrice({ ...item, currentPrice: 330 }, now);
  expect(initial.priceHistory).toEqual([
    purchase,
    { ...point(330), source: "auto_fetch" },
  ]);
  await library.items.put(initial);
  expect((await maybeAutoRefreshPrice(item, now)).status).toBe("skipped");
  request.mockResolvedValueOnce(product());
  expect((await refreshPriceNow(item)).status).toBe("success");
  expect(await library.items.get(item.id)).toMatchObject({
    currentPrice: 250,
    currentPriceUpdatedAt: expect.any(Number),
    priceHistory: expect.arrayContaining([
      expect.objectContaining({ source: "auto_fetch", priceCents: 250 }),
    ]),
  });
});
it("skips missing links and inactive rows", async () => {
  await library.items.put({ ...item, sourceUrl: undefined });
  expect((await refreshPriceNow(item)).status).toBe("skipped");
  await library.items.put({
    ...item,
    status: "retired",
    retiredDate: item.purchaseDate,
  });
  expect((await maybeAutoRefreshPrice(item, now)).status).toBe("skipped");
  expect(request).not.toHaveBeenCalled();
});
it("handles a title without price, network errors and cancelled calls", async () => {
  request
    .mockResolvedValueOnce(new Response("<title>Product</title>"))
    .mockRejectedValueOnce(Error());
  expect(await refreshPriceNow(item)).toMatchObject({
    status: "blocked_or_unavailable",
    reason: "no_price",
  });
  expect(await refreshPriceNow(item)).toMatchObject({
    status: "blocked_or_unavailable",
    reason: "network",
  });
  expect((await refreshPriceNow(item, AbortSignal.abort())).status).toBe(
    "cancelled",
  );
  expect((await library.items.get(item.id))?.currentPrice).toBeUndefined();
});
it("deduplicates taps and cancels an in-flight request", async () => {
  request.mockImplementationOnce(() => new Promise(() => {}));
  const controller = new AbortController();
  const first = refreshPriceNow(item, controller.signal);
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  expect((await refreshPriceNow(item)).status).toBe("skipped");
  controller.abort();
  expect((await first).status).toBe("cancelled");
  expect(await library.items.get(item.id)).toEqual(item);
});
it("keeps a midnight purchase first when rebuilding a persisted history", () => {
  const quote = point(300, Date.parse(purchase.recordedAt));
  expect(historyForItem({ ...item, priceHistory: [purchase, quote] })).toEqual([
    purchase,
    quote,
  ]);
});
it("only advances the timestamp for an identical same-day price", () => {
  expect(
    appendPricePoint([point(300)], {
      ...point(300, now + 1),
      source: "auto_fetch",
    }),
  ).toEqual([point(300, now + 1)]);
});
it("handles legacy out-of-range dates and creation without a public quote", () => {
  expect(initializePrice(item).priceHistory).toEqual([purchase]);
  expect(
    historyForItem({
      ...item,
      currentPrice: 1,
      currentPriceUpdatedAt: Number.MAX_SAFE_INTEGER,
    })[1].recordedAt,
  ).toBe(purchase.recordedAt);
});
it("will not resurrect a deleted item", async () => {
  request.mockImplementationOnce(async () => {
    await library.items.delete(item.id);
    return product();
  });
  expect((await refreshPriceNow(item)).status).toBe("stale");
  expect((await recordPrice(item, 400, "manual")).status).toBe("stale");
  expect(await library.items.get(item.id)).toBeUndefined();
});
it("checks cancellation again when the write transaction obtains the row", async () => {
  const controller = new AbortController();
  const cancel = () => {
    controller.abort();
  };
  request.mockImplementationOnce(async () => {
    library.items.hook("reading", cancel);
    return product();
  });
  try {
    expect((await refreshPriceNow(item, controller.signal)).status).toBe(
      "cancelled",
    );
  } finally {
    library.items.hook("reading").unsubscribe(cancel);
  }
  expect(await library.items.get(item.id)).toEqual(item);
});

it("drops responses from a replaced link even at the same revision time", async () => {
  request.mockImplementationOnce(async () => {
    await library.items.update(item.id, {
      sourceUrl: "https://shop.example/other",
    });
    return product();
  });
  expect((await refreshPriceNow(item)).status).toBe("stale");
  expect((await library.items.get(item.id))?.currentPrice).toBeUndefined();
});
it("rolls back invalid manual prices", async () => {
  await expect(recordPrice(item, -1, "manual")).rejects.toThrow();
  expect(await library.items.get(item.id)).toEqual(item);
});

it("does not commit a preview or let its later adoption overwrite newer edits", async () => {
  request.mockResolvedValueOnce(product());
  const preview = await refreshPriceNow(item, undefined, true);
  expect(preview.status).toBe("preview");
  expect(await library.items.get(item.id)).toEqual(item);
  await recordPrice(item, 33, "manual", now + 1);
  if (preview.status !== "preview") throw Error();
  expect(
    (
      await recordPrice(
        preview.base,
        preview.currentPrice,
        "auto_fetch",
        preview.at,
      )
    ).status,
  ).toBe("stale");
  expect((await library.items.get(item.id))?.currentPrice).toBe(33);
});
it("ignores non-durable records and permits an immediate reopen after cancellation", async () => {
  const other = { ...item, itemKind: "instant" as const };
  await library.items.put(other);
  expect((await maybeAutoRefreshPrice(item)).status).toBe("skipped");
  expect(request).not.toHaveBeenCalled();
  await library.items.put(item);
  const controller = new AbortController();
  request
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValueOnce(product());
  const first = maybeAutoRefreshPrice(item, now, controller.signal);
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  controller.abort();
  const second = maybeAutoRefreshPrice(item, now);
  expect((await first).status).toBe("cancelled");
  expect((await second).status).toBe("success");
});

it("rechecks cooldown after acquiring the cross-page lock", async () => {
  const lock = vi.fn(async (_key: string, run: () => Promise<unknown>) => {
    await library.items.update(item.id, { lastPriceAutoCheckAt: iso(now) });
    return run();
  });
  vi.stubGlobal("navigator", { locks: { request: lock } });
  expect(await maybeAutoRefreshPrice(item, now)).toEqual({
    status: "skipped",
    reason: "cooldown",
  });
  expect(lock).toHaveBeenCalledOnce();
  expect(request).not.toHaveBeenCalled();
});

it.each(["manual", "screenshot_ocr", "auto_fetch"] as const)(
  "preserves two old local days when adding a later %s observation",
  async (source) => {
    const old = {
      ...item,
      purchaseDate: "2024-02-28",
      currentPrice: 40,
      currentPriceUpdatedAt: Date.parse("2025-01-01T16:01:00Z"),
      priceHistory: [
        point(30, Date.parse("2025-01-01T15:59:00Z")),
        point(40, Date.parse("2025-01-01T16:01:00Z")),
      ],
    };
    await library.items.put(old);
    if (source === "auto_fetch") {
      request.mockResolvedValueOnce(product());
      expect((await maybeAutoRefreshPrice(old, now)).status).toBe("success");
    } else
      expect((await recordPrice(old, 250, source, now)).status).toBe("success");
    const saved = await library.items.get(item.id);
    expect(saved?.priceHistory?.map((p) => p.priceCents)).toEqual([
      500, 30, 40, 250,
    ]);
    expect(saved?.priceHistory?.at(-1)?.source).toBe(source);
  },
);

it.each(["manual", "screenshot_ocr", "link", "replacement"] as const)(
  "invalidates a pending automatic check after a queued %s change",
  async (change) => {
    const lock = vi.fn(async (_key: string, run: () => Promise<unknown>) => {
      if (change === "link")
        await library.items.update(item.id, {
          sourceUrl: "https://shop.example/another",
        });
      else if (change === "replacement")
        await library.items.put({ ...item, name: "replacement" });
      else await recordPrice(item, 25000, change, now + 1);
      const saved = await library.items.get(item.id);
      const result = await run();
      expect(await library.items.get(item.id)).toEqual(saved);
      return result;
    });
    vi.stubGlobal("navigator", { locks: { request: lock } });
    request.mockResolvedValueOnce(product());
    expect((await maybeAutoRefreshPrice(item, now)).status).toBe("stale");
    expect(lock).toHaveBeenCalledOnce();
    expect(request).not.toHaveBeenCalled();
  },
);

it("allows an unchanged waiter to take over after cancellation and rejects a cancelled waiter", async () => {
  const controller = new AbortController();
  const lock = vi.fn(async (_key: string, run: () => Promise<unknown>) => {
    controller.abort();
    return run();
  });
  vi.stubGlobal("navigator", { locks: { request: lock } });
  request.mockResolvedValueOnce(product());
  expect(
    (await maybeAutoRefreshPrice(item, now, controller.signal)).status,
  ).toBe("cancelled");
  expect(request).not.toHaveBeenCalled();
  expect((await maybeAutoRefreshPrice(item, now)).status).toBe("success");
  expect(request).toHaveBeenCalledOnce();
});

it("does not enqueue a check for a removed row", async () => {
  const lock = vi.fn();
  vi.stubGlobal("navigator", { locks: { request: lock } });
  await library.items.delete(item.id);
  expect((await maybeAutoRefreshPrice(item, now)).status).toBe("stale");
  expect(lock).not.toHaveBeenCalled();
});

it.each([
  ["JPY", "JPY", "15", 15],
  ["USD", "USD", "15", 1500],
  ["JPY", "JPY", "15.50", undefined],
  ["JPY", "CNY", "15", undefined],
  ["JPY", undefined, "15", undefined],
  ["CNY", undefined, "15", undefined],
] as const)(
  "checks %s against %s %s for preview and automatic fetch",
  async (currency, priceCurrency, price, expected) => {
    const row = {
      ...item,
      currency,
      currentPrice: 8,
      priceHistory: [purchase, point(8)],
    };
    const response = () =>
      new Response(
        '<script type="application/ld+json">' +
          JSON.stringify({
            "@type": "Product",
            offers: { priceCurrency, price },
          }) +
          "</script>",
      );
    for (const preview of [true, false]) {
      await library.items.put(row);
      request.mockResolvedValueOnce(response());
      const result = preview
        ? await refreshPriceNow(row, undefined, true)
        : await maybeAutoRefreshPrice(row, now + 1);
      expect(result).toMatchObject(
        expected === undefined
          ? { status: "blocked_or_unavailable" }
          : { status: preview ? "preview" : "success", currentPrice: expected },
      );
      const stored = await library.items.get(row.id);
      if (preview || expected === undefined)
        expect(stored).toMatchObject({
          currentPrice: 8,
          priceHistory: row.priceHistory,
        });
      else {
        expect(stored?.currentPrice).toBe(expected);
        expect(stored?.priceHistory?.at(-1)?.priceCents).toBe(expected);
      }
    }
  },
);
