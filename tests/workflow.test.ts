import "fake-indexeddb/auto";
import { it, expect } from "vitest";
import { Library } from "../src/data/library";
import { item } from "./item";
import {
  adoptSource,
  hasItemContent,
  startDraft,
  selectCurrency,
  validate,
  edit,
  recognize,
  commit,
} from "../src/pages/workflow";

it("rejects superseded link results and protects edits including intentional clearing", () => {
  let d = startDraft("2026-01-01");
  d = recognize(d, 1, "https://jd.com/a");
  d = recognize(d, 2, "https://jd.com/b");
  d = edit(d, { name: "自填", current: "", image: "local", paid: "29" });
  expect(
    recognize(d, 1, d.share, {
      status: "success",
      priceCurrency: "CNY",
      channel: "淘宝",
      title: "旧",
      currentPrice: 105,
    }),
  ).toBe(d);
  expect(
    recognize(d, 2, d.share, {
      status: "success",
      priceCurrency: "CNY",
      channel: "京东",
      title: "新",
      currentPrice: 102,
      imageUrl: "https://jd.com/b.jpg",
    }),
  ).toMatchObject({
    name: "自填",
    current: "",
    image: "local",
    paid: "29",
    url: "https://jd.com/b",
  });
});
it("restores the complete deleted snapshot after reopen and rejects stale writes", async () => {
  const db = new Library("undo");
  await db.initialize();
  const photo = { ...item, imageDataUrl: "data:image/jpeg;base64,YWJj" };
  await commit(db, undefined, photo);
  await commit(db, photo, undefined);
  await commit(db, undefined, photo);
  await expect(commit(db, undefined, item)).rejects.toThrow();
  db.close();
  await db.open();
  expect(await db.items.get(photo.id)).toEqual(photo);
  await db.delete();
});

