import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import { library } from "../src/data/library";
import {
  cancelChargeShare,
  openingCost,
  reverseCharge,
  scanDue,
  withFixedCosts,
} from "../src/data/posting";
import { changeCard } from "../src/data/walletManage";
import { shanghaiDate } from "../src/domain/civil";
import {
  changeRenewal,
  chargePaidDate,
  chargeRuleIdFromPeriodKey,
  chargeSchema,
  hasPaidChargeHistory,
  isChargeDeleted,
  isPaidChargePosting,
  isPeriodPaid,
  isPlanLinkable,
  periodKey,
  reminders,
  retireCharge,
  type RecurringChargeRecord,
} from "../src/domain/recurring";
import { automaticId } from "../src/domain/settlement";
import { startupSummary } from "../src/domain/startupSummary";
import { paymentSlots } from "../src/components/AccountPicker";
import type { Snapshot } from "../src/pages/Home";
import {
  archivedPlans,
  Changed,
  deletePlan,
  endPlan,
  nextPeriod,
  plans,
  previewDeletePlan,
  previewEndPlan,
  recordOne,
  restorePlan,
  writePlan,
} from "../src/pages/pay/tickets";

const today = shanghaiDate(Date.now());

function makeRule(
  overrides: Partial<RecurringChargeRecord> = {},
): RecurringChargeRecord {
  return {
    id: "plan-1",
    name: "会员",
    ownerId: "self",
    firstDue: today,
    active: true,
    autoPost: true,
    currency: "CNY",
    amountMinor: 2400,
    shareBps: 10000,
    unit: "month",
    skip: [],
    remindDays: 3,
    ...overrides,
  };
}

