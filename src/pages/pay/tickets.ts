import { checkSlot } from "./plan";
import { paymentSlots } from "../../components/AccountPicker";
import { library } from "../../data/library";
import { trialDue } from "../../data/posting";
import {
  dueDate,
  currentDue,
  chargeSchema,
  periodKey,
  periods,
  share,
  retireCharge,
  hasPaidChargeHistory,
  isPaidChargePosting,
  type RecurringChargeRecord as Rule,
  type Posting,
} from "../../domain/recurring";
import { day } from "../../domain/model";
import { nominalIndex } from "../../domain/chargeDates";
import { daysBetween, plusDays, shanghaiDate } from "../../domain/civil";
import {
  tryConvert,
  decimal,
  currencyPrefix,
  formatCurrency,
} from "../../domain/currency";
import { pairLedger } from "../../domain/settlement";
import type { Snapshot } from "../Home";
export type { Rule };
export type Charge = Extract<Posting, { kind: "charge" }>;
export function nextPeriod(rule: Rule, today: string, posted: Charge[]) {
  if (rule.deletedAt || !rule.active || !chargeSchema.safeParse(rule).success)
    return;
  const seen = new Set(posted.map((p) => p.date));
  try {
    const index = nominalIndex(rule, today) ?? 0;
    const through = dueDate(rule, index + rule.skip.length + 1);
    for (const p of periods(rule, through, today))
      if (!p.skipped && !seen.has(p.date)) return p;
  } catch {
    return;
  }
}
export type Period = NonNullable<ReturnType<typeof nextPeriod>>;
export function quote(data: Snapshot, rule: Rule, p: Period, rate?: string) {
  const { currency, shareBps } = rule;
  const baseCurrency = data.settings.baseCurrency;
  const cache = data.cache.find(
    (r) =>
      r.currency === currency &&
      r.baseCurrency === baseCurrency &&
      r.date <= p.date,
  );
  const fxRateToBase =
    currency === baseCurrency ? "1" : rate || cache?.rateToBase;
  if (!fxRateToBase) return;
  const amount = tryConvert(p.amountMinor, {
    currency,
    baseCurrency,
    fxRateToBase,
  });
  if (amount === undefined) return;
  const mine = share(amount, shareBps);
  return {
    amount,
    mine,
    daily: Math.round(mine / daysBetween(p.date, p.end)),
    source:
      currency === baseCurrency
        ? "同币"
        : rate
          ? "手动汇率"
          : "ECB · " + cache?.date,
  };
}
export function cadenceLabel(rule: Pick<Rule, "unit" | "step">) {
  if (rule.unit === "days") return `每 ${rule.step ?? 1} 天`;
  if (rule.unit === "week") return "每周";
  if (rule.unit === "month") return rule.step === 2 ? "每两月" : "每月";
  if (rule.unit === "quarter") return "每季";
  if (rule.unit === "halfYear") return "每半年";
  return "每年";
}
export function planIdentity(rule: Rule, symbol = "¥") {
  const amount =
    currencyPrefix(rule.currency, symbol) +
    formatCurrency(rule.amountMinor, rule.currency);
  return `${cadenceLabel(rule)} · ${amount} · 首扣 ${rule.firstDue}`;
}
export function plans(data: Snapshot, today: string) {
  return data.charges
    .filter((rule) => !rule.deletedAt)
    .map((rule) => {
      const history = data.postings
        .filter(
          (p): p is Charge => p.kind === "charge" && p.sourceId === rule.id,
        )
        .sort((a, b) => b.date.localeCompare(a.date));
      const next = nextPeriod(rule, today, history);
      const order = rule.active ? (next?.date ?? "y") : "z";
      return { rule, history, next, order };
    })
    .sort((a, b) => a.order.localeCompare(b.order));
}
export function archivedPlans(data: Snapshot, today: string) {
  return data.charges
    .filter((rule) => Boolean(rule.deletedAt))
    .map((rule) => {
      const history = data.postings
        .filter(
          (p): p is Charge => p.kind === "charge" && p.sourceId === rule.id,
        )
        .sort((a, b) => b.date.localeCompare(a.date));
      const paid = history.filter((h) => !h.skipped);
      const prepaidDates = paid
        .filter((h) => h.date > today)
        .map((h) => h.date)
        .sort();
      return {
        rule,
        history,
        paidCount: paid.length,
        prepaidDates,
      };
    })
    .sort(
      (a, b) =>
        (b.rule.deletedAt ?? "").localeCompare(a.rule.deletedAt ?? "") ||
        a.rule.name.localeCompare(b.rule.name),
    );
}
export function previewEndPlan(
  rule: Rule,
  endDate: string,
  history: Charge[],
  today: string,
) {
  const paid = history.filter((h) => !h.skipped);
  const prepaidDates = paid
    .filter((h) => h.date > today)
    .map((h) => h.date)
    .sort();
  if (!endDate) {
    const clearedRule = { ...rule };
    delete clearedRule.endInclusive;
    return {
      valid: true as const,
      cleared: true,
      nextAfterChange: nextPeriod(clearedRule, today, history),
      firstStopped: undefined as string | undefined,
      paidCount: paid.length,
      paidAfterEnd: [] as string[],
      prepaidDates,
    };
  }
  if (!day.safeParse(endDate).success) {
    return { valid: false as const, reason: "请选择有效日期" };
  }
  if (endDate < rule.firstDue) {
    return {
      valid: false as const,
      reason: `结束日不能早于首扣日（${rule.firstDue}）`,
    };
  }
  const updatedRule = { ...rule, endInclusive: endDate };
  const nextAfterChange = nextPeriod(updatedRule, today, history);
  let firstStopped: string | undefined;
  try {
    const start = Math.max(0, nominalIndex(rule, endDate) ?? 0);
    for (let i = start; i <= start + 4; i++) {
      const candidate = dueDate(rule, i);
      if (candidate > endDate) {
        firstStopped = candidate;
        break;
      }
    }
  } catch {
    firstStopped = undefined;
  }
  const paidAfterEnd = paid
    .filter((h) => h.date > endDate)
    .map((h) => h.date)
    .sort();
  return {
    valid: true as const,
    cleared: false,
    nextAfterChange,
    firstStopped,
    paidCount: paid.length,
    paidAfterEnd,
    prepaidDates,
  };
}
export function previewDeletePlan(
  data: Pick<Snapshot, "postings" | "flows">,
  rule: Rule,
  today: string,
) {
  const history = data.postings
    .filter((p): p is Charge => p.kind === "charge" && p.sourceId === rule.id)
    .sort((a, b) => b.date.localeCompare(a.date));
  const paid = history.filter((p) => isPaidChargePosting(p, rule.id));
  const hasHistory = hasPaidChargeHistory(rule.id, data.postings, data.flows);
  const prepaidDates = paid
    .filter((p) => p.date > today)
    .map((p) => p.date)
    .sort();
  const next = nextPeriod(rule, today, history);
  return {
    hasHistory,
    mode: hasHistory ? ("archive" as const) : ("delete" as const),
    paidCount: paid.length,
    prepaidDates,
    next,
  };
}
export type DeletePreview = ReturnType<typeof previewDeletePlan>;
export class Changed extends Error {}
async function check(previous: Rule | undefined, id: string, today: string) {
  const current = await library.charges.get(id);
  const snapshot = (r?: Rule) => r && JSON.stringify(chargeSchema.parse(r));
  if (
    shanghaiDate(Date.now()) !== today ||
    snapshot(current) !== snapshot(previous)
  )
    throw new Changed();
}
export function writePlan(
  rule: Rule,
  previous: Rule | undefined,
  today: string,
  skipDate?: string,
  priceFrom?: string,
) {
  return library.transaction(
    "rw",
    [
      library.charges,
      library.postings,
      library.categories,
      library.owners,
      ...library.balanceTables,
    ],
    async () => {
      await check(previous, rule.id, today);
      if (previous?.deletedAt || rule.deletedAt)
        throw new Changed("该计划已移出");
      if (rule.potBalanceId)
        await checkSlot(library, rule.potBalanceId, rule.currency);
      if (
        !(await library.owners.get(rule.ownerId)) ||
        (rule.categoryId && !(await library.categories.get(rule.categoryId)))
      )
        throw new Changed();
      if (
        priceFrom &&
        (await library.postings.get(periodKey("charge", rule.id, priceFrom)))
      )
        throw new Changed();
      if (skipDate) {
        const key = periodKey("charge", rule.id, skipDate);
        const posted = await library.postings.get(key);
        if (posted) {
          if (
            posted.kind !== "charge" ||
            !posted.skipped ||
            rule.skip.includes(skipDate)
          )
            throw new Changed();
          await library.postings.delete(key);
        }
      }
      await library.charges.put(chargeSchema.parse(rule));
    },
  );
}
// Ask the engine to price only the selected period. Never enable recurring
// permission as a side effect of confirming one bill.
export function recordOne(
  rule: Rule,
  p: Period,
  today: string,
  base: Rule["currency"],
  rate: string,
  payment: Pick<Rule, "potBalanceId"> = rule,
) {
  return library.transaction(
    "rw",
    [
      library.charges,
      library.cashFlows,
      ...library.balanceTables,
      library.postings,
      library.fxCache,
      library.settings,
    ],
    async () => {
      await check(rule, rule.id, today);
      if ((await library.preferences()).baseCurrency !== base)
        throw new Changed();
      const key = periodKey("charge", rule.id, p.date);
      const ledger = pairLedger(
        await library.postings.toArray(),
        await library.cashFlows.toArray(),
        await library.charges.toArray(),
      );
      const result = trialDue(
        p.date,
        base,
        await library.fxCache.toArray(),
        [{ ...rule, potBalanceId: payment.potBalanceId, autoPost: true }],
        [],
        ledger,
        rate
          ? () => ({
              baseCurrency: base,
              fxRateToBase: decimal.parse(rate),
              source: "手动",
              manual: true,
              date: p.date,
            })
          : undefined,
      );
      const row = result.rows.find((r) => r.periodKey === key),
        flow = result.flows.find((f) => f.periodKey === key);
      if (!row || !flow) throw new Changed();
      await library.postings.add(row);
      await library.addPostedFlows([
        { ...flow, note: rule.name + " · 本期确认" },
      ]);
      return key;
    },
  );
}