import { cost } from "../src/domain/cost";
it("keeps the paid amount independent, freezes a sale and removes settlement fields when reactivated", () => {
  const today = "2026-01-10";
  const d = edit(startDraft(today), {
    name: "  样品 ",
    paid: "320",
    date: "2026-01-01",
  });
  const first = recognize(d, 1, "京东 ¥350 https://jd.com/a");
  const parsed = recognize(first, 1, first.share, {
    status: "success",
    priceCurrency: "CNY",
    title: "产品",
    channel: "京东",
    currentPrice: 31500,
  });
  const saved = validate(parsed, today).item;
  expect(saved).toMatchObject({
    name: "样品",
    currentPrice: 31500,
    purchasePrice: 32000,
  });
  const sale = validate(
    edit(startDraft(today, saved), {
      status: "sold",
      refund: "120",
      end: "2026-01-05",
    }),
    today,
  );
  expect(sale.errors).toEqual({});
  expect(cost(sale.item, today)).toEqual({ days: 4, daily: 5000, net: 20000 });
  const active = validate(
    edit(startDraft(today, sale.item), { status: "active" }),
    today,
  ).item;
  expect(active).not.toHaveProperty("resalePrice");
  expect(active).not.toHaveProperty("soldDate");
  expect(validate({ ...d, paid: "1.005" }, today).errors.paid).toBeTruthy();
  expect(validate({ ...d, paid: "0" }, today).errors).toEqual({});
});
it("serializes concurrent submissions for the same identity", async () => {
  const db = new Library("double");
  await db.initialize();
  const result = await Promise.allSettled([
    commit(db, undefined, item),
    commit(db, undefined, item),
  ]);
  expect(result.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect(await db.items.count()).toBe(1);
  await db.delete();
});

const url = "https://item.jd.com/second";
const product = {
  status: "success",
  priceCurrency: "CNY",
  sourceUrl: url,
  title: "乙商品",
  imageUrl: "https://item.jd.com/photo",
  currentPrice: 76500,
  channel: "京东",
} as const;
it("retains metadata on retry, stop and 403 but evicts it on replacement", () => {
  const loaded = recognize(
    recognize(startDraft("2026-01-01"), 1, url),
    1,
    url,
    product,
  );
  const retry = recognize(edit(loaded, { paid: "25" }), 2, url);
  for (const d of [
    retry,
    recognize(retry, 2, url, {
      sourceUrl: url,
      channel: "京东",
      status: "partial_blocked",
      reason: "blocked",
      message: "403",
    }),
  ]) {
    expect(d).toMatchObject({
      name: "乙商品",
      current: "765.00",
      image: product.imageUrl,
      stamp: loaded.stamp,
      paid: "25",
    });
  }
  expect(recognize(retry, 3, "https://jd.com/other")).toMatchObject({
    name: "",
    current: "",
    image: "",
    stamp: undefined,
    paid: "25",
  });
});
it("keeps a different source pending until explicitly accepted", () => {
  const before = { ...item, sourceUrl: "https://item.jd.com/first" };
  const d = recognize(
    recognize(startDraft("2026-01-01", before), 1, url),
    1,
    url,
    product,
  );
  expect(validate(d, "2026-01-01").item).toMatchObject({
    sourceUrl: before.sourceUrl,
    currentPrice: undefined,
    currentPriceUpdatedAt: undefined,
    imageDataUrl: undefined,
  });
  const old = startDraft("2026-01-01", {
    ...before,
    currentPrice: 150,
    currentPriceUpdatedAt: 1,
    imageDataUrl: "https://jd.com/old",
  });
  const adopted = adoptSource(
    recognize(recognize(old, 1, url), 1, url, product),
  );
  expect(adopted).toMatchObject({
    url,
    current: "765.00",
    image: product.imageUrl,
  });
  expect(adopted.stamp).toBeGreaterThan(1);
  const typed = edit(old, { url });
  expect(typed).toMatchObject({
    current: "1.50",
    stamp: 1,
    image: "https://jd.com/old",
  });
  expect(validate(typed, "2026-01-01").item).toMatchObject({
    sourceUrl: url,
    currentPrice: undefined,
    currentPriceUpdatedAt: undefined,
    imageDataUrl: undefined,
  });
});

it("replaces auto fields when editing an unlinked item and preserves deliberate clears on retry", () => {
  const draft = startDraft("2026-01-01", item);
  const loaded = recognize(recognize(draft, 1, url), 1, url, product);
  expect(recognize(loaded, 2, "https://jd.com/b")).toMatchObject({
    url: "https://jd.com/b",
    current: "",
    image: "",
    stamp: undefined,
  });
  const cleared = edit(loaded, { current: "", stamp: undefined, image: "" });
  expect(recognize(recognize(cleared, 2, url), 2, url, product)).toMatchObject({
    current: "",
    image: "",
    stamp: undefined,
  });
});
it("pins new drafts to the opening base and rejects them if a restore changes the base", async () => {
  const db = new Library(crypto.randomUUID());
  const today = "2026-12-25";
  try {
    await db.initialize();
    const backup = JSON.parse(await db.exportBackup());
    backup.settings.baseCurrency = "USD";
    await db.importBackup(JSON.stringify(backup));
    const draft = startDraft(
      today,
      undefined,
      "other",
      "durable",
      (await db.preferences()).baseCurrency,
    );
    const row = validate(
      { ...draft, name: "合成样本", paid: "20" },
      today,
    ).item;
    expect(row).toMatchObject({
      currency: "USD",
      baseCurrency: "USD",
      fxRateToBase: "1",
      purchasePrice: 2000,
    });
    await commit(db, undefined, row);
    const locked = { ...row, currency: "EUR" as const, fxRateToBase: "1.05" };
    expect(validate(startDraft(today, locked), today).item).toMatchObject({
      currency: "EUR",
      fxRateToBase: "1.05",
      baseCurrency: "USD",
    });
    backup.settings.baseCurrency = "CNY";
    await db.importBackup(JSON.stringify(backup));
    await expect(commit(db, undefined, row)).rejects.toThrow();
    expect(await db.items.count()).toBe(0);
  } finally {
    await db.delete();
  }
});
it("reads whole yen on a restored JPY base and preserves separate resale units", () => {
  const today = "2026-12-25";
  const draft = startDraft(today, undefined, "other", "durable", "JPY");
  const fresh = validate(
    { ...draft, name: "合成", paid: "20", current: "19" },
    today,
  );
  expect(fresh.item).toMatchObject({
    currency: "JPY",
    purchasePrice: 20,
    currentPrice: 19,
  });
  expect(
    validate({ ...draft, name: "合成", paid: "20.50" }, today).errors.paid,
  ).toBeTruthy();
  const row = {
    ...item,
    currency: "JPY" as const,
    purchasePrice: 10000,
    fxRateToBase: "0.048",
    status: "sold" as const,
    resaleCurrency: "CNY" as const,
    resalePrice: 32050,
    soldDate: today,
  };
  const edited = startDraft(today, row);
  expect(edited).toMatchObject({ paid: "10000", refund: "320.50" });
  expect(validate(edited, today).item).toMatchObject({
    purchasePrice: 10000,
    resalePrice: 32050,
    fxRateToBase: "0.048",
  });
});

it("distinguishes shared cash fields from retained item-only drafts", () => {
  const draft = edit(startDraft("2026-02-01"), {
    paid: "6",
    date: "2026-01-05",
    tags: ["交通"],
    ownerId: "partner",
    note: "备注",
  });
  expect(hasItemContent(draft)).toBe(false);
  const instant = edit(draft, { kind: "instant" });
  expect(hasItemContent(instant)).toBe(false);
  expect(hasItemContent(edit(instant, { time: "11:23" }))).toBe(true);
  for (const status of ["sold", "retired", "finished"] as const) {
    const settled = edit(draft, {
      kind: status === "finished" ? "consumable" : "durable",
      status,
    });
    expect(hasItemContent(edit(settled, { kind: "instant" }))).toBe(true);
  }
  const cached = edit(edit(draft, { status: "sold" }), { kind: "instant" });
  expect(
    hasItemContent(
      edit(edit(cached, { kind: "durable" }), { status: "active" }),
    ),
  ).toBe(false);
  for (const field of [
    "quantity",
    "from",
    "refund",
    "refundRate",
    "url",
    "image",
    "name",
    "share",
    "current",
  ]) {
    expect(hasItemContent(edit(instant, { [field]: "1" })), field).toBe(true);
  }
});

it("changes a new purchase unit without reusing imported amounts or losing manual edits", () => {
  const today = "2026-01-02";
  const draft = startDraft(today);
  const imported = {
    ...draft,
    name: "合成",
    paid: "5.00",
    current: "8.00",
    stamp: 1,
    scan: {
      fields: { paid: "5.00" },
      applied: ["paid" as const],
      orderTotalCents: 500,
      payment: false,
      suggestedTags: [],
      imageLabels: [],
      modelHints: [],
      truncated: false,
      photo: false,
    },
  };
  const switched = selectCurrency(imported, "JPY");
  expect(switched.paid).toBe("");
  expect(switched.current).toBe("");
  expect(switched.scan?.fields.paid).toBeUndefined();
  expect(switched.scan?.orderTotalCents).toBeUndefined();
  expect(validate(switched, today).errors.currency).toBeTruthy();
  const manual = selectCurrency(
    edit(imported, { paid: "20", current: "19" }),
    "USD",
  );
  expect(manual).toMatchObject({ paid: "20", current: "19" });
  const quote = { purchase: "7" };
  const saved = validate(manual, today, quote);
  expect(saved.item).toMatchObject({
    currency: "USD",
    baseCurrency: "CNY",
    fxRateToBase: "7",
    purchasePrice: 2000,
  });
  expect(
    validate({ ...manual, paid: "90071992547409" }, today, quote).errors.paid,
  ).toBeTruthy();
  const locked = startDraft(today, saved.item);
  expect(selectCurrency(locked, "GBP")).toBe(locked);
});

const sold = {
  ...item,
  status: "sold" as const,
  soldDate: "2024-03-09",
  currency: "USD" as const,
  purchasePrice: 10000,
  fxRateToBase: "8",
  resaleCurrency: "USD" as const,
  resalePrice: 4001,
  resaleFxRateToBase: 7,
};
it.each([
  ["8", 7, "11000000000000.00", true],
  ["8", 7, "12000000000000.00", true],
  ["7", 8, "11000000000000.00", true],
  ["7", 8, "12000000000000.00", false],
] as const)(
  "checks purchase %s and sale %s independently for %s",
  (fxRateToBase, resaleFxRateToBase, refund, safe) => {
    const draft = startDraft(sold.soldDate, {
      ...sold,
      fxRateToBase,
      resaleFxRateToBase,
    });
    const result = validate(edit(draft, { refund }), sold.soldDate);
    expect(result.preview).toBe(safe);
    expect(!!result.errors.refund).toBe(!safe);
  },
);
it("requires a valid independent sale rate after clearing a third-currency refund", () => {
  const today = sold.soldDate;
  const base = {
    ...sold,
    currency: "JPY" as const,
    fxRateToBase: "0.048",
    resaleFxRateToBase: 7.125,
  };
  const cleared = validate(
    edit(startDraft(today, base), { unknown: true }),
    today,
  ).item;
  expect(cleared).toMatchObject({
    resalePrice: undefined,
    resaleFxRateToBase: undefined,
    resaleCurrency: "USD",
  });
  const restore = edit(startDraft(today, cleared), {
    unknown: false,
    refund: "50",
  });
  expect(validate(restore, today).preview).toBe(false);
  for (const refundRate of ["", "0", "-1", "1e2", "7.123456789123456789"]) {
    const bad = validate(edit(restore, { refundRate }), today);
    expect(bad.errors.refundRate).toBeTruthy();
    expect(bad.preview).toBe(false);
  }
  const fixed = validate(edit(restore, { refundRate: "7.1250" }), today);
  expect(fixed.errors).toEqual({});
  expect(fixed.preview).toBe(true);
  expect(cost(fixed.item, today).net).toBe(12375);
  expect(fixed.item).toMatchObject({
    resalePrice: 5000,
    resaleFxRateToBase: 7.125,
  });
});
it("clears purchase linkage on a gift and uses the receiving pot only in its selected currency", () => {
  const d = startDraft("2026-01-01", { ...item, potBalanceId: "payer" });
  const gift = edit(d, { gift: true });
  expect(gift.potBalanceId).toBeUndefined();
  expect(validate(gift, "2026-01-01").item.potBalanceId).toBeUndefined();
  const sold = edit(d, {
    status: "sold",
    end: "2026-01-01",
    refund: "8",
    resalePotId: "pocket",
  });
  expect(validate(sold, "2026-01-01").item).toMatchObject({
    resalePotId: "pocket",
    potBalanceId: "payer",
  });
  expect(edit(sold, { resaleCurrency: "JPY" }).resalePotId).toBeUndefined();
  expect(
    validate(edit(sold, { unknown: true }), "2026-01-01").item,
  ).not.toHaveProperty("resalePotId", "pocket");
});
