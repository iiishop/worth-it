import { analyzePool, type BurnPool } from "../domain/burnPool";
import {
  addDaily,
  roundedDaily,
  add,
  computeDailyLivingCost,
} from "../domain/cost";
import { automaticId, reconcile, pairLedger } from "../domain/settlement";
import type { Library } from "./library";
import { day, normalizeTags, sameItem, type ItemRecord } from "../domain/model";
import {
  cashFlowSchema,
  flowAmount,
  type CashFlowRecord,
} from "../domain/cashflow";
import {
  decimal,
  tryConvert,
  type Currency,
  type FxRecord,
} from "../domain/currency";
import { dueDate, nominalIndex } from "../domain/chargeDates";
import {
  chargeSchema,
  currentDue,
  isPlanLinkable,
  periods,
  type RecurringChargeRecord,
  dailyLivingCost,
  periodKey,
  paySchema,
  type PayRun,
  postingSchema,
  share,
  type ChargePosting,
  type Quote,
  type Posting,
} from "../domain/recurring";

// Synchronous historical or manual quotes only. Never await network I/O in IndexedDB.
export type Lookup = (
  currency: Currency,
  minor: number,
  date: string,
  base: Currency,
) => Quote | undefined;
function tables(db: Library) {
  return [
    ...db.balanceTables,
    db.charges,
    db.payRuns,
    db.profiles,
    db.postings,
    db.cashFlows,
    db.settings,
    db.fxCache,
    db.owners,
    db.categories,
  ];
}
// Preview, replacement and live posting all evaluate the same immutable
// snapshot. Only scanDue owns a database transaction or performs writes.
export function trialDue(
  today: string,
  baseCurrency: Currency,
  rates: FxRecord[],
  charges: RecurringChargeRecord[],
  payRuns: PayRun[],
  { seen, conflicts }: ReturnType<typeof reconcile>,
  lookup?: Lookup,
) {
  function lock(
    currency: Currency,
    minor: number,
    date: string,
  ): Quote | undefined {
    if (currency === baseCurrency)
      return {
        baseCurrency,
        fxRateToBase: "1",
        source: "同币",
        date,
        manual: false,
      };
    const supplied = lookup?.(currency, minor, date, baseCurrency);
    if (
      supplied &&
      supplied.baseCurrency === baseCurrency &&
      supplied.date <= date
    )
      return supplied;
    const cached = rates.find(
      (r) =>
        r.currency === currency &&
        r.baseCurrency === baseCurrency &&
        r.date <= date,
    );
    if (cached)
      return {
        baseCurrency,
        fxRateToBase: cached.rateToBase,
        source: "ECB",
        date: cached.date,
        manual: false,
      };
  }

  const rows: Posting[] = [],
    flows: CashFlowRecord[] = [],
    pending: string[] = [...conflicts],
    invalid: string[] = [];
  let missingToday = false;
  for (const r of charges) {
    // Older versions could persist impossible dates. Leave the rule intact
    // for repair and keep the rest of the library available.
    if (!chargeSchema.safeParse(r).success) {
      invalid.push(r.id);
      missingToday = true;
      continue;
    }
    for (const p of periods(r, today)) {
      const key = periodKey("charge", r.id, p.date);
      if (conflicts.has(key)) {
        if (today < p.end) missingToday = true;
        continue;
      }
      if (seen.has(key)) continue;
      const fx = p.skipped
        ? undefined
        : lock(r.currency, p.amountMinor, p.date);
      const converted = fx
        ? tryConvert(p.amountMinor, { currency: r.currency, ...fx })
        : undefined;
      if (fx && converted === undefined) {
        invalid.push(key);
        if (today < p.end) missingToday = true;
        continue;
      }
      if (!p.skipped && (!r.autoPost || !fx)) {
        pending.push(key);
        if (today < p.end) missingToday = true;
        continue;
      }
      const amount = converted === undefined ? 0 : share(converted, r.shareBps);
      rows.push(
        postingSchema.parse({
          ...p,
          sourceId: r.id,
          periodKey: key,
          kind: "charge",
          currency: r.currency,
          fx,
          shareBps: r.shareBps,
          amount,
        }),
      );
      if (fx)
        flows.push(
          cashFlowSchema.parse({
            id: automaticId(key),
            periodKey: key,
            direction: "living",
            category: "recurring",
            date: p.date,
            ownerId: r.ownerId,
            potBalanceId: r.potBalanceId,
            tags: r.tags ?? [],
            note: r.name + " · 自动记录，未核销",
            amountCents: p.amountMinor,
            shareBps: r.shareBps,
            currency: r.currency,
            baseCurrency,
            fxRateToBase: fx.fxRateToBase,
          }),
        );
    }
  }
  for (const raw of payRuns) {
    const run = paySchema.parse(raw);
    if (!run.confirmed || run.date > today) continue;
    for (const kind of ["salary", "fund"] as const) {
      const key = periodKey(kind, run.id),
        amount = kind === "fund" ? run.fund : run.net;
      if (!amount || seen.has(key) || conflicts.has(key)) continue;
      if (kind === "salary") {
        const fx = lock("CNY", amount, run.date);
        if (!fx) {
          pending.push(key);
          continue;
        }
        if (tryConvert(amount, { currency: "CNY", ...fx }) === undefined) {
          invalid.push(key);
          continue;
        }
        flows.push(
          cashFlowSchema.parse({
            id: automaticId(key),
            periodKey: key,
            direction: "income",
            category: "salary",
            date: run.date,
            ownerId: "self",
            potBalanceId: run.potBalanceId,
            tags: [],
            amountCents: amount,
            currency: "CNY",
            baseCurrency,
            fxRateToBase: fx.fxRateToBase,
          }),
        );
      }
      rows.push({
        kind,
        periodKey: key,
        amount,
        sourceId: run.id,
        date: run.date,
      });
    }
  }
  return { rows, flows, pending, invalid, missingToday };
}
export function scanDue(db: Library, today: string, lookup?: Lookup) {
  day.parse(today);
  return db.transaction("rw", tables(db), async () => {
    const { baseCurrency } = await db.preferences();
    const rates = await db.fxCache.toArray();
    const charges = await db.charges.toArray();
    for (const r of charges) {
      if (
        !(await db.owners.get(r.ownerId)) ||
        (r.categoryId && !(await db.categories.get(r.categoryId)))
      )
        throw Error("扣费计划归属或分类不存在");
    }
    const payRuns = await db.payRuns.toArray();
    // v6 confirmed runs predate profiles. With a profile, the same
    // transaction that writes receipts must observe its current permission.
    const profile = await db.profiles.toCollection().first();
    const cash = await db.cashFlows.toArray();
    const ledger = reconcile(
      { charges, payRuns, postings: await db.postings.toArray() },
      cash,
    );
    const {
      rows: planned,
      flows,
      ...report
    } = trialDue(
      today,
      baseCurrency,
      rates,
      charges,
      profile?.autoPost === false
        ? []
        : payRuns.map((r) => ({
            ...r,
            potBalanceId: r.potBalanceId ?? profile?.potBalanceId,
          })),
      ledger,
      lookup,
    );
    const declined = await db.settleDue(flows, planned, cash);
    report.pending.push(...declined);
    const rows = planned.filter((p) => !declined.has(p.periodKey));
    if (
      planned.some(
        (p) =>
          declined.has(p.periodKey) && p.kind === "charge" && today < p.end,
      )
    )
      report.missingToday = true;
    await db.postings.bulkAdd(rows);
    const chargeKeys = rows.flatMap((p) =>
      p.kind === "charge" && !p.skipped ? [p.periodKey] : [],
    );
    return { added: rows.length, chargeKeys, ...report };
  });
}

