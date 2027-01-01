import { useContext, useMemo, useState } from "react";
import { CalendarCheck2, Link2, Sparkles, X } from "lucide-react";
import { Layer } from "./Layer";
import { Money } from "./Parts";
import { daysBetween, plusDays } from "../domain/civil";
import {
  cycleLabel,
  matchRecurringCandidates,
  timingLabel,
  type ChargeCandidate,
  type MatchResult,
  type OpenPeriod,
} from "../domain/recurringMatch";
import type { ItemRecord } from "../domain/model";
import { share, type RecurringChargeRecord } from "../domain/recurring";
import { Finance } from "../pages/pay/Today";
import { pulse } from "../services/haptics";
import "./recurringLink.css";

export type ShareMode = "auto" | "bill" | "mine";

export type SelectedChargeLink = {
  rule: RecurringChargeRecord;
  period: OpenPeriod;
  shareMode: ShareMode;
};

export function resolveChargeAmounts(
  rule: Pick<RecurringChargeRecord, "shareBps">,
  period: Pick<OpenPeriod, "amountMinor">,
  enteredMinor: number,
  mode: ShareMode = "auto",
): {
  amountMinor: number;
  shareBps: number;
  myOutlay: number;
  interpretedAs: "mine" | "bill";
} {
  const expectedMine = share(period.amountMinor, rule.shareBps);
  if (rule.shareBps === 10000) {
    return {
      amountMinor: enteredMinor,
      shareBps: 10000,
      myOutlay: enteredMinor,
      interpretedAs: "mine",
    };
  }
  if (mode === "bill") {
    return {
      amountMinor: enteredMinor,
      shareBps: rule.shareBps,
      myOutlay: share(enteredMinor, rule.shareBps),
      interpretedAs: "bill",
    };
  }
  if (mode === "mine") {
    if (enteredMinor === expectedMine) {
      return {
        amountMinor: period.amountMinor,
        shareBps: rule.shareBps,
        myOutlay: expectedMine,
        interpretedAs: "mine",
      };
    }
    return {
      amountMinor: enteredMinor,
      shareBps: 10000,
      myOutlay: enteredMinor,
      interpretedAs: "mine",
    };
  }
  if (enteredMinor === expectedMine) {
    return {
      amountMinor: period.amountMinor,
      shareBps: rule.shareBps,
      myOutlay: expectedMine,
      interpretedAs: "mine",
    };
  }
  return {
    amountMinor: enteredMinor,
    shareBps: rule.shareBps,
    myOutlay: share(enteredMinor, rule.shareBps),
    interpretedAs: "bill",
  };
}

export function useRecurringSelection(match: MatchResult) {
  const [manual, setManual] = useState<{
    ruleId: string;
    periodDate: string;
    shareMode: ShareMode;
  } | null>(null);
  const [dismissedSig, setDismissedSig] = useState<string | null>(null);
  const signature =
    match.candidates.map((c) => c.rule.id).join(",") ||
    match.recommended?.rule.id ||
    "";
  const dismissed =
    !manual &&
    dismissedSig !== null &&
    (dismissedSig === "*" || dismissedSig === signature);

  const selected = useMemo<SelectedChargeLink | null>(() => {
    if (manual) {
      const cand = match.allLinkable.find((c) => c.rule.id === manual.ruleId);
      const period = cand?.periods.find((p) => p.date === manual.periodDate);
      if (cand && period) {
        return {
          rule: cand.rule,
          period,
          shareMode: manual.shareMode,
        };
      }
      return null;
    }
    if (match.mode === "auto" && match.recommended && !dismissed) {
      return {
        rule: match.recommended.rule,
        period: match.recommended.period,
        shareMode: "auto",
      };
    }
    return null;
  }, [manual, dismissed, match]);

  function select(link: SelectedChargeLink) {
    setManual({
      ruleId: link.rule.id,
      periodDate: link.period.date,
      shareMode: link.shareMode,
    });
    setDismissedSig(null);
  }

  function clear() {
    setManual(null);
    setDismissedSig(signature || "*");
  }

  return { selected, dismissed, select, clear };
}