// Historical dates are opt-in. Compact the unselected ranges into the
// engine's half-open pauses without changing the original monthly anchor.
export function backfillRule(rule: Rule, today: string, chosen: string[]) {
  const pauses: NonNullable<Rule["pauses"]> = [];
  let from = rule.firstDue;
  for (const date of [...chosen].sort()) {
    if (date < from || date >= today) throw new Changed();
    if (from < date) pauses.push({ from, until: date });
    from = plusDays(date, 1);
  }
  if (from < today) pauses.push({ from, until: today });
  return { ...rule, pauses };
}

// Price the selected nominal period even when an older bill is still open.
export function pricePeriod(
  rule: Rule,
  date: string,
  amountMinor: number,
  history: Charge[],
): Period | undefined {
  if (date.length !== 10 || history.some((h) => h.date === date)) return;
  try {
    const index = nominalIndex(rule, date);
    if (index === undefined || currentDue(rule, date) !== date) return;
    return { date, end: dueDate(rule, index + 1), amountMinor, skipped: false };
  } catch {
    // A custom date near the calendar limit may not have a valid service end.
    return;
  }
}

export function priceDates(rule: Rule, history: Charge[], today: string) {
  const settled = new Set(history.map((h) => h.date));
  const dates: string[] = [];
  try {
    const last = dueDate(
      rule,
      (nominalIndex(rule, today) ?? 0) + 12 + rule.skip.length,
    );
    for (const p of periods(rule, last, today)) {
      if (!p.skipped && !settled.has(p.date)) dates.push(p.date);
    }
  } catch {
    /* the last service period must end on a representable day */
  }
  return dates;
}
export function reprice(rule: Rule, from: string, amountMinor: number): Rule {
  const prices = rule.prices?.filter((p) => p.from < from) ?? [];
  if (from === rule.firstDue) return { ...rule, amountMinor, prices };
  return { ...rule, prices: [...prices, { from, amountMinor }] };
}

