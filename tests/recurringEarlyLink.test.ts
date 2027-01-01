import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { Library } from "../src/data/library";
import {
  AlreadySettledError,
  cancelChargeShare,
  linkItemToChargePeriod,
  openingCost,
  reverseCharge,
  scanDue,
  settleChargePeriod,
  unlinkItemFromChargePeriod,
  withFixedCosts,
} from "../src/data/posting";
import { cashFlowSummary } from "../src/domain/cashflow";
import {
  chargePaidDate,
  chargeRuleIdFromPeriodKey,
  hasPaidChargeHistory,
  isPaidChargePosting,
  isPeriodPaid,
  isPlanLinkable,
  periodKey,
  postingSchema,
  reminders,
  type RecurringChargeRecord,
} from "../src/domain/recurring";
import { matchRecurringCandidates } from "../src/domain/recurringMatch";
import { resolveChargeAmounts } from "../src/components/RecurringLinkBar";
import { reconcile } from "../src/domain/settlement";
import { startupSummary } from "../src/domain/startupSummary";
import { itemSchema } from "../src/domain/model";
import { planBase } from "../src/services/exchange";

async function createDebitSlot(db: Library, balanceCents: number) {
  const slot = await db.createAccount(
    {
      id: "card-main",
      name: "储蓄卡",
      type: "debit",
      last4: "6688",
      themeToken: "metal",
      order: 0,
      archived: false,
      isDefault: true,
    },
    "CNY",
    balanceCents,
  );
  return slot.id;
}

const baseRent: RecurringChargeRecord = {
  id: "rent-main",
  name: "房租",
  ownerId: "self",
  categoryId: "home",
  tags: ["居住"],
  currency: "CNY",
  amountMinor: 200000,
  shareBps: 10000,
  firstDue: "2027-01-01",
  unit: "month",
  autoPost: true,
  active: true,
  skip: [],
  remindDays: 3,
};

describe("DEA-1142 & DEA-1143 shared paid-period contract", () => {
  it("identifies paid, early-paid future, reversed, and orphaned recurring history while excluding skip receipts", () => {
    const earlyKey = periodKey("charge", "rent", "2027-01-01");
    const earlyPosting = postingSchema.parse({
      kind: "charge",
      periodKey: earlyKey,
      sourceId: "rent",
      date: "2027-01-01",
      end: "2027-02-01",
      paidDate: "2026-12-25",
      skipped: false,
      currency: "CNY",
      amountMinor: 200000,
      shareBps: 10000,
      fx: {
        baseCurrency: "CNY",
        fxRateToBase: "1",
        source: "同币",
        date: "2026-12-25",
        manual: false,
      },
      amount: 200000,
    });
    const skippedPosting = postingSchema.parse({
      kind: "charge",
      periodKey: periodKey("charge", "gym", "2027-01-01"),
      sourceId: "gym",
      date: "2027-01-01",
      end: "2027-02-01",
      skipped: true,
      currency: "CNY",
      amountMinor: 5000,
      shareBps: 10000,
      amount: 0,
    });

    expect(chargePaidDate(earlyPosting)).toBe("2026-12-25");
    expect(isPaidChargePosting(earlyPosting, "rent")).toBe(true);
    expect(isPaidChargePosting(skippedPosting, "gym")).toBe(false);
    expect(isPeriodPaid([earlyPosting], "rent", "2027-01-01")).toBe(true);
    expect(isPeriodPaid([earlyPosting], "rent", "2027-02-01")).toBe(false);
    expect(hasPaidChargeHistory("rent", [earlyPosting])).toBe(true);
    expect(hasPaidChargeHistory("gym", [skippedPosting])).toBe(false);

    // Reversed posting still retains financial audit history.
    const reversedPosting = postingSchema.parse({
      ...earlyPosting,
      reversed: true,
    });
    expect(hasPaidChargeHistory("rent", [reversedPosting])).toBe(true);

    // Orphaned recurring cashflow or reversal cashflow still counts as paid history.
    const reverseKey = periodKey("reversal", earlyKey);
    expect(chargeRuleIdFromPeriodKey(earlyKey)).toBe("rent");
    expect(chargeRuleIdFromPeriodKey(reverseKey)).toBe("rent");
    expect(
      hasPaidChargeHistory("rent", [], [
        { direction: "living", periodKey: reverseKey },
      ]),
    ).toBe(true);

    // Archived / paused rules are excluded from linkable matching.
    expect(isPlanLinkable(baseRent)).toBe(true);
    expect(isPlanLinkable({ ...baseRent, active: false })).toBe(false);
    expect(
      isPlanLinkable({
        ...baseRent,
        archived: true,
      } as RecurringChargeRecord),
    ).toBe(false);
    expect(
      isPlanLinkable({
        ...baseRent,
        deletedAt: "2026-12-26",
      } as RecurringChargeRecord),
    ).toBe(false);
  });

  it("rejects skipped postings with paidDate and enforces fx.date <= paidDate", () => {
    expect(() =>
      postingSchema.parse({
        kind: "charge",
        periodKey: periodKey("charge", "r", "2027-01-01"),
        sourceId: "r",
        date: "2027-01-01",
        end: "2027-02-01",
        paidDate: "2026-12-25",
        skipped: true,
        currency: "CNY",
        amountMinor: 100,
        shareBps: 10000,
        amount: 0,
      }),
    ).toThrow();

    // Overdue payment: due 2026-12-01, paid 2026-12-10 with FX quoted 2026-12-10 -> VALID.
    const overdue = postingSchema.parse({
      kind: "charge",
      periodKey: periodKey("charge", "usd", "2026-12-01"),
      sourceId: "usd",
      date: "2026-12-01",
      end: "2027-01-01",
      paidDate: "2026-12-10",
      skipped: false,
      currency: "USD",
      amountMinor: 1000,
      shareBps: 10000,
      fx: {
        baseCurrency: "CNY",
        fxRateToBase: "7.2",
        source: "手动",
        date: "2026-12-10",
        manual: true,
      },
      amount: 7200,
    });
    expect(chargePaidDate(overdue)).toBe("2026-12-10");

    // FX date after paidDate -> INVALID.
    expect(() =>
      postingSchema.parse({
        ...overdue,
        paidDate: "2026-11-25",
      }),
    ).toThrow();
  });
});

