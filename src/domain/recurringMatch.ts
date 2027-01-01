import type { CashFlowRecord } from "./cashflow";
import type { Currency } from "./currency";
import { dueDate, nominalIndex } from "./chargeDates";
import {
  chargePaidDate,
  isPaidChargePosting,
  isPlanLinkable,
  periodKey,
  periods,
  share,
  type ChargePosting,
  type Posting,
  type RecurringChargeRecord,
} from "./recurring";
import { pairLedger } from "./settlement";

export type OpenPeriod = {
  date: string;
  end: string;
  amountMinor: number;
  skipped: false;
  timing: "overdue" | "today" | "early";
};

export type ChargeCandidate = {
  rule: RecurringChargeRecord;
  period: OpenPeriod;
  periods: OpenPeriod[];
  score: number;
  nameScore: number;
  amountExact: boolean;
  reasons: string[];
  expectedMine: number;
};

export type SettledPeriodNotice = {
  rule: RecurringChargeRecord;
  date: string;
  end: string;
  paidDate: string;
  reversed?: boolean;
};

export type MatchQuery = {
  name?: string;
  note?: string;
  categoryId?: string;
  categoryName?: string;
  tags?: readonly string[];
  ownerId: string;
  currency: Currency;
  amountMinor?: number;
  paidDate: string;
  ignoreGenericSceneName?: boolean;
};

export type MatchResult = {
  mode: "auto" | "choose" | "none";
  recommended?: ChargeCandidate;
  candidates: ChargeCandidate[];
  allLinkable: ChargeCandidate[];
  alreadySettled: SettledPeriodNotice[];
};

const GENERIC_TOKENS = new Set([
  "周期",
  "账单",
  "消费",
  "支出",
  "费用",
  "缴费",
  "续费",
  "其他",
  "日常",
]);

function normalizeText(value?: string): string {
  if (!value) return "";
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s·\-_/()（）【】[\].,，。:：#＃]+/g, "");
}

function hasSharedToken(query: string, target: string): boolean {
  if (query.length < 2 || target.length < 2) return false;
  const shorter = query.length <= target.length ? query : target;
  const longer = query.length <= target.length ? target : query;
  for (let i = 0; i <= shorter.length - 2; i++) {
    const sub = shorter.slice(i, i + 2);
    if (GENERIC_TOKENS.has(sub)) continue;
    if (longer.includes(sub)) return true;
  }
  return false;
}

export function cycleLabel(rule: Pick<RecurringChargeRecord, "unit" | "step">): string {
  if (rule.unit === "days") return `每 ${rule.step ?? 1} 天`;
  if (rule.unit === "week") return "每周";
  if (rule.unit === "month") return rule.step === 2 ? "每两月" : "每月";
  if (rule.unit === "quarter") return "每季";
  if (rule.unit === "halfYear") return "每半年";
  return "每年";
}

export function timingLabel(timing: OpenPeriod["timing"]): string {
  return timing === "early"
    ? "提前付款"
    : timing === "overdue"
      ? "逾期补记"
      : "当期付款";
}

export function openPeriodsForRule(
  rule: RecurringChargeRecord,
  postings: readonly Posting[],
  conflicts: ReadonlySet<string>,
  today: string,
  paidDate: string,
  maxUpcoming = 3,
): OpenPeriod[] {
  if (!isPlanLinkable(rule)) return [];
  const settled = new Set(
    postings
      .filter((p) => p.kind === "charge" && p.sourceId === rule.id)
      .map((p) => p.periodKey),
  );
  const horizonAnchor = paidDate > today ? paidDate : today;
  const futureSettledCount = postings.filter(
    (p) =>
      p.kind === "charge" && p.sourceId === rule.id && p.date > horizonAnchor,
  ).length;
  const baseIndex = nominalIndex(rule, horizonAnchor) ?? 0;
  let through: string;
  try {
    through = dueDate(
      rule,
      baseIndex + rule.skip.length + futureSettledCount + maxUpcoming + 2,
    );
  } catch {
    through = "9999-12-31";
  }
  const allOpen: OpenPeriod[] = [];
  try {
    for (const p of periods(rule, through, today)) {
      if (p.skipped) continue;
      const key = periodKey("charge", rule.id, p.date);
      if (settled.has(key) || conflicts.has(key)) continue;
      allOpen.push({
        date: p.date,
        end: p.end,
        amountMinor: p.amountMinor,
        skipped: false,
        timing:
          p.date > paidDate
            ? "early"
            : p.date < paidDate
              ? "overdue"
              : "today",
      });
    }
  } catch {
    return [];
  }
  if (!allOpen.length) return [];
  const pastOrCurrent = allOpen.filter((p) => p.date <= horizonAnchor);
  const upcoming = allOpen.filter((p) => p.date > horizonAnchor);
  // Keep up to 6 recent overdue/current periods + maxUpcoming future periods.
  return [...pastOrCurrent.slice(-6), ...upcoming.slice(0, maxUpcoming)];
}