export function saveWithHistory(
  rule: Rule,
  today: string,
  base: Rule["currency"],
) {
  return library.transaction(
    "rw",
    [
      library.charges,
      library.categories,
      library.owners,
      library.postings,
      library.cashFlows,
      ...library.balanceTables,
      library.fxCache,
      library.settings,
    ],
    async () => {
      await writePlan(rule, undefined, today);
      if ((await library.preferences()).baseCurrency !== base)
        throw new Changed();
      const ledger = pairLedger(
        await library.postings.toArray(),
        await library.cashFlows.toArray(),
        await library.charges.toArray(),
      );
      const { rows, flows } = trialDue(
        plusDays(today, -1),
        base,
        await library.fxCache.toArray(),
        [{ ...rule, autoPost: true }],
        [],
        ledger,
      );
      await library.postings.bulkAdd(rows);
      await library.addPostedFlows(
        flows.map((f) => ({ ...f, note: rule.name + " · 历史补记" })),
      );
      return flows.map((f) => f.periodKey!);
    },
  );
}

export type RestoreOutcome =
  | "paused"
  | "unscheduled"
  | "upcoming"
  | "manual"
  | "needs_fx"
  | "needs_balance"
  | "conflict"
  | "auto_post";

type RestoreContext = Pick<
  Snapshot,
  "cache" | "charges" | "postings" | "flows" | "settings" | "slots"