export class AlreadySettledError extends Error {}

function verifyOpenScheduledPeriod(
  rule: RecurringChargeRecord,
  periodDate: string,
  today: string,
) {
  if (!isPlanLinkable(rule)) throw new AlreadySettledError("计划不可用或已暂停");
  day.parse(periodDate);
  if (rule.endInclusive && periodDate > rule.endInclusive)
    throw new AlreadySettledError("该期超出计划结束日期");
  if (rule.skip.includes(periodDate))
    throw new AlreadySettledError("该期已跳过，请先恢复后再记账");
  if (
    rule.pauses?.some(
      (p) => periodDate >= p.from && (!p.until || periodDate < p.until),
    )
  )
    throw new AlreadySettledError("该期处于暂停区间");
  const index = nominalIndex(rule, periodDate);
  if (index === undefined || dueDate(rule, index) !== periodDate)
    throw new AlreadySettledError("所选日期不是该计划的有效期次");
  const end = dueDate(rule, index + 1);
  if (end <= periodDate)
    throw new AlreadySettledError("该期服务区间无效");
  if (!day.safeParse(today).success) throw RangeError("无效日期");
  return {
    end,
    nominalAmountMinor:
      rule.prices?.filter((p) => p.from <= periodDate).at(-1)?.amountMinor ??
      rule.amountMinor,
  };
}

