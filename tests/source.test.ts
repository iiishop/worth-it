import "fake-indexeddb/auto";
import { expect, it } from "vitest";
import { Library } from "../src/data/library";
import {
  adoptSource,
  commit,
  edit,
  previewShare,
  recognize,
  startDraft,
  validate,
  type Draft,
} from "../src/pages/workflow";
import { item } from "./item";

const today = "2026-01-10",
  first = "https://item.jd.com/first",
  second = "https://item.jd.com/second";
const original = {
  ...item,
  currentPrice: 1900,
  currentPriceUpdatedAt: 123,
  imageDataUrl: "https://item.jd.com/original.jpg",
};
const product = {
  status: "success",
  priceCurrency: "CNY",
  channel: "京东",
  title: "乙商品",
  currentPrice: 76500,
  imageUrl: "https://item.jd.com/new.jpg",
  sourceUrl: second,
} as const;
function parsed(d: Draft, n = 1) {
  return recognize(recognize(d, n, second), n, second, product);
}
async function reopen(d: Draft) {
  const db = new Library(crypto.randomUUID());
  try {
    await db.initialize();
    await db.saveItem(d.base!);
    const result = validate(d, today);
    expect(result.errors).toEqual({});
    await commit(db, d.base, result.item);
    db.close();
    await db.open();
    return (await db.items.get(d.id))!;
  } finally {
    await db.delete();
  }
}
const cases: [string, (d: Draft) => Draft][] = [
  ["plain text", (d) => recognize(d, 1, "【淘宝】台灯 ¥25")],
  [
    "character by character",
    (d) => {
      for (let n = 1; n <= second.length; n++)
        d = recognize(d, n, second.slice(0, n));
      return recognize(d, second.length, second, product);
    },
  ],
  ["unaccepted paste", (d) => parsed(d)],
  ["partial URL reverted", (d) => edit(edit(d, { url: "h" }), { url: "" })],
  ["valid URL reverted", (d) => edit(edit(d, { url: second }), { url: "" })],
];
it.each(cases)(
  "preserves an unlinked record on %s across reopen",
  async (_, act) => {
    const row = await reopen(act(startDraft(today, original)));
    expect(row).toMatchObject({ ...original, updatedAt: expect.any(Number) });
    expect(row.sourceUrl).toBeUndefined();
  },
);
it("keeps newly filled same-source data across clear, stop, 403 and later success", async () => {
  let d = parsed(startDraft(today, { ...item, sourceUrl: second }));
  const stamp = d.stamp;
  expect(stamp).toBeGreaterThan(0);
  d = recognize(d, 2, "");
  d = recognize(d, 3, second);
  expect(d).toMatchObject({
    current: "765.00",
    stamp,
    image: product.imageUrl,
  });
  d = recognize(d, 3, second, {
    status: "partial_blocked",
    reason: "blocked",
    message: "403",
    sourceUrl: second,
    channel: "京东",
  });
  expect(d).toMatchObject({
    current: "765.00",
    stamp,
    image: product.imageUrl,
  });
  d = recognize(recognize(d, 4, second), 4, second, {
    ...product,
    currentPrice: 1,
    imageUrl: "https://jd.com/other",
  });
  expect(await reopen(d)).toMatchObject({
    sourceUrl: second,
    currentPrice: 76500,
    currentPriceUpdatedAt: stamp,
    imageDataUrl: product.imageUrl,
  });
});
it.each([second, ""])(
  'retires only old source metadata on direct submit "%s"',
  async (url) => {
    const d = startDraft(today, { ...original, sourceUrl: first });
    const changed = edit(d, { url });
    expect(await reopen(changed)).toMatchObject({
      sourceUrl: url || undefined,
      currentPrice: undefined,
      currentPriceUpdatedAt: undefined,
      imageDataUrl: undefined,
    });
    expect(await reopen(edit(changed, { url: first }))).toMatchObject({
      sourceUrl: first,
      currentPrice: 1900,
      currentPriceUpdatedAt: 123,
      imageDataUrl: original.imageDataUrl,
    });
  },
);
it("adopts once, rejects late results and preserves manual fields", async () => {
  const base = { ...original, sourceUrl: first };
  const pending = recognize(startDraft(today, base), 1, first);
  const linked = adoptSource(parsed(pending, 2));
  const late = recognize(linked, 1, first, {
    ...product,
    sourceUrl: first,
    currentPrice: 1,
  });
  expect(late).toBe(linked);
  expect(await reopen(late)).toMatchObject({
    sourceUrl: second,
    currentPrice: 76500,
    currentPriceUpdatedAt: linked.stamp,
    imageDataUrl: product.imageUrl,
    purchasePrice: base.purchasePrice,
  });
  const photo = "data:image/jpeg;base64,YWJj";
  const manual = edit(startDraft(today, { ...base, imageDataUrl: photo }), {
    current: "0",
  });
  expect(await reopen(adoptSource(parsed(manual)))).toMatchObject({
    sourceUrl: second,
    currentPrice: 0,
    currentPriceUpdatedAt: expect.any(Number),
    imageDataUrl: photo,
  });
  const cleared = edit(startDraft(today, base), { current: "", image: "" });
  expect(await reopen(adoptSource(parsed(cleared)))).toMatchObject({
    sourceUrl: second,
    currentPrice: undefined,
    currentPriceUpdatedAt: undefined,
    imageDataUrl: undefined,
  });
});

it("keeps partial typing separate even when a prefix is already a valid URL", () => {
  const loaded = parsed(startDraft(today));
  const typing = previewShare(loaded, 2, first);
  expect(typing).toMatchObject({
    url: second,
    current: "765.00",
    image: product.imageUrl,
  });
  expect(recognize(typing, 1, second, product)).toBe(typing);
  const cleared = recognize(typing, 3, "");
  expect(cleared).toMatchObject({
    url: second,
    current: "765.00",
    image: product.imageUrl,
  });
  const manual = edit(cleared, { url: first });
  expect(recognize(manual, 3, second, product)).toBe(manual);
});