>;

// Evaluate the exact restored period through the posting engine and wallet
// rules so the confirmation copy never promises an automatic charge that
// scanDue/settleDue will leave pending.
export function previewRestore(
  data: RestoreContext,
  rule: Rule,
  date: string,
  today: string,
): RestoreOutcome {
  if (
    rule.pauses?.some(
      ({ from, until }) => from <= date && (!until || date < until),
    ) ||
    (!rule.pauses?.length && !rule.active)
  )
    return "paused";
  const restored: Rule = {
    ...rule,
    skip: rule.skip.filter((d) => d !== date),
  };
  if (
    !chargeSchema.safeParse(restored).success ||
    currentDue(restored, date) !== date
  )
    return "unscheduled";
  if (date > today) return "upcoming";

  const key = periodKey("charge", restored.id, date);
  const postings = data.postings.filter(
    (p) => !(p.periodKey === key && p.kind === "charge" && p.skipped),
  );
  const charges = data.charges.some((c) => c.id === restored.id)
    ? data.charges.map((c) => (c.id === restored.id ? restored : c))
    : [...data.charges, restored];
  const ledger = pairLedger(postings, data.flows, charges);
  if (ledger.conflicts.has(key) || ledger.seen.has(key)) return "conflict";

  const result = trialDue(
    today,
    data.settings.baseCurrency,
    data.cache,
    charges,
    [],
    ledger,
  );
  if (!restored.autoPost) return "manual";

  const row = result.rows.find((r) => r.periodKey === key);
  const flow = result.flows.find((f) => f.periodKey === key);
  if (!row || !flow) return "needs_fx";

  if (flow.potBalanceId && data.slots !== undefined) {
    const remaining = new Map(data.slots.map((s) => [s.id, s.balanceCents]));
    const slots = new Map(data.slots.map((s) => [s.id, s]));
    for (const f of result.flows) {
      if (!f.potBalanceId) {
        if (f.periodKey === key) return "auto_post";
        continue;
      }
      const slot = slots.get(f.potBalanceId);
      const before = remaining.get(f.potBalanceId);
      const debit =
        f.direction === "living" ? share(f.amountCents, f.shareBps) : 0;
      const after = before !== undefined ? before - debit : NaN;
      const ok =
        !!slot &&
        slot.currency === f.currency &&
        (debit === 0 ||
          (Number.isSafeInteger(after) &&
            (slot.account.type === "credit" || after >= 0)));
      if (f.periodKey === key) return ok ? "auto_post" : "needs_balance";
      if (ok && debit > 0) remaining.set(f.potBalanceId, after);
    }
  }
  return "auto_post";
}