describe("cross-year early payment, amortization, reminders, backup & rebase", () => {
  it("pays Jan 2027 rent on 2026-12-25 once, amortizes only in Jan 2027, suppresses reminder, and prevents auto-post on 2027-01-01", async () => {
    const db = new Library("early-rent-cross-year");
    await db.initialize();
    const slotId = await createDebitSlot(db, 1000000);
    const rent = { ...baseRent, potBalanceId: slotId };
    await db.charges.add(rent);

    // 1. Settle 2027-01-01 period early on 2026-12-25.
    const res = await settleChargePeriod(db, {
      rule: rent,
      periodDate: "2027-01-01",
      paidDate: "2026-12-25",
      today: "2026-12-25",
      baseCurrency: "CNY",
      amountMinor: 200000,
      potBalanceId: slotId,
    });
    expect(res.posting.date).toBe("2027-01-01");
    expect(res.posting.end).toBe("2027-02-01");
    expect(res.posting.paidDate).toBe("2026-12-25");
    expect(res.flow.date).toBe("2026-12-25");

    // Wallet deducted once: 10000 - 2000 = 8000.
    expect((await db.potBalances.get(slotId))?.balanceCents).toBe(800000);

    // Ledger dates: actual spending is in Dec 2026, not Jan 2027.
    const flowsDec = await db.cashFlows.toArray();
    expect(
      cashFlowSummary([], flowsDec, "2026-12-01", "2026-12-31").livingCents,
    ).toBe(200000);
    expect(
      cashFlowSummary([], flowsDec, "2027-01-01", "2027-01-31").livingCents,
    ).toBe(0);

    // On 2026-12-25: no premature amortization and NO unpaired gap!
    const decSummary = startupSummary(
      { asOfDate: "2026-12-25", ownerScope: "all", baseCurrency: "CNY" },
      {
        items: [],
        flows: flowsDec,
        charges: [rent],
        postings: await db.postings.toArray(),
      },
    );
    expect(decSummary.buckets.fixed.gaps).toEqual([]);
    expect(decSummary.buckets.fixed.displayMinor).toBe(0);
    expect(await openingCost(db, "2026-12-25")).toBe(0);

    // On 2026-12-30 (2 days before Jan 1): reminder suppressed!
    expect(
      reminders([rent], "2026-12-30", await db.postings.toArray()),
    ).toEqual([]);

    // 2. Reopen on 2027-01-01: scanDue must NOT post or debit again!
    const janScan = await scanDue(db, "2027-01-01");
    expect(janScan.added).toBe(0);
    expect(janScan.chargeKeys).toEqual([]);
    expect(janScan.pending).toEqual([]);
    expect((await db.potBalances.get(slotId))?.balanceCents).toBe(800000);
    expect(await db.cashFlows.count()).toBe(1);

    // On 2027-01-01: daily amortization activates for [2027-01-01, 2027-01-31].
    const janSummary = startupSummary(
      { asOfDate: "2027-01-01", ownerScope: "all", baseCurrency: "CNY" },
      {
        items: [],
        flows: await db.cashFlows.toArray(),
        charges: [rent],
        postings: await db.postings.toArray(),
      },
    );
    expect(janSummary.buckets.fixed.gaps).toEqual([]);
    expect(janSummary.buckets.fixed.displayMinor).toBe(
      Math.round(200000 / 31),
    );
    expect(janSummary.buckets.fixed.sources[0].interval).toEqual({
      from: "2027-01-01",
      to: "2027-01-31",
    });
    expect(
      withFixedCosts(
        0,
        await db.postings.toArray(),
        await db.cashFlows.toArray(),
        "2027-01-01",
        "",
        "",
        [rent],
      ),
    ).toBe(6452);

    // 3. Subsequent schedule unchanged: reminder on 2027-01-30 for 2027-02-01.
    const febReminders = reminders(
      [rent],
      "2027-01-30",
      await db.postings.toArray(),
    );
    expect(febReminders).toHaveLength(1);
    expect(febReminders[0].date).toBe("2027-02-01");

    // 4. Backup round-trip & base currency rebase remain 100% consistent.
    const exported = await db.exportBackup(true);
    await db.importBackup(exported);
    expect(
      reconcile(
        {
          charges: await db.charges.toArray(),
          payRuns: [],
          postings: await db.postings.toArray(),
        },
        await db.cashFlows.toArray(),
      ).conflicts.size,
    ).toBe(0);
    expect((await scanDue(db, "2027-01-01")).added).toBe(0);

    await (
      await planBase(db, "USD", async () => ({ rate: "0.14", source: "test" }))
    ).apply();
    expect(
      reconcile(
        {
          charges: await db.charges.toArray(),
          payRuns: [],
          postings: await db.postings.toArray(),
        },
        await db.cashFlows.toArray(),
      ).conflicts.size,
    ).toBe(0);

    await db.delete();
  });
});