export function ExistingChargeLinker({
  item,
  categoryName,
  busy,
  disabled,
  error,
  onLink,
}: {
  item: ItemRecord;
  categoryName?: string;
  busy: boolean;
  disabled: boolean;
  error: string;
  onLink: (
    rule: RecurringChargeRecord,
    periodDate: string,
    shareMode: "mine" | "bill",
  ) => Promise<boolean>;
}) {
  const finance = useContext(Finance);
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<{
    ruleId: string;
    periodDate: string;
  } | null>(null);
  const [shareMode, setShareMode] = useState<"mine" | "bill">("mine");

  const match = useMemo<MatchResult | null>(() => {
    if (!finance) return null;
    return matchRecurringCandidates(
      finance.data.charges,
      finance.data.postings,
      finance.data.flows,
      finance.today,
      {
        name: item.name,
        note: item.note,
        categoryId: item.categoryId,
        categoryName,
        tags: item.tags,
        ownerId: item.ownerId,
        currency: item.currency,
        amountMinor: item.purchasePrice,
        paidDate: item.purchaseDate,
      },
    );
  }, [finance, item, categoryName]);

  if (
    !finance ||
    !match ||
    (match.allLinkable.length === 0 && match.alreadySettled.length === 0)
  ) {
    return null;
  }

  const pool = match.candidates.length ? match.candidates : match.allLinkable;
  const others = match.allLinkable.filter((c) => !pool.includes(c));
  const resolvedChoice = (() => {
    if (chosen) {
      const cand = match.allLinkable.find((c) => c.rule.id === chosen.ruleId);
      const period = cand?.periods.find((p) => p.date === chosen.periodDate);
      if (cand && period) return { rule: cand.rule, period };
    }
    if (match.mode === "auto" && match.recommended) {
      return {
        rule: match.recommended.rule,
        period: match.recommended.period,
      };
    }
    return null;
  })();

  const expectedMine = resolvedChoice
    ? share(resolvedChoice.period.amountMinor, resolvedChoice.rule.shareBps)
    : 0;
  const needsShareChoice =
    !!resolvedChoice &&
    resolvedChoice.rule.shareBps < 10000 &&
    item.purchasePrice !== expectedMine;
  const effectiveShareMode: "mine" | "bill" = needsShareChoice
    ? shareMode
    : "mine";
  const computedOutlay = resolvedChoice
    ? effectiveShareMode === "bill"
      ? share(item.purchasePrice, resolvedChoice.rule.shareBps)
      : item.purchasePrice
    : item.purchasePrice;

  function renderOption(c: ChargeCandidate) {
    const isCurrentRule = resolvedChoice?.rule.id === c.rule.id;
    return (
      <div
        key={c.rule.id}
        className="recurringPickerCard"
        data-selected={isCurrentRule || undefined}
      >
        <div className="recurringPickerHead">
          <strong>{c.rule.name}</strong>
          <small>
            {cycleLabel(c.rule)}
            {c.rule.shareBps < 10000
              ? ` · 本人 ${c.rule.shareBps / 100}%`
              : ""}
            {c.reasons.length ? " · " + c.reasons.join("/") : ""}
          </small>
        </div>
        <small>
          计划每期{" "}
          <Money value={c.period.amountMinor} currency={c.rule.currency} />
          {c.rule.shareBps < 10000 && (
            <>
              （我付 <Money value={c.expectedMine} currency={c.rule.currency} />
              ）
            </>
          )}
        </small>
        <div className="recurringPeriodChips">
          {c.periods.map((p) => {
            const active =
              isCurrentRule && resolvedChoice?.period.date === p.date;
            return (
              <button
                type="button"
                key={p.date}
                className="soft"
                aria-pressed={active}
                onClick={() => {
                  pulse();
                  setChosen({ ruleId: c.rule.id, periodDate: p.date });
                  setShareMode("mine");
                }}
              >
                {p.date} 期 · {timingLabel(p.timing)}（至{" "}
                {plusDays(p.end, -1)}）
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <section className="existingChargeBox">
      <small>
        {match.mode === "auto" && match.recommended
          ? `可关联未结期次：${match.recommended.rule.name} · ${match.recommended.period.date} 期（不重复扣款）`
          : match.mode === "choose"
            ? `找到 ${match.candidates.length} 个相近周期计划，可手动关联期次（不重复扣款）`
            : match.allLinkable.length > 0
              ? "可将该笔支出关联到周期账单期次，不重复扣款"
              : "相近周期期次均已记账，不可重复关联"}
      </small>
      <button
        type="button"
        className="soft"
        disabled={busy || disabled}
        onClick={() => {
          pulse();
          setChosen(
            match.mode === "auto" && match.recommended
              ? {
                  ruleId: match.recommended.rule.id,
                  periodDate: match.recommended.period.date,
                }
              : null,
          );
          setShareMode("mine");
          setOpen(true);
        }}
      >
        <Link2 size={16} aria-hidden />
        关联到周期账单
      </button>

      {open && (
        <Layer
          label="关联已有支出到周期账单"
          blocked={busy}
          close={() => {
            if (!busy) setOpen(false);
          }}
        >
          <div className="handle" />
          <header>
            <h2>关联到周期账单</h2>
            <button
              type="button"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              取消
            </button>
          </header>
          <div className="stack">
            <small>
              保留原实付日 {item.purchaseDate} 与原实付{" "}
              <Money value={item.purchasePrice} currency={item.currency} />
              ，不重复扣款；该期确认后按原服务区间分摊，不再自动记账或提醒。
            </small>
            {match.alreadySettled.length > 0 && (
              <div className="recurringSettledWarn" role="status">
                <strong>以下相近期次已记账，不可重复关联：</strong>
                {match.alreadySettled.map((s) => (
                  <span key={`${s.rule.id}-${s.date}`}>
                    {s.rule.name} · {s.date} 期（实付 {s.paidDate}
                    {s.reversed ? " · 已冲正" : ""}）
                  </span>
                ))}
              </div>
            )}
            {pool.length > 0 ? (
              <div className="recurringPickerList">
                {pool.map(renderOption)}
              </div>
            ) : (
              <p>当前币种与归属下没有可关联的未结期次。</p>
            )}
            {others.length > 0 && (
              <details>
                <summary>其他在用计划（{others.length}）</summary>
                <div className="recurringPickerList">
                  {others.map(renderOption)}
                </div>
              </details>
            )}
            {resolvedChoice && needsShareChoice && (
              <div className="recurringPickerCard">
                <small>
                  该计划本人承担 {resolvedChoice.rule.shareBps / 100}%：
                </small>
                <div className="recurringPeriodChips">
                  <button
                    type="button"
                    className="soft"
                    aria-pressed={effectiveShareMode === "mine"}
                    onClick={() => setShareMode("mine")}
                  >
                    按原实付全额计入（钱包余额不变）
                  </button>
                  <button
                    type="button"
                    className="soft"
                    aria-pressed={effectiveShareMode === "bill"}
                    onClick={() => setShareMode("bill")}
                  >
                    按 {resolvedChoice.rule.shareBps / 100}% 承担折算（本人{" "}
                    <Money
                      value={share(
                        item.purchasePrice,
                        resolvedChoice.rule.shareBps,
                      )}
                      currency={item.currency}
                    />
                    ）
                  </button>
                </div>
              </div>
            )}
            {resolvedChoice && (
              <div className="payNowSummary" role="status">
                <strong>
                  将关联：{resolvedChoice.rule.name} ·{" "}
                  {resolvedChoice.period.date} 期（
                  {timingLabel(resolvedChoice.period.timing)}）
                </strong>
                <small>
                  实付日 {item.purchaseDate} · 服务{" "}
                  {resolvedChoice.period.date} 至{" "}
                  {plusDays(resolvedChoice.period.end, -1)}（共{" "}
                  {daysBetween(
                    resolvedChoice.period.date,
                    resolvedChoice.period.end,
                  )}{" "}
                  天）
                </small>
                <small>
                  本期本人实付{" "}
                  <Money value={computedOutlay} currency={item.currency} />
                  {computedOutlay === item.purchasePrice
                    ? " · 钱包不重复扣款"
                    : " · 差额退回原付款账户"}
                  {computedOutlay !== expectedMine
                    ? " · 不改后续计划价格"
                    : ""}
                </small>
              </div>
            )}
            {error && <em role="alert">{error}</em>}
            <button
              type="button"
              className="primary"
              disabled={busy || !resolvedChoice}
              onClick={async () => {
                if (!resolvedChoice) return;
                if (
                  await onLink(
                    resolvedChoice.rule,
                    resolvedChoice.period.date,
                    effectiveShareMode,
                  )
                ) {
                  setOpen(false);
                }
              }}
            >
              {busy ? "关联中…" : "确认关联"}
            </button>
          </div>
        </Layer>
      )}
    </section>
  );
}

export function RecurringLinkBar({
  match,
  selected,
  dismissed = false,
  paidDate,
  enteredMinor,
  compact = false,
  disabled = false,
  onSelect,
  onClear,
}: {
  match: MatchResult;
  selected: SelectedChargeLink | null;
  dismissed?: boolean;
  paidDate: string;
  enteredMinor?: number;
  compact?: boolean;
  disabled?: boolean;
  onSelect: (link: SelectedChargeLink) => void;
  onClear: () => void;
}) {
  const [picking, setPicking] = useState(false);

  const showChoose = !selected && !dismissed && match.mode === "choose";

  if (
    !selected &&
    !showChoose &&
    (compact ||
      (match.allLinkable.length === 0 && match.alreadySettled.length === 0))
  ) {
    return null;
  }

  const resolved =
    selected && enteredMinor !== undefined && enteredMinor > 0
      ? resolveChargeAmounts(
          selected.rule,
          selected.period,
          enteredMinor,
          selected.shareMode,
        )
      : undefined;

  const nominalMine = selected
    ? share(selected.period.amountMinor, selected.rule.shareBps)
    : 0;
  const amountChanged =
    !!resolved &&
    !!selected &&
    resolved.myOutlay !== nominalMine &&
    enteredMinor !== undefined &&
    enteredMinor > 0;

  const serviceDays = selected
    ? daysBetween(selected.period.date, selected.period.end)
    : 0;
  const dailyEstimate =
    resolved && serviceDays > 0
      ? Math.round(resolved.myOutlay / serviceDays)
      : undefined;

  const pool = match.candidates.length ? match.candidates : match.allLinkable;
  const others = match.allLinkable.filter((c) => !pool.includes(c));

  function openPicker() {
    pulse();
    setPicking(true);
  }

  function renderCandidateCard(c: ChargeCandidate) {
    const isCurrentRule = selected?.rule.id === c.rule.id;
    return (
      <div
        key={c.rule.id}
        className="recurringPickerCard"
        data-selected={isCurrentRule || undefined}
      >
        <div className="recurringPickerHead">
          <strong>{c.rule.name}</strong>
          <small>
            {cycleLabel(c.rule)}
            {c.rule.shareBps < 10000
              ? ` · 本人 ${c.rule.shareBps / 100}%`
              : ""}
            {c.reasons.length ? " · " + c.reasons.join("/") : ""}
          </small>
        </div>
        <small>
          计划每期{" "}
          <Money value={c.period.amountMinor} currency={c.rule.currency} />
          {c.rule.shareBps < 10000 && (
            <>
              （我付 <Money value={c.expectedMine} currency={c.rule.currency} />
              ）
            </>
          )}
          {c.rule.tags?.length
            ? " · " + c.rule.tags.map((t) => "#" + t).join(" ")
            : ""}
        </small>
        <div className="recurringPeriodChips">
          {c.periods.map((p) => {
            const active = isCurrentRule && selected?.period.date === p.date;
            return (
              <button
                type="button"
                key={p.date}
                className="soft"
                aria-pressed={active}
                onClick={() => {
                  pulse();
                  onSelect({
                    rule: c.rule,
                    period: p,
                    shareMode:
                      selected?.rule.id === c.rule.id
                        ? selected.shareMode
                        : "auto",
                  });
                  setPicking(false);
                }}
              >
                {p.date} 期 · {timingLabel(p.timing)}（至{" "}
                {plusDays(p.end, -1)}）
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="recurringLinkRow">
      {selected ? (
        <>
          <div className="recurringLinkBar" role="status">
            <CalendarCheck2 size={17} aria-hidden />
            <span className="recurringLinkText">
              <strong>
                {selected.rule.name} · {selected.period.date} 期
              </strong>
              <span className="recurringLinkBadge">
                {timingLabel(selected.period.timing)}
              </span>
            </span>
            <span className="recurringLinkActions">
              <button
                type="button"
                className="soft"
                disabled={disabled}
                onClick={openPicker}
              >
                更换
              </button>
              <button
                type="button"
                className="soft"
                aria-label="取消关联周期账单"
                disabled={disabled}
                onClick={() => {
                  pulse();
                  onClear();
                }}
              >
                <X size={15} aria-hidden />
              </button>
            </span>
          </div>
          <small className="recurringLinkMeta">
            实付 {paidDate} · 服务 {selected.period.date} 至{" "}
            {plusDays(selected.period.end, -1)}
            {resolved && dailyEstimate !== undefined && (
              <>
                {" "}
                · 我付{" "}
                <Money
                  value={resolved.myOutlay}
                  currency={selected.rule.currency}
                />{" "}
                (约{" "}
                <Money
                  value={dailyEstimate}
                  currency={selected.rule.currency}
                  daily
                />
                )
              </>
            )}
            {amountChanged && (
              <>
                {" "}
                · 计划原价{" "}
                <Money value={nominalMine} currency={selected.rule.currency} />
                ，仅按本期实付，不改后续价格
              </>
            )}
          </small>
        </>
      ) : showChoose ? (
        <div className="recurringLinkBar choose" role="status">
          <Sparkles size={17} aria-hidden />
          <span className="recurringLinkText">
            <strong>
              找到 {match.candidates.length} 个周期计划，请手动选择
            </strong>
          </span>
          <span className="recurringLinkActions">
            <button
              type="button"
              className="soft"
              disabled={disabled}
              onClick={openPicker}
            >
              选择期次
            </button>
          </span>
        </div>
      ) : !compact && match.allLinkable.length > 0 ? (
        <div className="recurringLinkManual">
          <button
            type="button"
            className="soft"
            disabled={disabled}
            onClick={openPicker}
          >
            <Link2 size={15} aria-hidden />
            关联周期账单
          </button>
        </div>
      ) : null}

      {picking && (
        <Layer label="关联周期账单" close={() => setPicking(false)}>
          <div className="handle" />
          <header>
            <h2>关联周期账单</h2>
            <button type="button" onClick={() => setPicking(false)}>
              关闭
            </button>
          </header>
          <div className="stack">
            <small>
              确认保存前不会写入账本。实付日决定支出与钱包扣款，原服务区间按承担比例分摊，该期不再自动扣款或提醒。
            </small>
            {selected && selected.rule.shareBps < 10000 && (
              <div className="recurringPickerCard">
                <small>
                  当前计划本人承担 {selected.rule.shareBps / 100}
                  %，核对输入金额含义：
                </small>
                <div className="recurringPeriodChips">
                  <button
                    type="button"
                    className="soft"
                    aria-pressed={
                      resolved?.interpretedAs === "bill" ||
                      selected.shareMode === "bill"
                    }
                    onClick={() => {
                      pulse();
                      onSelect({ ...selected, shareMode: "bill" });
                    }}
                  >
                    输入为账单总额（按 {selected.rule.shareBps / 100}% 承担）
                  </button>
                  <button
                    type="button"
                    className="soft"
                    aria-pressed={
                      resolved?.interpretedAs === "mine" ||
                      selected.shareMode === "mine"
                    }
                    onClick={() => {
                      pulse();
                      onSelect({ ...selected, shareMode: "mine" });
                    }}
                  >
                    输入为本人实付
                  </button>
                </div>
              </div>
            )}
            {match.alreadySettled.length > 0 && (
              <div className="recurringSettledWarn" role="status">
                <strong>以下相近期次已记账，不可重复关联：</strong>
                {match.alreadySettled.map((s) => (
                  <span key={`${s.rule.id}-${s.date}`}>
                    {s.rule.name} · {s.date} 期（实付 {s.paidDate}
                    {s.reversed ? " · 已冲正" : ""}）
                  </span>
                ))}
              </div>
            )}
            {pool.length > 0 ? (
              <div className="recurringPickerList">
                {pool.map(renderCandidateCard)}
              </div>
            ) : (
              <p>当前币种与归属下没有可关联的未结期次。</p>
            )}
            {others.length > 0 && (
              <details>
                <summary>其他在用计划（{others.length}）</summary>
                <div className="recurringPickerList">
                  {others.map(renderCandidateCard)}
                </div>
              </details>
            )}
            {selected && (
              <button
                type="button"
                className="soft"
                onClick={() => {
                  pulse();
                  onClear();
                  setPicking(false);
                }}
              >
                取消关联，改为普通支出
              </button>
            )}
          </div>
        </Layer>
      )}
    </div>
  );
}