async function readRestoreContext(): Promise<RestoreContext> {
  return {
    cache: await library.fxCache.toArray(),
    charges: await library.charges.toArray(),
    postings: await library.postings
      .filter((p) => p.kind === "charge")
      .toArray(),
    flows: await library.cashFlows.toArray(),
    settings: await library.preferences(),
    slots: paymentSlots(
      await library.accounts.toArray(),
      await library.pots.toArray(),
      await library.potBalances.toArray(),
    ),
  };
}

export function readRestoreOutcome(
  rule: Rule,
  date: string,
  today: string,
): Promise<RestoreOutcome> {
  return library.transaction(
    "r",
    [
      library.charges,
      library.postings,
      library.cashFlows,
      library.fxCache,
      library.settings,
      ...library.balanceTables,
    ],
    async () => previewRestore(await readRestoreContext(), rule, date, today),
  );
}

// Re-verify live eligibility inside the write transaction so a stale open
// confirmation dialog never contradicts the actual post-restore outcome.
export function restorePlan(
  rule: Rule,
  date: string,
  today: string,
  expected: RestoreOutcome,
) {
  const restored: Rule = {
    ...rule,
    skip: rule.skip.filter((d) => d !== date),
  };
  return library.transaction(
    "rw",
    [
      library.charges,
      library.postings,
      library.cashFlows,
      library.fxCache,
      library.settings,
      library.categories,
      library.owners,
      ...library.balanceTables,
    ],
    async () => {
      await check(rule, rule.id, today);
      if (rule.deletedAt) throw new Changed("该计划已移出");
      if (!rule.skip.includes(date)) throw new Changed();
      if (restored.potBalanceId)
        await checkSlot(library, restored.potBalanceId, restored.currency);
      if (
        !(await library.owners.get(restored.ownerId)) ||
        (restored.categoryId &&
          !(await library.categories.get(restored.categoryId)))
      )
        throw new Changed();
      if (
        previewRestore(await readRestoreContext(), rule, date, today) !==
        expected
      )
        throw new Changed("入账条件已变化，请返回重新核对");
      const key = periodKey("charge", restored.id, date);
      const posted = await library.postings.get(key);
      if (posted) {
        if (posted.kind !== "charge" || !posted.skipped) throw new Changed();
        await library.postings.delete(key);
      }
      await library.charges.put(chargeSchema.parse(restored));
    },
  );
}

export function readDeletePreview(
  rule: Rule,
  today: string,
): Promise<DeletePreview> {
  return library.transaction(
    "r",
    [library.postings, library.cashFlows],
    async () =>
      previewDeletePlan(
        {
          postings: await library.postings
            .filter((p) => p.kind === "charge")
            .toArray(),
          flows: await library.cashFlows.toArray(),
        },
        rule,
        today,
      ),
  );
}

export function endPlan(
  rule: Rule,
  endInclusive: string | undefined,
  today: string,
) {
  if (rule.deletedAt) throw new Changed("该计划已移出");
  const nextRule = { ...rule };
  if (endInclusive) nextRule.endInclusive = endInclusive;
  else delete nextRule.endInclusive;
  return writePlan(nextRule, rule, today);
}

export function deletePlan(
  rule: Rule,
  today: string,
  expectedHasHistory: boolean,
) {
  return library.transaction(
    "rw",
    [
      library.charges,
      library.postings,
      library.cashFlows,
      library.owners,
      library.categories,
      ...library.balanceTables,
    ],
    async () => {
      await check(rule, rule.id, today);
      if (rule.deletedAt) throw new Changed("该计划已移出");
      const postings = await library.postings.toArray();
      const flows = await library.cashFlows.toArray();
      const liveHasHistory = hasPaidChargeHistory(rule.id, postings, flows);
      if (liveHasHistory !== expectedHasHistory)
        throw new Changed("计划付款历史已变化，请返回重新核对");
      if (!liveHasHistory) {
        const skippedKeys = postings
          .filter(
            (p) => p.kind === "charge" && p.sourceId === rule.id && p.skipped,
          )
          .map((p) => p.periodKey);
        if (skippedKeys.length) await library.postings.bulkDelete(skippedKeys);
        await library.charges.delete(rule.id);
        return "deleted" as const;
      }
      await library.charges.put(retireCharge(rule, today));
      return "archived" as const;
    },
  );
}