describe("candidate matching: variable utility, duplicate names, custom cycle", () => {
  it("matches variable utility bills without exact amount, refuses silent match on duplicate names, and supports non-monthly cycles", () => {
    const utility: RecurringChargeRecord = {
      ...baseRent,
      id: "util-1",
      name: "水电费",
      amountMinor: 18000,
      firstDue: "2027-01-05",
    };
    const memberA: RecurringChargeRecord = {
      ...baseRent,
      id: "mem-a",
      name: "会员",
      categoryId: "digital",
      amountMinor: 2500,
      firstDue: "2027-01-02",
    };
    const memberB: RecurringChargeRecord = {
      ...baseRent,
      id: "mem-b",
      name: "会员",
      categoryId: "digital",
      amountMinor: 6800,
      unit: "quarter",
      firstDue: "2027-01-10",
    };
    const parking: RecurringChargeRecord = {
      ...baseRent,
      id: "park-14d",
      name: "物业停车",
      categoryId: "other",
      amountMinor: 14000,
      unit: "days",
      step: 14,
      firstDue: "2027-01-03",
    };
    const all = [utility, memberA, memberB, parking];

    // 1. Variable amount utility bill ("12月水电", ¥235.60 != ¥180.00) -> auto match!
    const utilMatch = matchRecurringCandidates(all, [], [], "2026-12-25", {
      name: "12月水电",
      ownerId: "self",
      currency: "CNY",
      amountMinor: 23560,
      paidDate: "2026-12-25",
    });
    expect(utilMatch.mode).toBe("auto");
    expect(utilMatch.recommended?.rule.id).toBe("util-1");
    expect(utilMatch.recommended?.period.date).toBe("2027-01-05");
    expect(utilMatch.recommended?.period.timing).toBe("early");

    // 2. Duplicate-named plans ("会员") -> MUST choose, never silent auto!
    const dupMatch = matchRecurringCandidates(all, [], [], "2026-12-25", {
      name: "会员",
      ownerId: "self",
      currency: "CNY",
      amountMinor: 2500,
      paidDate: "2026-12-25",
    });
    expect(dupMatch.mode).toBe("choose");
    expect(dupMatch.recommended).toBeUndefined();
    expect(dupMatch.candidates.map((c) => c.rule.id).sort()).toEqual([
      "mem-a",
      "mem-b",
    ]);

    // 3. Custom 14-day cycle ("物业停车"), 25 days early (no fixed advance window) -> auto match!
    const customMatch = matchRecurringCandidates(all, [], [], "2026-12-09", {
      name: "物业停车",
      ownerId: "self",
      currency: "CNY",
      amountMinor: 14000,
      paidDate: "2026-12-09",
    });
    expect(customMatch.mode).toBe("auto");
    expect(customMatch.recommended?.rule.id).toBe("park-14d");
    expect(customMatch.recommended?.period).toMatchObject({
      date: "2027-01-03",
      end: "2027-01-17",
      timing: "early",
    });

    // 4. Unrelated ordinary expense ("午餐" ¥35) -> mode "none".
    const mealMatch = matchRecurringCandidates(all, [], [], "2026-12-25", {
      name: "午餐",
      ownerId: "self",
      currency: "CNY",
      amountMinor: 3500,
      paidDate: "2026-12-25",
    });
    expect(mealMatch.mode).toBe("none");
    expect(mealMatch.candidates).toEqual([]);
  });

  it("handles 50% shared plan amounts transparently without double-halving", () => {
    const rule = { shareBps: 5000 };
    const period = { amountMinor: 400000 };
    // User enters their own ¥2,000 share -> preserves ¥4,000 bill * 50% = ¥2,000.
    expect(resolveChargeAmounts(rule, period, 200000, "auto")).toEqual({
      amountMinor: 400000,
      shareBps: 5000,
      myOutlay: 200000,
      interpretedAs: "mine",
    });
    // User enters ¥4,600 variable total -> applies 50% = ¥2,300.
    expect(resolveChargeAmounts(rule, period, 460000, "auto")).toEqual({
      amountMinor: 460000,
      shareBps: 5000,
      myOutlay: 230000,
      interpretedAs: "bill",
    });
    // Explicit "mine" on variable ¥2,300 -> keeps ¥2,300 exact outlay.
    expect(resolveChargeAmounts(rule, period, 230000, "mine")).toEqual({
      amountMinor: 230000,
      shareBps: 10000,
      myOutlay: 230000,
      interpretedAs: "mine",
    });
  });
});