export type SettleChargeInput = {
  rule: RecurringChargeRecord;
  periodDate: string;
  paidDate: string;
  today: string;
  baseCurrency: Currency;
  amountMinor: number;
  shareBps?: number;
  potBalanceId?: string;
  rate?: string;
  note?: string;
  tags?: readonly string[];
  requireUnchangedRule?: boolean;
};

export function settleChargePeriod(db: Library, input: SettleChargeInput) {
  day.parse(input.paidDate);
  day.parse(input.periodDate);
  day.parse(input.today);
  if (input.paidDate > input.today)
    throw RangeError("实付日期不能晚于今天");
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0)
    throw RangeError("实付金额必须大于零");

  return db.transaction("rw", tables(db), async () => {
    const prefs = await db.preferences();
    if (prefs.baseCurrency !== input.baseCurrency)
      throw new AlreadySettledError("主币种已变化，请重新核对");
    const storedRule = await db.charges.get(input.rule.id);
    if (!storedRule) throw new AlreadySettledError("计划不存在或已移除");
    if (
      input.requireUnchangedRule &&
      JSON.stringify(chargeSchema.parse(storedRule)) !==
        JSON.stringify(chargeSchema.parse(input.rule))
    )
      throw new AlreadySettledError("计划已变化，请重新核对");

    const { end } = verifyOpenScheduledPeriod(
      storedRule,
      input.periodDate,
      input.today,
    );
    const key = periodKey("charge", storedRule.id, input.periodDate);
    if (await db.postings.get(key))
      throw new AlreadySettledError("该期已记账或已跳过，不能重复记账");

    const [allPostings, allCash, allCharges] = await Promise.all([
      db.postings.toArray(),
      db.cashFlows.toArray(),
      db.charges.toArray(),
    ]);
    const { seen, conflicts } = pairLedger(allPostings, allCash, allCharges);
    if (seen.has(key) || conflicts.has(key))
      throw new AlreadySettledError("该期已有账务记录，请先核对流水");

    let fx: Quote | undefined;
    if (storedRule.currency === input.baseCurrency) {
      fx = {
        baseCurrency: input.baseCurrency,
        fxRateToBase: "1",
        source: "同币",
        date: input.paidDate,
        manual: false,
      };
    } else if (input.rate) {
      fx = {
        baseCurrency: input.baseCurrency,
        fxRateToBase: decimal.parse(input.rate),
        source: "手动",
        date: input.paidDate,
        manual: true,
      };
    } else {
      const rates = await db.fxCache.toArray();
      const cached = rates.find(
        (r) =>
          r.currency === storedRule.currency &&
          r.baseCurrency === input.baseCurrency &&
          r.date <= input.paidDate,
      );
      if (cached)
        fx = {
          baseCurrency: input.baseCurrency,
          fxRateToBase: cached.rateToBase,
          source: "ECB",
          date: cached.date,
          manual: false,
        };
    }
    if (!fx) throw Error("缺少该日及之前汇率，请先填写汇率");

    const converted = tryConvert(input.amountMinor, {
      currency: storedRule.currency,
      ...fx,
    });
    if (converted === undefined) throw RangeError("折算金额超出范围");

    const shareBps = input.shareBps ?? storedRule.shareBps;
    const amount = share(converted, shareBps);
    const posting = postingSchema.parse({
      kind: "charge",
      periodKey: key,
      sourceId: storedRule.id,
      date: input.periodDate,
      end,
      ...(input.paidDate !== input.periodDate
        ? { paidDate: input.paidDate }
        : {}),
      skipped: false,
      currency: storedRule.currency,
      amountMinor: input.amountMinor,
      shareBps,
      fx,
      amount,
    }) as ChargePosting;

    const timingNote =
      input.paidDate < input.periodDate
        ? `提前付款（${input.periodDate} 期）`
        : input.paidDate > input.periodDate
          ? `逾期补记（${input.periodDate} 期）`
          : "本期确认";
    const userNote = input.note?.trim();
    const note = userNote
      ? `${storedRule.name} · ${timingNote} · ${userNote}`
      : `${storedRule.name} · ${timingNote}`;
    const mergedTags = normalizeTags([
      ...(storedRule.tags ?? []),
      ...(input.tags ?? []),
    ]);

    const flow = cashFlowSchema.parse({
      id: automaticId(key),
      periodKey: key,
      direction: "living",
      category: "recurring",
      date: input.paidDate,
      ownerId: storedRule.ownerId,
      potBalanceId: input.potBalanceId,
      tags: mergedTags,
      note,
      amountCents: input.amountMinor,
      shareBps,
      currency: storedRule.currency,
      baseCurrency: input.baseCurrency,
      fxRateToBase: fx.fxRateToBase,
    });

    await db.postings.add(posting);
    await db.addPostedFlows([flow]);
    return { periodKey: key, posting, flow };
  });
}