async function readSnapshot(): Promise<Snapshot> {
  return {
    holdings: [],
    cache: await library.fxCache.toArray(),
    charges: await library.charges.toArray(),
    postings: await library.postings
      .filter((p) => p.kind === "charge")
      .toArray(),
    flows: await library.cashFlows.toArray(),
    items: await library.items.toArray(),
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

async function seedDebitWallet(balanceCents = 500000) {
  await library.accounts.add({
    id: "card-1",
    name: "储蓄卡",
    type: "debit",
    last4: "0001",
    themeToken: "metal",
    order: 0,
    archived: false,
    isDefault: true,
  });
  await library.pots.add({
    id: "pot-1",
    accountId: "card-1",
    isPrimary: true,
    order: 0,
    name: "日常",
    interestMode: "none",
    defaultApyBps: 0,
  });
  await library.potBalances.add({
    id: "slot-1",
    potId: "pot-1",
    currency: "CNY",
    balanceCents,
    updatedAt: 1,
  });
}

afterEach(async () => {
  await library.delete({ disableAutoOpen: false });
});

describe("DEA-1143 recurring plan lifecycle and 1142 paid-history contract", () => {
  it("hard-deletes unpaid and skipped-only plans without leaving orphan postings", async () => {
    await library.initialize();
    const skippedOnly = makeRule({
      id: "skip-only",
      name: "误建会员",
      firstDue: today,
      skip: [today],
    });
    const customDays = makeRule({
      id: "custom-14d",
      name: "自定义补给",
      unit: "days",
      step: 14,
      firstDue: "2027-02-01",
    });
    await library.charges.bulkAdd([skippedOnly, customDays]);
    await scanDue(library, today);
    expect(await library.postings.count()).toBe(1);
    expect(
      hasPaidChargeHistory(
        skippedOnly.id,
        await library.postings.toArray(),
        await library.cashFlows.toArray(),
      ),
    ).toBe(false);

    expect(await deletePlan(skippedOnly, today, false)).toBe("deleted");
    expect(await deletePlan(customDays, today, false)).toBe("deleted");
    expect(await library.charges.count()).toBe(0);
    expect(await library.postings.count()).toBe(0);
    expect(await library.cashFlows.count()).toBe(0);

    const backup = await library.exportBackup(true);
    await library.importBackup(backup);
    expect(await library.charges.count()).toBe(0);
  });

  it("archives plans with paid history, preserves cash/wallet/amortization, stops future charges, and supports per-period reversal", async () => {
    await library.initialize();
    await seedDebitWallet(100000);
    const rule = makeRule({
      id: "rent-paid",
      name: "房租",
      firstDue: today,
      amountMinor: 30000,
      potBalanceId: "slot-1",
    });
    await writePlan(rule, undefined, today);
    await scanDue(library, today);
    expect((await library.potBalances.get("slot-1"))?.balanceCents).toBe(70000);
    expect(await library.cashFlows.count()).toBe(1);

    const beforeCost = await openingCost(library, today);
    expect(beforeCost).toBeGreaterThan(0);

    const preview = previewDeletePlan(await readSnapshot(), rule, today);
    expect(preview.hasHistory).toBe(true);
    expect(preview.mode).toBe("archive");
    expect(preview.paidCount).toBe(1);

    expect(await deletePlan(rule, today, true)).toBe("archived");

    const stored = (await library.charges.get(rule.id))!;
    expect(stored.deletedAt).toBe(today);
    expect(stored.active).toBe(false);
    expect(stored.autoPost).toBe(false);
    expect(stored.remindDays).toBeUndefined();
    expect(stored.potBalanceId).toBeUndefined();
    expect(isPlanLinkable(stored)).toBe(false);

    const snap = await readSnapshot();
    expect(plans(snap, today)).toHaveLength(0);
    expect(archivedPlans(snap, today)).toHaveLength(1);

    // Cash flow, wallet balance, and daily amortization are preserved unchanged.
    expect(await library.cashFlows.count()).toBe(1);
    expect((await library.potBalances.get("slot-1"))?.balanceCents).toBe(70000);
    expect(await openingCost(library, today)).toBe(beforeCost);

    // Crossing future due dates creates zero reminders and zero postings.
    expect(reminders([stored], "2027-01-30")).toEqual([]);
    const nextScan = await scanDue(library, "2027-03-15");
    expect(nextScan.added).toBe(0);
    expect(nextScan.chargeKeys).toEqual([]);
    expect(await library.cashFlows.count()).toBe(1);
    expect((await library.potBalances.get("slot-1"))?.balanceCents).toBe(70000);

    // Cannot resume, edit, or restore skips on an archived plan.
    expect(() => changeRenewal(stored, true, today)).toThrow();
    await expect(
      writePlan({ ...stored, name: "改名" }, stored, today),
    ).rejects.toBeInstanceOf(Changed);
    await expect(
      restorePlan(stored, today, today, "manual"),
    ).rejects.toBeInstanceOf(Changed);

    // Per-period reversal and share cancellation still work independently.
    const key = periodKey("charge", rule.id, today);
    expect(await reverseCharge(library, key)).toBe(true);
    const reversedPosting = await library.postings.get(key);
    expect(reversedPosting?.kind).toBe("charge");
    if (reversedPosting?.kind === "charge") {
      expect(await cancelChargeShare(library, reversedPosting)).toBe(true);
    }
    expect(await openingCost(library, today)).toBe(0);

    // Archiving the wallet card is not blocked by the deleted plan once balance is 0.
    await library.potBalances.update("slot-1", { balanceCents: 0 });
    const card = (await library.accounts.get("card-1"))!;
    await expect(
      changeCard(library, card, { archived: true }),
    ).resolves.toBeUndefined();

    // Full v9 backup & restore round-trip stays consistent.
    const backup = await library.exportBackup(true);
    await library.importBackup(backup);
    expect((await library.charges.get(rule.id))?.deletedAt).toBe(today);
  });

  it("preserves prepaid periods whose service has not started yet and amortizes them once service begins", async () => {
    await library.initialize();
    await seedDebitWallet(500000);
    const futureStart = "2027-01-01";
    const futureEnd = "2027-02-01";
    const rule = makeRule({
      id: "prepaid-rent",
      name: "房租",
      firstDue: futureStart,
      amountMinor: 310000,
      autoPost: true,
      remindDays: 3,
      potBalanceId: "slot-1",
    });
    await library.charges.add(rule);

    // Simulate a prepaid period for 2027-01-01..2027-02-01 recorded before service starts.
    const key = periodKey("charge", rule.id, futureStart);
    await library.postings.add({
      kind: "charge",
      periodKey: key,
      sourceId: rule.id,
      date: futureStart,
      end: futureEnd,
      skipped: false,
      currency: "CNY",
      amountMinor: 310000,
      shareBps: 10000,
      amount: 310000,
      fx: {
        baseCurrency: "CNY",
        fxRateToBase: "1",
        source: "同币",
        date: "2026-12-25",
        manual: false,
      },
    });
    await library.addPostedFlows([
      {
        id: automaticId(key),
        periodKey: key,
        direction: "living",
        category: "recurring",
        date: futureStart,
        ownerId: "self",
        potBalanceId: "slot-1",
        tags: [],
        note: "房租 · 提前付款",
        amountCents: 310000,
        shareBps: 10000,
        currency: "CNY",
        baseCurrency: "CNY",
        fxRateToBase: "1",
      },
    ]);

    expect((await library.potBalances.get("slot-1"))?.balanceCents).toBe(
      190000,
    );

    const beforeToday = "2026-12-25";
    const preview = previewDeletePlan(
      await readSnapshot(),
      rule,
      beforeToday,
    );
    expect(preview.hasHistory).toBe(true);
    expect(preview.prepaidDates).toEqual([futureStart]);

    // Retire via domain function (or deletePlan when today === beforeToday).
    await library.charges.put(retireCharge(rule, beforeToday));
    const archived = (await library.charges.get(rule.id))!;

    // Before service starts: no reminders, no daily cost yet.
    expect(
      reminders([archived], "2026-12-29", await library.postings.toArray()),
    ).toEqual([]);
    expect(await openingCost(library, "2026-12-29")).toBe(0);

    // Crossing Jan 1 (service start): no duplicate post, daily amortization = 310000 / 31 = 10000.
    const janScan = await scanDue(library, "2027-01-01");
    expect(janScan.added).toBe(0);
    expect(janScan.chargeKeys).toEqual([]);
    expect((await library.potBalances.get("slot-1"))?.balanceCents).toBe(
      190000,
    );
    expect(await openingCost(library, "2027-01-15")).toBe(10000);
    const janSummary = startupSummary(
      { asOfDate: "2027-01-15", baseCurrency: "CNY", ownerScope: "all" },
      {
        items: [],
        flows: await library.cashFlows.toArray(),
        charges: await library.charges.toArray(),
        postings: await library.postings.toArray(),
      },
    );
    expect(janSummary.buckets.fixed.state).toBe("ready");
    expect(janSummary.buckets.fixed.rawMinor).toBe(10000);

    // Crossing Feb 1 (next nominal due date): no renewal, no reminder, no pending gap.
    expect(reminders([archived], "2027-01-30")).toEqual([]);
    const febScan = await scanDue(library, "2027-02-01");
    expect(febScan.added).toBe(0);
    expect(await openingCost(library, "2027-02-01")).toBe(0);
    expect((await library.potBalances.get("slot-1"))?.balanceCents).toBe(
      190000,
    );
  });

  it("isolates same-name multiple plans across delete, archive, pause, and end-date operations", async () => {
    await library.initialize();
    const vipPaid = makeRule({
      id: "vip-a",
      name: "会员",
      firstDue: today,
      amountMinor: 2400,
      autoPost: true,
    });
    const vipOther = makeRule({
      id: "vip-b",
      name: "会员",
      firstDue: "2027-01-03",
      amountMinor: 9800,
      unit: "quarter",
      autoPost: true,
      remindDays: 3,
    });
    await library.charges.bulkAdd([vipPaid, vipOther]);
    await scanDue(library, today);

    // Delete paid vip-a -> archived; same-name vip-b must remain completely untouched.
    expect(await deletePlan(vipPaid, today, true)).toBe("archived");
    const snap1 = await readSnapshot();
    expect(plans(snap1, today).map((r) => r.rule.id)).toEqual(["vip-b"]);
    expect(archivedPlans(snap1, today).map((r) => r.rule.id)).toEqual([
      "vip-a",
    ]);
    expect(reminders(snap1.charges, "2027-01-01")).toHaveLength(1);
    expect(reminders(snap1.charges, "2027-01-01")[0].id).toBe("vip-b");

    // Set endInclusive on vip-b to its firstDue -> keeps Jan 3, stops Apr 3.
    const endPreview = previewEndPlan(vipOther, "2027-01-03", [], today);
    expect(endPreview.valid).toBe(true);
    if (endPreview.valid) {
      expect(endPreview.nextAfterChange?.date).toBe("2027-01-03");
      expect(endPreview.firstStopped).toBe("2027-04-03");
    }
    await endPlan(vipOther, "2027-01-03", today);
    const updatedB = (await library.charges.get("vip-b"))!;
    expect(updatedB.endInclusive).toBe("2027-01-03");

    // Delete unpaid vip-b -> hard deleted; vip-a archived history and cashFlow remain intact.
    expect(await deletePlan(updatedB, today, false)).toBe("deleted");
    expect(await library.charges.get("vip-b")).toBeUndefined();
    expect((await library.charges.get("vip-a"))?.deletedAt).toBe(today);
    expect(await library.cashFlows.count()).toBe(1);
  });

  it("handles paused plan deletion, end-date validation, TOCTOU protection, and periodKey parsing", async () => {
    await library.initialize();
    const pausedNoHistory = changeRenewal(
      makeRule({ id: "paused-empty", name: "暂停空计划", autoPost: false }),
      false,
      today,
    );
    const racePlan = makeRule({
      id: "race-plan",
      name: "并发计划",
      autoPost: false,
    });
    await library.charges.bulkAdd([pausedNoHistory, racePlan]);

    // Paused plan without history hard-deletes cleanly.
    expect(await deletePlan(pausedNoHistory, today, false)).toBe("deleted");
    expect(await library.charges.get("paused-empty")).toBeUndefined();

    // End date before firstDue is rejected by previewEndPlan and endPlan.
    const badEnd = previewEndPlan(racePlan, "2020-01-01", [], today);
    expect(badEnd.valid).toBe(false);
    await expect(endPlan(racePlan, "2020-01-01", today)).rejects.toThrow();

    // TOCTOU: if a period is paid after delete preview saw no history, deletePlan(expectedHasHistory=false) rejects!
    const next = nextPeriod(racePlan, today, [])!;
    await recordOne(racePlan, next, today, "CNY", "");
    await expect(deletePlan(racePlan, today, false)).rejects.toBeInstanceOf(
      Changed,
    );
    expect(await library.charges.get("race-plan")).toBeDefined();

    // Re-checking with expectedHasHistory=true archives safely.
    expect(await deletePlan(racePlan, today, true)).toBe("archived");
    expect((await library.charges.get("race-plan"))?.deletedAt).toBe(today);

    // Contract helper: chargeRuleIdFromPeriodKey supports charge & reversal keys, ignores unrelated keys.
    const chargeKey = periodKey("charge", "abc", "2026-04-08");
    const reversalKey = periodKey("reversal", chargeKey);
    expect(chargeRuleIdFromPeriodKey(chargeKey)).toBe("abc");
    expect(chargeRuleIdFromPeriodKey(reversalKey)).toBe("abc");
    expect(chargeRuleIdFromPeriodKey(periodKey("salary", "jan"))).toBeUndefined();
    expect(chargeRuleIdFromPeriodKey("fee")).toBeUndefined();
    expect(chargeRuleIdFromPeriodKey(undefined)).toBeUndefined();

    // Fixed costs helper still computes without gaps for archived rules.
    expect(
      withFixedCosts(
        0,
        await library.postings.toArray(),
        await library.cashFlows.toArray(),
        today,
        "",
        "",
        await library.charges.toArray(),
      ),
    ).toBeGreaterThan(0);
  });

  it("covers all schema invariants and 1142 shared helper branches", () => {
    const active = makeRule({
      id: "r-cov",
      firstDue: "2026-12-27",
      remindDays: 3,
    });
    const pausedAndResumed = changeRenewal(
      changeRenewal(active, false, "2026-12-20"),
      true,
      "2026-12-22",
    );
    const retired = retireCharge(pausedAndResumed, "2026-12-25");
    expect(isChargeDeleted(active)).toBe(false);
    expect(isChargeDeleted(retired)).toBe(true);
    expect(isPlanLinkable(active)).toBe(true);
    expect(isPlanLinkable(changeRenewal(active, false, "2026-12-20"))).toBe(
      false,
    );
    expect(isPlanLinkable(retired)).toBe(false);
    expect(retireCharge(retired, "2026-12-26")).toBe(retired);

    // deletedAt requires active=false, autoPost=false, remindDays=undefined.
    expect(
      chargeSchema.safeParse({ ...retired, active: true }).success,
    ).toBe(false);
    expect(
      chargeSchema.safeParse({ ...retired, autoPost: true }).success,
    ).toBe(false);
    expect(
      chargeSchema.safeParse({ ...retired, remindDays: 2 }).success,
    ).toBe(false);

    // chargePaidDate & isPaidChargePosting & isPeriodPaid & reminders(postings)
    const key = periodKey("charge", active.id, "2026-12-27");
    const paidPosting = {
      kind: "charge" as const,
      periodKey: key,
      sourceId: active.id,
      date: "2026-12-27",
      end: "2027-01-27",
      skipped: false,
      currency: "CNY" as const,
      amountMinor: 2400,
      shareBps: 10000,
      amount: 2400,
      fx: {
        baseCurrency: "CNY" as const,
        fxRateToBase: "1",
        source: "同币",
        date: "2026-12-25",
        manual: false,
      },
    };
    const salaryPosting = {
      kind: "salary" as const,
      periodKey: periodKey("salary", "jan"),
      sourceId: "jan",
      date: "2026-12-25",
      amount: 10000,
    };
    expect(chargePaidDate(paidPosting)).toBe("2026-12-27");
    expect(
      chargePaidDate({ ...paidPosting, paidDate: "2026-12-24" }),
    ).toBe("2026-12-24");
    expect(isPaidChargePosting(paidPosting)).toBe(true);
    expect(isPaidChargePosting(paidPosting, active.id)).toBe(true);
    expect(isPaidChargePosting(paidPosting, "other")).toBe(false);
    expect(isPaidChargePosting(salaryPosting)).toBe(false);
    expect(isPeriodPaid([paidPosting], active.id, "2026-12-27")).toBe(true);
    expect(isPeriodPaid([paidPosting], active.id, "2027-01-27")).toBe(false);

    // reminders skips already-paid upcoming period when postings are passed, keeps unpaid ones.
    const unpaidPeer = makeRule({
      id: "r-unpaid",
      firstDue: "2026-12-27",
      remindDays: 3,
    });
    expect(
      reminders([active, unpaidPeer, retired], "2026-12-25", [paidPosting]).map(
        (r) => r.id,
      ),
    ).toEqual(["r-unpaid"]);

    // chargeRuleIdFromPeriodKey edge inputs
    expect(chargeRuleIdFromPeriodKey("{}")).toBeUndefined();
    expect(chargeRuleIdFromPeriodKey('["other","x"]')).toBeUndefined();

    // hasPaidChargeHistory via cashFlows (periodKey, auto: id fallback, non-living & unrelated)
    expect(
      hasPaidChargeHistory(active.id, [], [
        { id: "inc-1", direction: "income", periodKey: key },
      ]),
    ).toBe(false);
    expect(
      hasPaidChargeHistory(active.id, [], [
        { id: "live-1", direction: "living", periodKey: key },
      ]),
    ).toBe(true);
    expect(
      hasPaidChargeHistory(active.id, [], [
        { id: automaticId(key), direction: "living" },
      ]),
    ).toBe(true);
    expect(
      hasPaidChargeHistory(active.id, [], [
        { id: "manual-1", direction: "living" },
        {
          id: automaticId(periodKey("charge", "other", "2026-12-27")),
          direction: "living",
        },
      ]),
    ).toBe(false);
  });
});