describe("existing ordinary expense linking, zero double-debit, undo & concurrency guards", () => {
  it("links an existing ordinary expense with zero duplicate debit even at ¥0 balance, supports undo & re-link, and does not mutate future price", async () => {
    const db = new Library("link-existing-zero-double-debit");
    await db.initialize();
    const slotId = await createDebitSlot(db, 23560);
    const utility: RecurringChargeRecord = {
      ...baseRent,
      id: "util-var",
      name: "水电费",
      amountMinor: 18000,
      firstDue: "2027-01-05",
      potBalanceId: slotId,
    };
    await db.charges.add(utility);

    // Record ordinary expense of ¥235.60 on 2026-12-25 -> wallet balance becomes ¥0!
    const existing = itemSchema.parse({
      id: "inst-1",
      itemKind: "instant",
      name: "水电费",
      quickPreset: "other",
      categoryId: "home",
      ownerId: "self",
      channel: "其他",
      purchaseDate: "2026-12-25",
      purchasePrice: 23560,
      currency: "CNY",
      baseCurrency: "CNY",
      fxRateToBase: "1",
      potBalanceId: slotId,
      status: "active",
      tags: [],
      createdAt: 100,
      updatedAt: 100,
    });
    await db.saveItem(existing);
    expect((await db.potBalances.get(slotId))?.balanceCents).toBe(0);

    // Concurrent double-click link -> strictly 1 succeeds, 0 double debit!
    const [r1, r2] = await Promise.allSettled([
      linkItemToChargePeriod(db, {
        item: existing,
        rule: utility,
        periodDate: "2027-01-05",
        today: "2026-12-25",
      }),
      linkItemToChargePeriod(db, {
        item: existing,
        rule: utility,
        periodDate: "2027-01-05",
        today: "2026-12-25",
      }),
    ]);
    const winner = r1.status === "fulfilled" ? r1 : r2;
    const loser = r1.status === "rejected" ? r1 : r2;
    expect(winner.status).toBe("fulfilled");
    expect(loser.status).toBe("rejected");
    if (winner.status !== "fulfilled") throw Error();

    // Wallet remains exactly ¥0; ordinary item replaced by 1 recurring posting + flow.
    expect((await db.potBalances.get(slotId))?.balanceCents).toBe(0);
    expect(await db.items.count()).toBe(0);
    expect(await db.postings.count()).toBe(1);
    expect(await db.cashFlows.count()).toBe(1);
    // Future plan price untouched (still 18000)!
    expect((await db.charges.get(utility.id))?.amountMinor).toBe(18000);

    // Undo link -> restores ordinary item, wallet still ¥0, period open again.
    await unlinkItemFromChargePeriod(
      db,
      winner.value.replacedItem,
      winner.value.posting,
      winner.value.flow,
    );
    expect((await db.potBalances.get(slotId))?.balanceCents).toBe(0);
    expect(await db.items.get(existing.id)).toEqual(existing);
    expect(await db.postings.count()).toBe(0);
    expect(await db.cashFlows.count()).toBe(0);

    // Re-link cleanly after undo, then verify 2027-01-05 auto-scan adds nothing
    // while 2027-02-05 uses original plan price 18000 (not 23560).
    await linkItemToChargePeriod(db, {
      item: existing,
      rule: utility,
      periodDate: "2027-01-05",
      today: "2026-12-25",
    });
    expect((await scanDue(db, "2027-01-05")).added).toBe(0);
    await db.reconcileBalance(slotId, 50000);
    const febScan = await scanDue(db, "2027-02-05");
    expect(febScan.chargeKeys).toEqual([
      periodKey("charge", utility.id, "2027-02-05"),
    ]);
    expect((await db.potBalances.get(slotId))?.balanceCents).toBe(50000 - 18000);
    await db.delete();
  });

  it("blocks linking when target period was already auto-posted or reversed, and keeps reversal/waiver intact", async () => {
    const db = new Library("link-already-posted-guard");
    await db.initialize();
    const slotId = await createDebitSlot(db, 800000);
    const rent = { ...baseRent, potBalanceId: slotId };
    await db.charges.add(rent);

    // Auto-post 2027-01-01 first.
    await scanDue(db, "2027-01-01");
    expect((await db.potBalances.get(slotId))?.balanceCents).toBe(600000);

    const dupItem = itemSchema.parse({
      id: "inst-dup",
      itemKind: "instant",
      name: "房租",
      quickPreset: "other",
      categoryId: "home",
      ownerId: "self",
      channel: "其他",
      purchaseDate: "2026-12-25",
      purchasePrice: 200000,
      currency: "CNY",
      baseCurrency: "CNY",
      fxRateToBase: "1",
      potBalanceId: slotId,
      status: "active",
      tags: [],
      createdAt: 100,
      updatedAt: 100,
    });
    await db.saveItem(dupItem);

    // Linking to already auto-posted 2027-01-01 MUST reject!
    await expect(
      linkItemToChargePeriod(db, {
        item: dupItem,
        rule: rent,
        periodDate: "2027-01-01",
        today: "2027-01-01",
      }),
    ).rejects.toBeInstanceOf(AlreadySettledError);

    // Candidate matcher exposes 2027-01-01 in alreadySettled and offers 2027-02-01 as next open.
    const match = matchRecurringCandidates(
      [rent],
      await db.postings.toArray(),
      await db.cashFlows.toArray(),
      "2027-01-01",
      {
        name: "房租",
        ownerId: "self",
        currency: "CNY",
        amountMinor: 200000,
        paidDate: "2026-12-25",
      },
    );
    expect(match.alreadySettled).toHaveLength(1);
    expect(match.alreadySettled[0].date).toBe("2027-01-01");
    expect(match.recommended?.period.date).toBe("2027-02-01");

    // Reverse early-paid 2027-02-01 -> stays closed, cannot be re-settled, cancelChargeShare zeroes service cost.
    const feb = await settleChargePeriod(db, {
      rule: rent,
      periodDate: "2027-02-01",
      paidDate: "2027-01-01",
      today: "2027-01-01",
      baseCurrency: "CNY",
      amountMinor: 200000,
      potBalanceId: slotId,
    });
    expect(await reverseCharge(db, feb.periodKey)).toBe(true);
    const reversed = await db.postings.get(feb.periodKey);
    if (reversed?.kind !== "charge") throw Error();
    expect(reversed.reversed).toBe(true);
    expect(await cancelChargeShare(db, reversed)).toBe(true);
    expect(await openingCost(db, "2027-02-01")).toBe(0);
    await expect(
      settleChargePeriod(db, {
        rule: rent,
        periodDate: "2027-02-01",
        paidDate: "2027-02-01",
        today: "2027-02-01",
        baseCurrency: "CNY",
        amountMinor: 200000,
        potBalanceId: slotId,
      }),
    ).rejects.toBeInstanceOf(AlreadySettledError);

    await db.delete();
  });
});