export type LinkExistingItemInput = {
  item: ItemRecord;
  rule: RecurringChargeRecord;
  periodDate: string;
  today: string;
  shareMode?: "mine" | "bill";
};

export function linkItemToChargePeriod(
  db: Library,
  input: LinkExistingItemInput,
) {
  day.parse(input.periodDate);
  day.parse(input.today);
  return db.transaction("rw", [...db.itemWriteTables, db.postings], async () => {
    const storedItem = await db.items.get(input.item.id);
    if (!storedItem || !sameItem(storedItem, input.item))
      throw new AlreadySettledError("原支出已变更或已关联，请刷新后核对");
    if (
      storedItem.itemKind !== "instant" ||
      storedItem.isReceivedGift ||
      storedItem.purchasePrice <= 0
    )
      throw new AlreadySettledError("仅支持关联已记录的普通支出");

    const storedRule = await db.charges.get(input.rule.id);
    if (!storedRule) throw new AlreadySettledError("周期计划不存在");
    if (storedRule.currency !== storedItem.currency)
      throw new AlreadySettledError("支出币种与周期计划不一致");
    if (storedRule.ownerId !== storedItem.ownerId)
      throw new AlreadySettledError("支出归属与周期计划不一致");

    const { baseCurrency } = await db.preferences();
    if (storedItem.baseCurrency !== baseCurrency)
      throw new AlreadySettledError("主币种已变更，请刷新后重试");

    const { end, nominalAmountMinor } = verifyOpenScheduledPeriod(
      storedRule,
      input.periodDate,
      input.today,
    );
    const key = periodKey("charge", storedRule.id, input.periodDate);
    if (await db.postings.get(key))
      throw new AlreadySettledError("该期已记账或已跳过，不能重复关联");

    const [allPostings, allCash, allCharges] = await Promise.all([
      db.postings.toArray(),
      db.cashFlows.toArray(),
      db.charges.toArray(),
    ]);
    const { seen, conflicts } = pairLedger(allPostings, allCash, allCharges);
    if (seen.has(key) || conflicts.has(key))
      throw new AlreadySettledError("该期已有账务记录，请先核对流水");

    const mode = input.shareMode ?? "mine";
    let amountMinor: number;
    let shareBps: number;
    if (mode === "bill") {
      amountMinor = storedItem.purchasePrice;
      shareBps = storedRule.shareBps;
    } else if (storedRule.shareBps === 10000) {
      amountMinor = storedItem.purchasePrice;
      shareBps = 10000;
    } else if (
      share(nominalAmountMinor, storedRule.shareBps) === storedItem.purchasePrice
    ) {
      amountMinor = nominalAmountMinor;
      shareBps = storedRule.shareBps;
    } else {
      amountMinor = storedItem.purchasePrice;
      shareBps = 10000;
    }

    const fx: Quote = {
      baseCurrency: storedItem.baseCurrency,
      fxRateToBase: storedItem.fxRateToBase,
      source: storedItem.currency === storedItem.baseCurrency ? "同币" : "原单锁定",
      date: storedItem.purchaseDate,
      manual: storedItem.currency !== storedItem.baseCurrency,
    };
    const converted = tryConvert(amountMinor, {
      currency: storedRule.currency,
      ...fx,
    });
    if (converted === undefined) throw RangeError("折算金额超出范围");

    const paidDate = storedItem.purchaseDate;
    const posting = postingSchema.parse({
      kind: "charge",
      periodKey: key,
      sourceId: storedRule.id,
      date: input.periodDate,
      end,
      ...(paidDate !== input.periodDate ? { paidDate } : {}),
      skipped: false,
      currency: storedRule.currency,
      amountMinor,
      shareBps,
      fx,
      amount: share(converted, shareBps),
    }) as ChargePosting;

    const timingNote =
      paidDate < input.periodDate
        ? `关联支出 · 提前付款（${input.periodDate} 期）`
        : paidDate > input.periodDate
          ? `关联支出 · 逾期补记（${input.periodDate} 期）`
          : `关联支出（${input.periodDate} 期）`;
    const extra = [storedItem.name, storedItem.note]
      .map((s) => s?.trim())
      .filter((s): s is string => !!s && s !== storedRule.name)
      .join(" · ");
    const note = extra
      ? `${storedRule.name} · ${timingNote} · ${extra}`
      : `${storedRule.name} · ${timingNote}`;
    const mergedTags = normalizeTags([
      ...(storedRule.tags ?? []),
      ...storedItem.tags,
    ]);

    const flow = cashFlowSchema.parse({
      id: automaticId(key),
      periodKey: key,
      direction: "living",
      category: "recurring",
      date: paidDate,
      ownerId: storedRule.ownerId,
      potBalanceId: storedItem.potBalanceId,
      tags: mergedTags,
      note,
      amountCents: amountMinor,
      shareBps,
      currency: storedRule.currency,
      baseCurrency: storedItem.baseCurrency,
      fxRateToBase: storedItem.fxRateToBase,
      ...(storedItem.priorRates ? { priorRates: storedItem.priorRates } : {}),
    });

    await db.replaceItemWithCharge(storedItem, posting, flow);
    return { periodKey: key, posting, flow, replacedItem: storedItem };
  });
}