export function matchRecurringCandidates(
  charges: readonly RecurringChargeRecord[],
  postings: readonly Posting[],
  flows: readonly CashFlowRecord[],
  today: string,
  query: MatchQuery,
): MatchResult {
  const { conflicts } = pairLedger([...postings], [...flows], [...charges]);
  const eligibleRules = charges.filter(
    (r) =>
      isPlanLinkable(r) &&
      r.currency === query.currency &&
      r.ownerId === query.ownerId,
  );

  const rawName = normalizeText(query.name);
  const rawNote = normalizeText(query.note);
  const categoryNameNorm = normalizeText(query.categoryName);
  const isGenericName =
    !rawName ||
    (query.ignoreGenericSceneName && rawName === "其他") ||
    (!!categoryNameNorm && rawName === categoryNameNorm);
  const queryTexts = [
    ...(query.ignoreGenericSceneName && rawName === "其他" ? [] : [rawName]),
    rawNote,
  ].filter(Boolean);
  const queryTags = new Set((query.tags ?? []).map((t) => t.toLowerCase()));

  const allLinkable: ChargeCandidate[] = [];
  const candidates: ChargeCandidate[] = [];
  const alreadySettled: SettledPeriodNotice[] = [];

  for (const rule of eligibleRules) {
    const ruleName = normalizeText(rule.name);
    let nameScore = 0;
    const reasons: string[] = [];

    for (const qt of queryTexts) {
      if (qt === ruleName) {
        nameScore = Math.max(nameScore, 100);
      } else if (
        ruleName.length >= 2 &&
        qt.length >= 2 &&
        (qt.includes(ruleName) || ruleName.includes(qt))
      ) {
        nameScore = Math.max(nameScore, 70);
      } else if (hasSharedToken(qt, ruleName)) {
        nameScore = Math.max(nameScore, 50);
      }
    }
    if (nameScore === 100) reasons.push("名称匹配");
    else if (nameScore === 70) reasons.push("名称相近");
    else if (nameScore === 50) reasons.push("关键词匹配");

    const tagHit = (rule.tags ?? []).some((t) => queryTags.has(t.toLowerCase()));
    const tagScore = tagHit ? 40 : 0;
    if (tagHit) reasons.push("标签匹配");

    const catHit =
      !!rule.categoryId &&
      !!query.categoryId &&
      rule.categoryId === query.categoryId &&
      (rule.categoryId !== "other" || nameScore > 0 || tagScore > 0);
    const catScore = catHit ? 30 : 0;
    if (catHit) reasons.push("分类匹配");

    const open = openPeriodsForRule(
      rule,
      postings,
      conflicts,
      today,
      query.paidDate,
    );

    if (nameScore > 0 || tagScore > 0 || catScore > 0) {
      // Collect recently settled periods around paidDate so UI can warn against duplicate linking.
      const settledRows = postings
        .filter((p): p is ChargePosting => isPaidChargePosting(p, rule.id))
        .filter(
          (p) => p.end > query.paidDate || chargePaidDate(p) === query.paidDate,
        )
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(0, 2);
      for (const p of settledRows) {
        alreadySettled.push({
          rule,
          date: p.date,
          end: p.end,
          paidDate: chargePaidDate(p),
          reversed: p.reversed,
        });
      }
    }

    if (!open.length) continue;

    const primary = open[0];
    const expectedMine = share(primary.amountMinor, rule.shareBps);
    let amountBonus = 0;
    let amountExact = false;
    if (query.amountMinor !== undefined && query.amountMinor > 0) {
      if (
        query.amountMinor === primary.amountMinor ||
        query.amountMinor === expectedMine
      ) {
        amountBonus = 15;
        amountExact = true;
      } else {
        const ref = Math.max(1, expectedMine || primary.amountMinor);
        if (Math.abs(query.amountMinor - ref) / ref <= 0.25) amountBonus = 5;
      }
    }

    const candidate: ChargeCandidate = {
      rule,
      period: primary,
      periods: open,
      score: nameScore + tagScore + catScore + amountBonus,
      nameScore,
      amountExact,
      reasons,
      expectedMine,
    };
    allLinkable.push(candidate);

    if (nameScore > 0 || tagScore > 0 || (catScore > 0 && isGenericName)) {
      candidates.push(candidate);
    }
  }

  const byRank = (a: ChargeCandidate, b: ChargeCandidate) =>
    b.score - a.score ||
    a.period.date.localeCompare(b.period.date) ||
    a.rule.name.localeCompare(b.rule.name) ||
    a.rule.id.localeCompare(b.rule.id);

  candidates.sort(byRank);
  allLinkable.sort(byRank);

  const strong = candidates.filter(
    (c) => c.nameScore > 0 || c.reasons.includes("标签匹配"),
  );
  if (strong.length === 1) {
    return {
      mode: "auto",
      recommended: strong[0],
      candidates,
      allLinkable,
      alreadySettled,
    };
  }
  if (strong.length > 1) {
    return {
      mode: "choose",
      candidates: strong,
      allLinkable,
      alreadySettled,
    };
  }
  if (candidates.length === 1 && candidates[0].amountExact && isGenericName) {
    return {
      mode: "auto",
      recommended: candidates[0],
      candidates,
      allLinkable,
      alreadySettled,
    };
  }
  if (candidates.length > 0) {
    return {
      mode: "choose",
      candidates,
      allLinkable,
      alreadySettled,
    };
  }
  return {
    mode: "none",
    candidates: [],
    allLinkable,
    alreadySettled,
  };
}
