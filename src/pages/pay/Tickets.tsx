import { AccountPicker } from "../../components/AccountPicker";
import {
  useLayoutEffect,
  useState,
  useContext,
  useRef,
  type ReactNode,
} from "react";

import {
  Ticket,
  ArrowLeft,
  Plus,
  House,
  Crown,
  ChevronRight,
} from "lucide-react";
import { Layer } from "../../components/Layer";
import { Money } from "../../components/Parts";
import { pulse } from "../../services/haptics";

import { changeRenewal } from "../../domain/recurring";
import { formatCurrency } from "../../domain/currency";
import { parseAmount } from "../../services/shareText";
import { daysBetween, plusDays } from "../../domain/civil";
import { library } from "../../data/library";
import { cancelChargeShare, reverseCharge } from "../../data/posting";
import { Finance } from "./Today";
import { PlanForm } from "./PlanForm";
import {
  plans,
  nextPeriod,
  readRestoreOutcome,
  restorePlan,
  quote,
  writePlan,
  saveWithHistory,
  recordOne,
  Changed,
  type Period,
  type RestoreOutcome,
  type Rule,
} from "./tickets";

export function Tickets({
  selected,
  close,
  posted,
  skipped,
  islands,
}: {
  selected: string;
  close: () => void;
  posted: (keys: string[]) => void;
  skipped: (r: Rule, date: string) => void;
  islands: ReactNode;
}) {
  const { data, today } = useContext(Finance)!;
  const rows = plans(data, today);
  // The default ticket also needs an identity before a write reorders the list.
  const [id, pick] = useState(() => selected || rows[0]?.rule.id);
  const [editor, edit] = useState<{ seed: string; initial?: Rule }>();
  const [paySheet, setPaySheet] = useState<{
    rule: Rule;
    period: Period;
    paidDate: string;
    amountText: string;
    potBalanceId?: string;
    rate: string;
  }>();
  const [confirm, ask] = useState<{
    text: string;
    label: string;
    waiver?: { date: string; restoreFocus: () => HTMLElement | null };
    run: () => Promise<void>;
  }>();
  const [manual, setManual] = useState<{ scope: string; value: string }>();
  const [error, report] = useState("");
  const [busy, working] = useState(false);
  const lock = useRef(false);

  const current = rows.find((row) => row.rule.id === id) ?? rows[0];
  const others = rows.filter((row) => row !== current);
  const { rule: r, next: p, history = [] } = current ?? {};
  const paid = history.filter((h) => !h.skipped);
  const needRate = r && p && r.currency !== data.settings.baseCurrency;
  const scope = JSON.stringify([r?.id, p?.date, data.settings.baseCurrency]);
  const [payment, choose] = useState<{ scope: string; id?: string }>();
  const paymentScope = JSON.stringify([scope, r?.currency, r?.potBalanceId]);
  const potBalanceId =
    payment?.scope === paymentScope ? payment.id : r?.potBalanceId;
  const rate = manual?.scope === scope ? manual.value : "";
  const setRate = (value: string) => setManual({ scope, value });
  const converted = r && p && quote(data, r, p, rate);
  const top = useRef<HTMLDivElement>(null);
  // Keep the focused action inside the remaining scrollport when a receipt arrives.
  useLayoutEffect(() => {
    const wall = top.current!;
    function reveal() {
      const target = document.activeElement;
      if (
        target instanceof HTMLElement &&
        wall.contains(target) &&
        target.matches(":focus-visible") &&
        !target.closest("header")
      ) {
        const rect = target.getBoundingClientRect(),
          bounds = wall.getBoundingClientRect();
        const start = Math.max(
          bounds.top,
          wall.querySelector("header")!.getBoundingClientRect().bottom,
        );
        if (rect.top < start || rect.bottom > bounds.bottom)
          wall.scrollTop +=
            rect.top -
            start -
            Math.max(0, (bounds.bottom - start - rect.height) / 2);
      }
    }
    const observer = new ResizeObserver(reveal);
    observer.observe(wall);
    wall.addEventListener("focusin", reveal);
    return () => {
      observer.disconnect();
      wall.removeEventListener("focusin", reveal);
    };
  }, []);
  function select(next: string) {
    pick(next);
    setRate("");
    report("");
    top.current?.scrollTo(0, 0);
  }
  async function run(task: () => Promise<void>, undo = false) {
    if (lock.current) return;
    lock.current = true;
    working(true);
    report("");
    try {
      await task();
      ask(undefined);
      setRate("");
      pulse(undo ? "Light" : "Success");
    } catch (e) {
      report(
        e instanceof Changed
          ? e.message || "计划或期次已变化，请返回核对"
          : "未能保存，请核对后重试",
      );
      pulse("Warning");
    } finally {
      working(false);
      lock.current = false;
    }
  }
  function add(seed: string, initial?: Rule) {
    report("");
    edit({ seed, initial });
    pulse();
  }
  function confirmAction(
    label: string,
    text: string,
    run: () => Promise<void>,
  ) {
    report("");
    ask({ label, text, run });
    pulse();
  }
  function header(row: typeof current, front: boolean) {
    const { rule, next } = row;
    const cost = !front && next && quote(data, rule, next);
    const delta = next ? daysBetween(today, next.date) : 0;
    const label = !rule.active
      ? "已暂停"
      : !next
        ? "无后续扣费"
        : delta < 0
          ? "逾期待核"
          : delta === 0
            ? "今天待核"
            : delta + " 天后";
    return (
      <button
        className="ticketHead"
        disabled={busy}
        onClick={() => {
          if (front) add("", rule);
          else {
            pulse();
            select(rule.id);
          }
        }}
      >
        <Ticket size={22} />
        <span>
          {rule.name}
          {!front && next && (
            <small>
              {next.date}
              {cost && (
                <>
                  {" "}
                  · 我付 <Money value={cost.mine} />
                </>
              )}
            </small>
          )}
        </span>
        <b>{label}</b>
        <ChevronRight size={17} />
      </button>
    );
  }
  function skipPeriod(rule: Rule, date: string) {
    const changed = { ...rule, skip: [...rule.skip, date] };
    const next = nextPeriod(changed, today, history);
    confirmAction(
      "确认跳过",
      rule.name +
        " · 跳过 " +
        date +
        "，本期不记账、不分摊。" +
        (next ? "下期 " + next.date : "没有后续扣费。"),
      async () => {
        await writePlan(changed, rule, today, date);
        skipped(changed, date);
      },
    );
  }
  function closeConfirm() {
    ask(undefined);
    report("");
  }
  async function restorePeriod(rule: Rule, date: string) {
    if (lock.current) return;
    lock.current = true;
    let outcome: RestoreOutcome;
    try {
      outcome = await readRestoreOutcome(rule, date, today);
    } catch {
      if (top.current) {
        report("未能核对当前状态，请稍后重试");
        pulse("Warning");
      }
      return;
    } finally {
      lock.current = false;
    }
    if (!top.current) return;
    const restore = async () => {
      await restorePlan(rule, date, today, outcome);
      top.current?.scrollTo(0, 0);
    };
    switch (outcome) {
      case "paused":
        confirmAction(
          "确认恢复",
          rule.name +
            " · " +
            date +
            " 在暂停期间，恢复只移除跳过标记，不补记、不分摊。",
          restore,
        );
        break;
      case "unscheduled":
        confirmAction(
          "确认恢复",
          rule.name +
            " · " +
            date +
            " 已不在当前扣费周期内，恢复只移除跳过标记，不补记、不分摊。",
          restore,
        );
        break;
      case "auto_post":
        confirmAction(
          "确认恢复",
          rule.name + " · " + date + " 已到期，恢复后将按计划自动记账。",
          restore,
        );
        break;
      case "needs_fx":
        confirmAction(
          "确认恢复",
          rule.name +
            " · " +
            date +
            " 已到期，缺少该日及之前汇率，恢复后暂不自动记账，需补汇率后手动确认。",
          restore,
        );
        break;
      case "needs_balance":
        confirmAction(
          "确认恢复",
          rule.name +
            " · " +
            date +
            " 已到期，付款账户余额不足或不可用，恢复后暂不自动记账，请核对账户后手动确认。",
          restore,
        );
        break;
      case "conflict":
        confirmAction(
          "确认恢复",
          rule.name +
            " · " +
            date +
            " 已有待核对账务记录，恢复后暂不自动记账，请先核对流水。",
          restore,
        );
        break;
      case "manual":
      case "upcoming":
        void run(restore, true);
        break;
    }
  }
  function restoreRow(rule: Rule, date: string) {
    return (
      <div className="payLine" key={date}>
        <span>已跳过 {date}</span>
        <button
          aria-label={"恢复 " + date}
          disabled={busy}
          onClick={() => restorePeriod(rule, date)}
        >
          恢复
        </button>
      </div>
    );
  }
  function back() {
    if (!lock.current) close();
  }
  function openPaySheet(rule: Rule, period: Period) {
    report("");
    setPaySheet({
      rule,
      period,
      paidDate: today,
      amountText: formatCurrency(period.amountMinor, rule.currency),
      potBalanceId,
      rate,
    });
    pulse();
  }
  const sheetMinor = paySheet
    ? parseAmount(paySheet.amountText, paySheet.rule.currency)
    : undefined;
  const sheetNeedRate =
    !!paySheet && paySheet.rule.currency !== data.settings.baseCurrency;
  const sheetValidDate =
    !!paySheet &&
    /^\d{4}-\d{2}-\d{2}$/.test(paySheet.paidDate) &&
    paySheet.paidDate <= today;
  const sheetConverted =
    paySheet && sheetValidDate && sheetMinor && sheetMinor > 0
      ? quote(
          data,
          paySheet.rule,
          paySheet.period,
          paySheet.rate,
          paySheet.paidDate,
          sheetMinor,
        )
      : undefined;
  const sheetTiming = paySheet
    ? paySheet.paidDate < paySheet.period.date
      ? "提前付款"
      : paySheet.paidDate > paySheet.period.date
        ? "逾期补记"
        : "当期付款"
    : "";
  return (
    <>
      <Layer label="周期扣费" detail slide close={back} blocked={busy}>
        <div
          className="payPage chargeWall"
          ref={top}
          inert={!!editor || !!confirm || !!paySheet}
        >
          <header>
            <button aria-label="返回" onClick={back}>
              <ArrowLeft />
            </button>
            <h2>周期扣费</h2>
            <button className="soft" onClick={() => add("")} disabled={busy}>
              <Plus size={16} />
              新增
            </button>
          </header>
          {!r ? (
            <section className="ticketEmpty">
              <Ticket size={55} />
              <h2>下一笔固定开销是什么</h2>
              <p>按服务天数，把每期自己承担的部分算进每天。</p>
              <button className="primary" onClick={() => add("房租")}>
                <House />
                记房租
              </button>
              <button className="soft" onClick={() => add("会员")}>
                <Crown />
                记会员
              </button>
              <button onClick={() => add("")}>自定义</button>
            </section>
          ) : (
            <>
              <article key={r.id} className="chargeTicket">
                {header(current, true)}
                <div>
                  {r.skip.length > 0 && (
                    <div
                      className="ticketSkipped"
                      role="status"
                      key={r.skip.at(-1)}
                    >
                      <span className="sr-only">{r.name} · </span>
                      {restoreRow(r, r.skip[r.skip.length - 1])}
                      {p && <span className="sr-only">下期 {p.date}</span>}
                    </div>
                  )}
                  {p && (
                    <div className="contract">
                      <small>
                        {(paid.length || r.skip.length) && p.date > today
                          ? "下期"
                          : "本期"}{" "}
                        · {p.date} · {r.autoPost ? "自动记账" : "手动确认"}
                      </small>
                      {converted ? (
                        <>
                          我付 <Money value={converted.mine} />
                        </>
                      ) : (
                        "汇率待补"
                      )}
                      {(needRate || r.shareBps !== 10000) && (
                        <small>
                          总额{" "}
                          <Money
                            value={p.amountMinor}
                            currency={r.currency}
                            iso
                          />{" "}
                          · 承担 {r.shareBps / 100}%{" "}
                          {needRate && converted && " · " + converted.source}
                        </small>
                      )}
                    </div>
                  )}
                  <div className="tear" key={scope}>
                    {p ? (
                      <>
                        <small>
                          服务至 {plusDays(p.end, -1)}
                          {converted && (
                            <>
                              {" "}
                              · 约 <Money value={converted.daily} daily />
                            </>
                          )}
                        </small>
                        {p.date <= today ? (
                          <>
                            <AccountPicker
                              label="本期付款账户"
                              currency={r.currency}
                              value={potBalanceId}
                              select={(id) =>
                                choose({ scope: paymentScope, id })
                              }
                            />
                            {needRate && (
                              <label>
                                手动汇率（1 {r.currency} 折{" "}
                                {data.settings.baseCurrency}）
                                <input
                                  inputMode="decimal"
                                  value={rate}
                                  onChange={(e) => setRate(e.target.value)}
                                />
                              </label>
                            )}
                            <button
                              className="primary"
                              disabled={busy || !converted}
                              onClick={() =>
                                run(async () => {
                                  posted([
                                    await recordOne(
                                      r,
                                      p,
                                      today,
                                      data.settings.baseCurrency,
                                      rate,
                                      { potBalanceId },
                                    ),
                                  ]);
                                })
                              }
                            >
                              记这一期
                            </button>
                            <button
                              className="soft"
                              disabled={busy}
                              onClick={() => openPaySheet(r, p)}
                            >
                              按实付日/金额记
                            </button>
                          </>
                        ) : (
                          <button
                            className="primary"
                            disabled={busy}
                            onClick={() => openPaySheet(r, p)}
                          >
                            提前记已付
                          </button>
                        )}
                        <button
                          className="soft"
                          disabled={busy}
                          onClick={() => skipPeriod(r, p.date)}
                        >
                          跳过 {p.date}
                        </button>
                      </>
                    ) : (
                      <p>
                        {r.active
                          ? "计划已结束或日期待核"
                          : "暂停后续提醒与记账"}
                      </p>
                    )}
                  </div>
                </div>
              </article>
              {error && <em role="alert">{error}</em>}
              <div className="payLine planControls">
                <button disabled={busy} onClick={() => add("", r)}>
                  编辑计划
                </button>
                <label>
                  {r.active ? "整份计划已启用" : "重新启用计划"}
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label="启用计划"
                    checked={r.active}
                    disabled={busy}
                    onChange={() =>
                      confirmAction(
                        "确认",
                        r.active
                          ? r.name +
                              " · 暂停后续提醒和记账，已付服务仍按原期限分摊。"
                          : r.name +
                              " · 从 " +
                              today +
                              " 恢复，暂停期间不补记。",
                        async () => {
                          await writePlan(
                            changeRenewal(r, !r.active, today),
                            r,
                            today,
                          );
                        },
                      )
                    }
                  />
                </label>
              </div>
              <small>仅管理本地记账，不影响商家续费。</small>
              {r.skip.length > 1 && (
                <details className="ticketSkipped" key={r.id + "-skips"}>
                  <summary>其他跳过的期次 · {r.skip.length - 1}</summary>
                  {r.skip
                    .slice(0, -1)
                    .reverse()
                    .map((date) => restoreRow(r, date))}
                </details>
              )}
              {paid.length > 0 && (
                <section className="ticketHistory">
                  <h3>{r.name} · 历史期次</h3>
                  <small>撤销入账只冲正现金，已付服务仍按原期限分摊。</small>
                  {paid.map((h) => (
                    <div key={h.periodKey} className="payLine">
                      <span
                        tabIndex={h.reversed && h.refund === h.amount ? 0 : -1}
                        role="status"
                      >
                        {h.date}
                        <small>
                          {h.reversed
                            ? h.refund === h.amount
                              ? "已冲正 · 已取消分摊"
                              : "已冲正 · 保留分摊"
                            : h.paidDate && h.paidDate < h.date
                              ? `已付（提前 · 实付 ${h.paidDate}）`
                              : h.paidDate && h.paidDate > h.date
                                ? `已付（补记 · 实付 ${h.paidDate}）`
                                : "已记 · 未核销"}{" "}
                          · 服务至 {plusDays(h.end, -1)} ·{" "}
                          <Money
                            value={h.amount}
                            currency={h.fx?.baseCurrency}
                          />
                        </small>
                      </span>
                      {h.reversed && h.refund !== h.amount && (
                        <button
                          className="soft"
                          disabled={busy}
                          onClick={({ currentTarget: button }) => {
                            const status =
                              button.parentElement!.querySelector<HTMLElement>(
                                '[role="status"]',
                              );
                            let saved = false;
                            report("");
                            ask({
                              label: "确认取消分摊",
                              text: r.name,
                              waiver: {
                                date: h.date,
                                restoreFocus: () =>
                                  saved || !button.isConnected
                                    ? status
                                    : button,
                              },
                              run: async () => {
                                await cancelChargeShare(library, h);
                                saved = true;
                              },
                            });
                            pulse();
                          }}
                        >
                          取消本期分摊
                        </button>
                      )}
                      {!h.reversed && (
                        <button
                          className="soft"
                          disabled={busy}
                          onClick={() =>
                            run(async () => {
                              await reverseCharge(library, h.periodKey);
                            }, true)
                          }
                        >
                          撤销入账
                        </button>
                      )}
                    </div>
                  ))}
                </section>
              )}
              {others.map((row, i) => (
                <article
                  key={row.rule.id}
                  className={"ticketStub stub" + Math.min(i, 2)}
                >
                  {i >= 2 &&
                    (i === 2 ||
                      others[i - 1].order.slice(0, 7) !==
                        row.order.slice(0, 7)) && (
                      <h3>
                        {row.next?.date.slice(0, 7) ??
                          (row.rule.active ? "已结束" : "已暂停")}
                      </h3>
                    )}
                  {header(row, false)}
                </article>
              ))}
            </>
          )}
        </div>
        {!editor && !confirm && !paySheet && islands && (
          <div className="chargeDock">{islands}</div>
        )}
      </Layer>
      {paySheet && (
        <Layer
          label="记录本期已付"
          blocked={busy}
          close={() => {
            if (!busy) {
              setPaySheet(undefined);
              report("");
            }
          }}
        >
          <div className="handle" />
          <header>
            <h2>
              已有计划付款 · {paySheet.rule.name}
            </h2>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setPaySheet(undefined);
                report("");
              }}
            >
              取消
            </button>
          </header>
          <div className="payNowSheet">
            <small>
              所属期次：{paySheet.period.date} 期（{sheetTiming}）· 原服务区间{" "}
              {paySheet.period.date} 至 {plusDays(paySheet.period.end, -1)}（
              {daysBetween(paySheet.period.date, paySheet.period.end)} 天）
            </small>
            <label>
              实付日期
              <input
                type="date"
                max={today}
                value={paySheet.paidDate}
                onChange={(e) =>
                  setPaySheet({ ...paySheet, paidDate: e.target.value })
                }
              />
            </label>
            <label>
              本期账单金额（{paySheet.rule.currency}）
              <input
                inputMode="decimal"
                value={paySheet.amountText}
                onChange={(e) =>
                  setPaySheet({ ...paySheet, amountText: e.target.value })
                }
              />
            </label>
            {sheetMinor !== undefined &&
              sheetMinor > 0 &&
              sheetMinor !== paySheet.period.amountMinor && (
                <small>
                  计划原价{" "}
                  <Money
                    value={paySheet.period.amountMinor}
                    currency={paySheet.rule.currency}
                  />
                  ，仅核对本期实付，不改后续计划价格。
                </small>
              )}
            <AccountPicker
              label="本期付款账户"
              currency={paySheet.rule.currency}
              value={paySheet.potBalanceId}
              select={(id) => setPaySheet({ ...paySheet, potBalanceId: id })}
            />
            {sheetNeedRate && (
              <label>
                手动汇率（1 {paySheet.rule.currency} 折{" "}
                {data.settings.baseCurrency}）
                <input
                  inputMode="decimal"
                  value={paySheet.rate}
                  onChange={(e) =>
                    setPaySheet({ ...paySheet, rate: e.target.value })
                  }
                />
              </label>
            )}
            <div className="payNowSummary">
              {sheetConverted ? (
                <>
                  <strong>
                    实付日 {paySheet.paidDate} · 我付{" "}
                    <Money value={sheetConverted.mine} />
                  </strong>
                  <small>
                    按原服务区间分摊，约{" "}
                    <Money value={sheetConverted.daily} daily /> · 确认后该期不再自动记账或提醒
                  </small>
                </>
              ) : (
                <small>
                  {!sheetValidDate
                    ? "实付日期不能晚于今天"
                    : !sheetMinor || sheetMinor <= 0
                      ? "请填写大于零的本期金额"
                      : "缺少该日及之前汇率，请填写手动汇率"}
                </small>
              )}
            </div>
            {error && <em role="alert">{error}</em>}
            <button
              type="button"
              className="primary"
              disabled={busy || !sheetConverted || !sheetMinor || sheetMinor <= 0}
              onClick={() =>
                run(async () => {
                  const key = await recordOne(
                    paySheet.rule,
                    paySheet.period,
                    today,
                    data.settings.baseCurrency,
                    paySheet.rate,
                    { potBalanceId: paySheet.potBalanceId },
                    {
                      paidDate: paySheet.paidDate,
                      amountMinor: sheetMinor!,
                    },
                  );
                  setPaySheet(undefined);
                  posted([key]);
                })
              }
            >
              {busy ? "保存中…" : "确认记已付"}
            </button>
          </div>
        </Layer>
      )}
      {editor && (
        <PlanForm
          {...editor}
          managed
          history={
            rows.find((row) => row.rule.id === editor.initial?.id)?.history ??
            []
          }
          data={data}
          today={today}
          busy={busy}
          error={error}
          close={() => {
            edit(undefined);
            report("");
          }}
          save={(rule, priceFrom) =>
            run(async () => {
              if (!editor.initial && rule.firstDue < today)
                posted(
                  await saveWithHistory(
                    rule,
                    today,
                    data.settings.baseCurrency,
                  ),
                );
              else
                await writePlan(
                  rule,
                  editor.initial,
                  today,
                  undefined,
                  priceFrom,
                );
              edit(undefined);
              select(rule.id);
            })
          }
        />
      )}
      {confirm && (
        <Layer
          label="确认操作"
          restoreFocus={confirm.waiver?.restoreFocus}
          blocked={busy}
          close={() => {
            if (!busy) closeConfirm();
          }}
        >
          <div className={confirm.waiver ? "waiverConfirm" : "stack"}>
            {confirm.waiver ? (
              <>
                <div className="waiverCopy">
                  <h2>
                    {confirm.text} · {confirm.waiver.date}
                  </h2>
                  <p>
                    本期未付？成本将归零，无法撤销。保留流水与冲正，不补记，不影响其他期次。
                  </p>
                </div>
                <button className="soft" disabled={busy} onClick={closeConfirm}>
                  保留分摊
                </button>
              </>
            ) : (
              <h2>{confirm.text}</h2>
            )}
            {error && <em role="alert">{error}</em>}
            <button
              className={confirm.waiver ? "danger" : "primary"}
              disabled={busy}
              onClick={() => run(confirm.run)}
            >
              {confirm.label}
            </button>
            {!confirm.waiver && (
              <button className="soft" disabled={busy} onClick={closeConfirm}>
                取消
              </button>
            )}
          </div>
        </Layer>
      )}
    </>
  );
}
