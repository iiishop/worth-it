import "fake-indexeddb/auto";
import { it, expect } from "vitest";
import { Library } from "../src/data/library";
import { item } from "./item";
import { startDraft, edit, recognize, commit } from "../src/pages/workflow";

it("rejects superseded link results and protects edits including intentional clearing", () => {
  let d = startDraft("2026-01-01");
  d = recognize(d, 1, "https://jd.com/a");
  d = recognize(d, 2, "https://jd.com/b");
  d = edit(d, { name: "自填", current: "", image: "local", paid: "29" });
  expect(
    recognize(d, 1, d.share, {
      status: "success",
      channel: "淘宝",
      title: "旧",
      currentPrice: 105,
    }),
  ).toBe(d);
  expect(
    recognize(d, 2, d.share, {
      status: "success",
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

import { validate } from "../src/pages/workflow";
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
