import { sameItem, isDurable } from "../domain/model";
import { library } from "../data/library";
import {
  appendPricePoint,
  historyForItem,
  type PricePoint,
  type TrackedItem,
} from "../domain/priceHistory";
import { parseLink } from "./linkParser";
import { publicUrl } from "./shareText";

const cooldown = 12 * 60 * 60 * 1000;
const running = new Map<string, AbortSignal | undefined>();
type Identity = Pick<TrackedItem, "id">;
type Source = Exclude<PricePoint["source"], "purchase">;

export function priceFields(
  item: TrackedItem,
  currentPrice: number,
  source: Source,
  now: number,
) {
  const recordedAt = new Date(now).toISOString();
  return {
    currentPrice,
    currentPriceUpdatedAt: now,
    updatedAt: Math.max(item.updatedAt, now),
    priceHistory: appendPricePoint(historyForItem(item), {
      recordedAt,
      source,
      priceCents: currentPrice,
    }),
    ...(source === "auto_fetch" ? { lastPriceAutoCheckAt: recordedAt } : {}),
  };
}

/** Call before saving a new item with a parsed public offer. No second GET. */
export function initializePrice(
  item: TrackedItem,
  now = Date.now(),
): TrackedItem {
  const base = {
    ...item,
    currentPrice: undefined,
    currentPriceUpdatedAt: undefined,
  };
  if (item.currentPrice === undefined || !item.sourceUrl)
    return { ...item, priceHistory: historyForItem(item) };
  return {
    ...item,
    ...priceFields(base, item.currentPrice, "auto_fetch", now),
  };
}

export function recordPrice(
  expected: TrackedItem,
  cents: number,
  source: Source,
  now = Date.now(),
) {
  const { id } = expected;
  return library.transaction("rw", library.items, async () => {
    const item = await library.items.get(id);
    if (!item || !sameItem(item, expected) || !isDurable(item))
      return { status: "stale" } as const;
    const fields = priceFields(item, cents, source, now);
    await library.items.update(id, fields);
    return { status: "success", item: { ...item, ...fields } } as const;
  });
}

export async function maybeAutoRefreshPrice(
  item: Identity,
  now = Date.now(),
  signal?: AbortSignal,
) {
  if (!navigator.locks) return refresh(item, { automatic: true, now, signal });
  // Bind the queued check to the row that existed before waiting. A cancelled
  // holder leaves it unchanged, so its waiter can take over without retargeting
  // a replacement or overwriting a price entered during the wait.
  const snapshot = await library.items.get(item.id);
  if (!snapshot) return { status: "stale" } as const;
  return navigator.locks.request("worth-it:auto-price:" + item.id, () =>
    refresh(item, { automatic: true, now, signal, snapshot }),
  );
}
export function refreshPriceNow(
  item: Identity,
  signal?: AbortSignal,
  preview = false,
) {
  return refresh(item, { automatic: false, now: Date.now(), signal, preview });
}

async function refresh(
  { id }: Identity,
  {
    automatic,
    now,
    signal,
    preview,
    snapshot,
  }: {
    automatic: boolean;
    now: number;
    signal?: AbortSignal;
    preview?: boolean;
    snapshot?: TrackedItem;
  },
) {
  if (signal?.aborted) return { status: "cancelled" } as const;
  if (running.has(id) && !running.get(id)?.aborted)
    return { status: "skipped", reason: "busy" } as const;
  running.set(id, signal);
  try {
    const item: TrackedItem | undefined = await library.items.get(id);
    if (
      !item?.sourceUrl ||
      !isDurable(item) ||
      !publicUrl(item.sourceUrl) ||
      (automatic && item.status !== "active")
    )
      return { status: "skipped", reason: "ineligible" } as const;
    if (
      automatic &&
      item.lastPriceAutoCheckAt &&
      now - Date.parse(item.lastPriceAutoCheckAt) < cooldown
    )
      return { status: "skipped", reason: "cooldown" } as const;
    if (snapshot && !sameItem(snapshot, item))
      return { status: "stale" } as const;
    const openUrl = item.sourceUrl;
    const result = await parseLink(openUrl, signal, item.currency);
    if (signal?.aborted) return { status: "cancelled" } as const;

    // Keep HTTP outside IndexedDB. Compare the persisted snapshot inside the
    // write transaction, including same-ms changes and deletion during fetch.
    return await library.transaction("rw", library.items, async () => {
      const row: TrackedItem | undefined = await library.items.get(id);
      if (signal?.aborted) return { status: "cancelled" } as const;
      if (!row || !sameItem(row, item)) return { status: "stale" } as const;
      if (result.status !== "success" || result.currentPrice === undefined) {
        const check = {
          lastPriceAutoCheckAt: new Date(now).toISOString(),
          updatedAt: Math.max(now, row.updatedAt),
        };
        await library.items.update(id, check);
        return {
          status: "blocked_or_unavailable",
          reason: result.status === "success" ? "no_price" : result.reason,
          openUrl,
        } as const;
      }
      if (preview)
        return {
          status: "preview",
          base: row,
          currentPrice: result.currentPrice,
          at: now,
        } as const;
      await library.items.update(
        id,
        priceFields(row, result.currentPrice, "auto_fetch", now),
      );
      return { status: "success", currentPrice: result.currentPrice } as const;
    });
  } finally {
    if (running.get(id) === signal) running.delete(id);
  }
}
