import "fake-indexeddb/auto";
import { it, expect, afterEach } from "vitest";
import { library } from "../src/data/library";
import { reverseCharge, scanDue } from "../src/data/posting";
import { shanghaiDate } from "../src/domain/civil";
import { automaticId } from "../src/domain/settlement";
import { periodKey } from "../src/domain/recurring";
import {
  nextPeriod,
  backfillRule,
  saveWithHistory,
  reprice,
  writePlan,
  Changed,
  recordOne,
  type Rule,
} from "../src/pages/pay/tickets";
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