export function unlinkItemFromChargePeriod(
  db: Library,
  replacedItem: ItemRecord,
  expectedPosting: ChargePosting,
  expectedFlow: CashFlowRecord,
) {
  return db.transaction("rw", [...db.itemWriteTables, db.postings], async () => {
    const [storedPosting, storedFlow, existingItem] = await Promise.all([
      db.postings.get(expectedPosting.periodKey),
      db.cashFlows.get(expectedFlow.id),
      db.items.get(replacedItem.id),
    ]);
    if (
      existingItem ||
      !storedPosting ||
      storedPosting.kind !== "charge" ||
      storedPosting.reversed ||
      JSON.stringify(storedPosting) !== JSON.stringify(expectedPosting) ||
      !storedFlow ||
      JSON.stringify(storedFlow) !== JSON.stringify(expectedFlow)
    )
      throw new AlreadySettledError("记录已变化，无法直接撤销关联");
    await db.restoreItemFromCharge(
      replacedItem,
      expectedPosting.periodKey,
      storedFlow,
    );
  });
}

// Undo cash only. Keep the paid service interval and its original lock.
export function reverseCharge(db: Library, key: string) {
  return correctCharge(db, key);
}

type ChargeReceipt = Extract<Posting, { kind: "charge" }>;

export function cancelChargeShare(db: Library, expected: ChargeReceipt) {
  return correctCharge(db, expected.periodKey, expected);
}

