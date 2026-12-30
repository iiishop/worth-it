import "fake-indexeddb/auto";
import { it, expect, afterEach } from "vitest";
import { library } from "../src/data/library";
import { reverseCharge, scanDue } from "../src/data/posting";
import { shanghaiDate } from "../src/domain/civil";
import { automaticId } from "../src/domain/settlement";
import { periodKey } from "../src/domain/recurring";
import {
  nextPeriod,
  previewRestore,
  restorePlan,
  backfillRule,
  saveWithHistory,
  reprice,
  writePlan,
  Changed,
  recordOne,
  type Rule,
} from "../src/pages/pay/tickets";
import { paymentSlots } from "../src/components/AccountPicker";
import type { Snapshot } from "../src/pages/Home";
const today = shanghaiDate(Date.now());
const plan: Rule = {
  id: "r",
  name: "会员",
  ownerId: "self",
  firstDue: today,
  active: true,
  autoPost: false,
  currency: "USD",
  amountMinor: 2000,
  shareBps: 5000,
  unit: "month",
  skip: [],
};
afterEach(async () => {
  await library.delete({ disableAutoOpen: false });
});
it("confirms one FX period once and refuses to reverse a mismatched receipt", async () => {
  await library.initialize();
  await writePlan(plan, undefined, today);
  const next = nextPeriod(plan, today, [])!;
  const submit = () => recordOne(plan, next, today, "CNY", "7.20");
  const results = await Promise.allSettled([submit(), submit()]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const key = periodKey("charge", plan.id, today);
  const id = automaticId(key);
  expect(await library.postings.get(key)).toMatchObject({ amount: 7200 });
  expect((await library.charges.get(plan.id))?.autoPost).toBe(false);
  await library.cashFlows.update(id, { amountCents: 2001 });
  await expect(reverseCharge(library, key)).rejects.toThrow("请先核对");
  expect(await library.cashFlows.count()).toBe(1);
  await library.cashFlows.update(id, { amountCents: 2000, note: undefined });
  await reverseCharge(library, key);
  expect(
    await library.cashFlows.get(automaticId(periodKey("reversal", key))),
  ).toMatchObject({ note: "冲正 · 周期扣费" });
});
it("restores a skipped pending date and rejects a competing edit", async () => {
  await library.initialize();
  await writePlan(plan, undefined, today);
  const skip = { ...plan, skip: [today] };
  await writePlan(skip, plan, today, today);
  await scanDue(library, today);
  await expect(
    writePlan({ ...plan, autoPost: true }, plan, today),
  ).rejects.toBeInstanceOf(Changed);
  await writePlan(plan, skip, today, today);
  expect(await library.postings.count()).toBe(0);
  expect(nextPeriod(plan, today, [])?.date).toBe(today);
});

it("replaces prices only from the chosen date and preserves booked FX", async () => {
  await library.initialize();
  const schedule = {
    ...plan,
    firstDue: "2024-01-31",
    prices: [{ from: "2024-02-29", amountMinor: 3000 }],
  };
  await writePlan(schedule, undefined, today);
  const key = await recordOne(
    schedule,
    nextPeriod(schedule, today, [])!,
    today,
    "CNY",
    "7.20",
  );
  const receipt = await library.postings.get(key);
  const updated = reprice(schedule, "2024-03-31", 6000);
  await writePlan(updated, schedule, today, undefined, "2024-03-31");
  expect((await library.charges.get(plan.id))?.prices).toEqual([
    ...schedule.prices,
    { from: "2024-03-31", amountMinor: 6000 },
  ]);
  expect(await library.postings.get(key)).toEqual(receipt);
  await expect(
    writePlan(
      reprice(updated, schedule.firstDue, 9000),
      updated,
      today,
      undefined,
      schedule.firstDue,
    ),
  ).rejects.toBeInstanceOf(Changed);
});
it("posts just selected past dates, keeping monthly anchors and subsequent scans idempotent", async () => {
  await library.initialize();
  const base = {
    ...plan,
    firstDue: "2024-01-31",
    currency: "CNY" as const,
    autoPost: true,
  };
  const selected = ["2024-02-29", "2024-04-30"];
  const rule = backfillRule(base, today, selected);
  expect(await saveWithHistory(rule, today, "CNY")).toEqual(
    selected.map((d) => periodKey("charge", plan.id, d)),
  );
  expect((await library.postings.toArray()).map((r) => r.date)).toEqual(
    selected,
  );
  await scanDue(library, today);
  expect(
    (await library.postings.toArray())
      .filter((p) => p.date < today)
      .map((r) => r.date),
  ).toEqual(selected);
});

async function snapshot(): Promise<Snapshot> {
  return {
    holdings: [],
    cache: await library.fxCache.toArray(),
    charges: await library.charges.toArray(),
    postings: await library.postings
      .filter((p) => p.kind === "charge")
      .toArray(),
    flows: await library.cashFlows.toArray(),
    items: [],
    owners: await library.listOwners(),
    categories: await library.categories.toArray(),
    settings: await library.preferences(),
    slots: paymentSlots(
      await library.accounts.toArray(),
      await library.pots.toArray(),
      await library.potBalances.toArray(),
    ),
  };
}

it("matches previewRestore outcomes with actual scanDue settlement across FX, pause, wallet and manual rules", async () => {
  await library.initialize();
  const due = "2026-04-09";
  const scanDay = "2026-04-10";
  const usdRule: Rule = {
    ...plan,
    id: "usd-auto",
    name: "房租",
    firstDue: due,
    autoPost: true,
    currency: "USD",
    amountMinor: 120000,
    shareBps: 10000,
    skip: [due],
  };
  await library.charges.put(usdRule);

  // 1. No FX quote at all -> needs_fx, and scanDue posts nothing after restore.
  expect(previewRestore(await snapshot(), usdRule, due, scanDay)).toBe(
    "needs_fx",
  );

  // 2. FX quote dated AFTER due date (2026-04-10 > 2026-04-09) -> still needs_fx.
  await library.fxCache.put({
    currency: "USD",
    baseCurrency: "CNY",
    date: "2026-04-10",
    checkedOn: "2026-04-10",
    rateToBase: "7",
  });
  expect(previewRestore(await snapshot(), usdRule, due, scanDay)).toBe(
    "needs_fx",
  );
  await library.charges.put({ ...usdRule, skip: [] });
  expect((await scanDue(library, scanDay)).chargeKeys).toEqual([]);
  expect(await library.cashFlows.count()).toBe(0);

  // 3. FX quote on/before due date (2026-04-09) -> auto_post, and scanDue posts 1.
  await library.charges.put(usdRule);
  await library.fxCache.put({
    currency: "USD",
    baseCurrency: "CNY",
    date: "2026-04-09",
    checkedOn: "2026-04-10",
    rateToBase: "7",
  });
  expect(previewRestore(await snapshot(), usdRule, due, scanDay)).toBe(
    "auto_post",
  );
  await library.charges.put({ ...usdRule, skip: [] });
  expect((await scanDue(library, scanDay)).chargeKeys).toEqual([
    periodKey("charge", usdRule.id, due),
  ]);
  expect(await library.cashFlows.count()).toBe(1);

  // 4. Period inside pause interval -> paused, even when FX exists.
  const pausedRule: Rule = {
    ...usdRule,
    id: "paused-overlap",
    pauses: [{ from: "2026-04-08", until: "2026-04-10" }],
  };
  await library.charges.put(pausedRule);
  expect(previewRestore(await snapshot(), pausedRule, due, scanDay)).toBe(
    "paused",
  );
  await library.charges.put({ ...pausedRule, skip: [] });
  expect((await scanDue(library, scanDay)).chargeKeys).toEqual([]);

  // 5. Plan paused AFTER due date -> due date is outside pause, WILL auto-post!
  const pausedLater: Rule = {
    ...usdRule,
    id: "paused-after",
    active: false,
    pauses: [{ from: "2026-04-10" }],
  };
  await library.charges.put(pausedLater);
  expect(previewRestore(await snapshot(), pausedLater, due, scanDay)).toBe(
    "auto_post",
  );
  await library.charges.put({ ...pausedLater, skip: [] });
  expect((await scanDue(library, scanDay)).chargeKeys).toEqual([
    periodKey("charge", pausedLater.id, due),
  ]);

  // 6. Debit wallet balance insufficient -> needs_balance, and scanDue declines.
  await library.accounts.add({
    id: "debit-card",
    name: "储蓄卡",
    type: "debit",
    last4: "0001",
    themeToken: "metal",
    order: 0,
    archived: false,
    isDefault: true,
  });
  await library.pots.add({
    id: "debit-pot",
    accountId: "debit-card",
    isPrimary: true,
    order: 0,
    name: "日常",
    interestMode: "none",
    defaultApyBps: 0,
  });
  await library.potBalances.add({
    id: "cny-low",
    potId: "debit-pot",
    currency: "CNY",
    balanceCents: 8000,
    updatedAt: 1,
  });
  const lowBalanceRule: Rule = {
    ...usdRule,
    id: "cny-auto-low",
    currency: "CNY",
    amountMinor: 120000,
    potBalanceId: "cny-low",
  };
  await library.charges.put(lowBalanceRule);
  expect(previewRestore(await snapshot(), lowBalanceRule, due, scanDay)).toBe(
    "needs_balance",
  );
  await library.charges.put({ ...lowBalanceRule, skip: [] });
  expect((await scanDue(library, scanDay)).chargeKeys).toEqual([]);

  // 7. Manual plan & future period -> manual / upcoming.
  const manualRule: Rule = {
    ...usdRule,
    id: "manual-due",
    autoPost: false,
  };
  await library.charges.put(manualRule);
  expect(previewRestore(await snapshot(), manualRule, due, scanDay)).toBe(
    "manual",
  );
  const futureRule: Rule = {
    ...usdRule,
    id: "future-auto",
    firstDue: "2026-04-15",
    skip: ["2026-04-15"],
  };
  await library.charges.put(futureRule);
  expect(
    previewRestore(await snapshot(), futureRule, "2026-04-15", scanDay),
  ).toBe("upcoming");
});

it("rejects restorePlan when balance or FX eligibility changes after confirmation opens", async () => {
  await library.initialize();
  await library.accounts.add({
    id: "card-guard",
    name: "储蓄卡",
    type: "debit",
    last4: "8888",
    themeToken: "metal",
    order: 0,
    archived: false,
    isDefault: true,
  });
  await library.pots.add({
    id: "pot-guard",
    accountId: "card-guard",
    isPrimary: true,
    order: 0,
    name: "日常",
    interestMode: "none",
    defaultApyBps: 0,
  });
  await library.potBalances.add({
    id: "slot-guard",
    potId: "pot-guard",
    currency: "CNY",
    balanceCents: 8000,
    updatedAt: 1,
  });
  const cnyRule: Rule = {
    ...plan,
    id: "cny-guard",
    name: "房租",
    firstDue: today,
    autoPost: true,
    currency: "CNY",
    amountMinor: 10000,
    shareBps: 10000,
    potBalanceId: "slot-guard",
    skip: [today],
  };
  await library.charges.put(cnyRule);

  // Direction 1: insufficient -> sufficient after dialog opens -> reject and keep skipped.
  expect(previewRestore(await snapshot(), cnyRule, today, today)).toBe(
    "needs_balance",
  );
  await library.potBalances.update("slot-guard", { balanceCents: 10000 });
  await expect(
    restorePlan(cnyRule, today, today, "needs_balance"),
  ).rejects.toBeInstanceOf(Changed);
  expect((await library.charges.get(cnyRule.id))?.skip).toEqual([today]);

  // Direction 2: sufficient -> insufficient after dialog opens -> reject and keep skipped.
  expect(previewRestore(await snapshot(), cnyRule, today, today)).toBe(
    "auto_post",
  );
  await library.potBalances.update("slot-guard", { balanceCents: 8000 });
  await expect(
    restorePlan(cnyRule, today, today, "auto_post"),
  ).rejects.toBeInstanceOf(Changed);
  expect((await library.charges.get(cnyRule.id))?.skip).toEqual([today]);

  // Matching live outcome commits cleanly.
  await restorePlan(cnyRule, today, today, "needs_balance");
  expect((await library.charges.get(cnyRule.id))?.skip).toEqual([]);

  // Direction 3: FX quote arrives after dialog opens -> reject stale needs_fx, then allow fresh auto_post.
  const usdRule: Rule = {
    ...plan,
    id: "usd-guard",
    name: "美元房租",
    firstDue: today,
    autoPost: true,
    currency: "USD",
    amountMinor: 10000,
    shareBps: 10000,
    skip: [today],
  };
  await library.charges.put(usdRule);
  expect(previewRestore(await snapshot(), usdRule, today, today)).toBe(
    "needs_fx",
  );
  await library.fxCache.put({
    currency: "USD",
    baseCurrency: "CNY",
    date: today,
    checkedOn: today,
    rateToBase: "7",
  });
  await expect(
    restorePlan(usdRule, today, today, "needs_fx"),
  ).rejects.toBeInstanceOf(Changed);
  expect((await library.charges.get(usdRule.id))?.skip).toEqual([today]);
  await restorePlan(usdRule, today, today, "auto_post");
  expect((await library.charges.get(usdRule.id))?.skip).toEqual([]);
});
