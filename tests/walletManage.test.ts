import "fake-indexeddb/auto";
import { it, expect, beforeEach, afterEach } from "vitest";
import { Library } from "../src/data/library";
import {
  changeCard,
  changePot,
  setRate,
  removePot,
} from "../src/data/walletManage";
import { item } from "./item";

const card = {
  id: "card",
  name: "星环",
  order: 0,
  isDefault: true,
  type: "credit",
  themeToken: "metal",
  archived: false,
} as const;
const pot = {
  id: "pot",
  accountId: card.id,
  name: "旅行",
  order: 1,
  defaultApyBps: 125,
  interestMode: "daily_compound",
  isPrimary: false,
} as const;
let db: Library;
beforeEach(async () => {
  db = new Library("manage");
  await db.initialize();
  await db.createAccount(card, "CNY", 0);
  await db.createPot(pot, "GBP", 0);
});
afterEach(() => db.delete());
it("keeps a single default, normalizes tied order and supports reversible archival", async () => {
  const other = { ...card, id: "two", isDefault: false };
  await db.createAccount(other, "CNY", 0);
  await changeCard(db, other, "default");
  await changeCard(db, (await db.accounts.get(other.id))!, "up");
  expect((await db.accounts.orderBy("order").first())?.id).toBe("two");
  await changeCard(db, (await db.accounts.get(other.id))!, { archived: true });
  expect(
    (await db.accounts.filter((a) => a.isDefault).toArray()).map((a) => a.id),
  ).toEqual(["card"]);
  await changeCard(db, (await db.accounts.get(other.id))!, { archived: false });
  expect(await db.accounts.filter((a) => a.isDefault).count()).toBe(1);
});
it("rejects sensitive edits, credit debt conversion and nonzero deletion atomically", async () => {
  await expect(
    changeCard(db, card, { name: "1234 5678 9012" }),
  ).rejects.toThrow();
  await expect(changeCard(db, card, { name: "CVV" })).rejects.toThrow();
  await db.addCurrency(pot.id, "USD", -1);
  await expect(changeCard(db, card, { type: "debit" })).rejects.toThrow();
  await expect(changeCard(db, card, { archived: true })).rejects.toThrow();
  await expect(removePot(db, pot)).rejects.toThrow();
  expect(await db.accounts.get(card.id)).toEqual(card);
  expect(await db.potBalances.count()).toBe(3);
});
it("rejects stale rate writes, distinguishes 0 from inheritance and reopens", async () => {
  const row = await db.addCurrency(pot.id, "JPY", 4);
  const writes = await Promise.allSettled([
    setRate(db, row, 0),
    setRate(db, row, 200),
  ]);
  expect(writes.map((w) => w.status)).toEqual(["fulfilled", "rejected"]);
  db.close();
  await db.open();
  const after = (await db.potBalances.get(row.id))!;
  expect(after.apyBpsOverride).toBe(0);
  await setRate(db, after);
  expect((await db.potBalances.get(row.id))?.apyBpsOverride).toBeUndefined();
});
it("protects primary, supports moving it, and removes only empty unreferenced pots", async () => {
  const main = (await db.pots.filter((p) => p.isPrimary).first())!;
  await expect(removePot(db, main)).rejects.toThrow();
  await changePot(
    db,
    pot,
    { name: "主", interestMode: "monthly_simple", defaultApyBps: 0 },
    true,
  );
  await expect(removePot(db, main)).rejects.toThrow();
  await removePot(db, (await db.pots.get(main.id))!);
  expect(await db.pots.count()).toBe(1);
  expect(await db.potBalances.count()).toBe(1);
});
it.each([
  "cashFlows",
  "items",
  "adjustments",
  "transfers",
  "charges",
  "profiles",
  "payRuns",
  "resale",
] as const)("retains zero balances referenced by %s", async (table) => {
  const slot = (await db.potBalances.where("potId").equals(pot.id).first())!;
  if (table === "resale")
    await db
      .table("items")
      .put({ ...item, status: "sold", resalePotId: pot.id });
  else
    await db
      .table(table)
      .put({
        id: "reference",
        ...(table === "transfers"
          ? { toId: slot.id }
          : { potBalanceId: slot.id }),
      });
  await expect(removePot(db, pot)).rejects.toThrow(/关联/);
  expect(await db.pots.get(pot.id)).toEqual(pot);
  expect(await db.potBalances.get(slot.id)).toEqual(slot);
});