function correctCharge(db: Library, key: string, cancel?: ChargeReceipt) {
  return db.transaction(
    "rw",
    [db.charges, db.postings, db.cashFlows, ...db.balanceTables],
    async () => {
      const receipt = await db.postings.get(key);
      if (receipt?.kind !== "charge" || receipt.skipped)
        throw Error("本期没有可冲正的扣费");
      const reverseKey = periodKey("reversal", key);
      const keys = [key, reverseKey];
      // Check both unique identities, including crossed id/period pairs.
      const flows = await db.cashFlows
        .where("periodKey")
        .anyOf(keys)
        .or("id")
        .anyOf(keys.map(automaticId))
        .toArray();
      const { paired, conflicts } = pairLedger(
        [receipt],
        flows,
        await db.charges.where("id").equals(receipt.sourceId).toArray(),
      );
      const original = paired.get(key);
      if (!original || conflicts.has(key))
        throw Error("扣费与流水不一致，请先核对");
      if (cancel) {
        if (!receipt.reversed) throw Error("请先撤销入账");
        if (receipt.refund === receipt.amount) return false;
        if (
          JSON.stringify(postingSchema.parse(cancel)) !==
          JSON.stringify(postingSchema.parse(receipt))
        )
          throw Error("期次已变化，请重新核对");
        // v6 offsets service cost in the original locked share's units.
        // The existing reversal already offsets cash. Keep both rows and the period key.
        await db.postings.put(
          postingSchema.parse({ ...receipt, refund: receipt.amount }),
        );
        return true;
      }
      if (receipt.reversed) return false;
      await db.addPostedFlows([
        cashFlowSchema.parse({
          ...original,
          id: automaticId(reverseKey),
          periodKey: reverseKey,
          reversalOf: key,
          note: "冲正 · " + (original.note ?? "周期扣费"),
        }),
      ]);
      await db.postings.put(
        postingSchema.parse({ ...receipt, reversed: true }),
      );
      return true;
    },
  );
}

// Read the current base lock from the ledger. Receipts retain the original amount.
export function openingCost(
  db: Library,
  today: string,
  lookup?: Lookup,
  windowDays = 30,
) {
  return db.transaction("rw", [db.items, db.pools, ...tables(db)], async () => {
    const { missingToday } = await scanDue(db, today, lookup);
    if (missingToday) return null;

    const items = computeDailyLivingCost(
      await db.items.toArray(),
      windowDays,
      today,
    );
    return withFixedCosts(
      items.totalDailyLivingCents,
      await db.postings.toArray(),
      await db.cashFlows.toArray(),
      today,
      "",
      "",
      await db.charges.toArray(),
      await db.pools.toArray(),
    );
  });
}
export function withFixedCosts(
  items: number,
  rows: Posting[],
  cash: CashFlowRecord[],
  today: string,
  owner = "",
  tag = "",
  charges?: RecurringChargeRecord[],
  pools: BurnPool[] = [],
) {
  // Derive pending state from the same snapshot as the displayed cost. A
  // previous scan result may already be stale after a restore or FX update.
  const { seen: settled, conflicts, paired } = pairLedger(rows, cash, charges);
  for (const r of charges ?? []) {
    if ((owner && owner !== r.ownerId) || (tag && !r.tags?.includes(tag)))
      continue;
    if (!chargeSchema.safeParse(r).success) return null;
    const date = currentDue(r, today);
    if (date) {
      const key = periodKey("charge", r.id, date);
      if (!settled.has(key) || conflicts.has(key)) return null;
    }
  }

  const current: Posting[] = [];
  for (const p of rows) {
    if (p.kind !== "charge" || p.skipped || p.date > today || p.end <= today)
      continue;
    const flow = paired.get(p.periodKey);
    if (!flow || conflicts.has(p.periodKey)) return null;
    if ((owner && flow.ownerId !== owner) || (tag && !flow.tags.includes(tag)))
      continue;
    const amount = flowAmount(flow);
    // Refunds are recorded in the original base's minor units. Carry the
    // refunded fraction to the new locked share without mutating history.
    const refund = p.refund
      ? Number(
          (BigInt(p.refund) * BigInt(amount) * 2n + BigInt(p.amount)) /
            (2n * BigInt(p.amount)),
        )
      : 0;
    current.push({ ...p, amount, refund });
  }
  return dailyLivingCost(
    add(items, poolDaily(pools, today, owner, tag)),
    current,
    today,
  );
}

export function poolDaily(
  pools: BurnPool[] = [],
  today: string,
  owner = "",
  tag = "",
) {
  const totals = new Map<number, bigint>();
  if (!tag)
    for (const pool of pools) {
      if (
        pool.status !== "active" ||
        pool.startDate > today ||
        (owner && owner !== pool.ownerId)
      )
        continue;
      const { overall } = analyzePool(pool, today);
      if (overall)
        addDaily(totals, overall.days, BigInt(overall.primaryConsumed));
    }
  return roundedDaily(totals);
}
