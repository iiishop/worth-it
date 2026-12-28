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
import { daysBetween, plusDays } from "../../domain/civil";
import { library } from "../../data/library";
import { cancelChargeShare, reverseCharge } from "../../data/posting";
import { Finance } from "./Today";
import { EyeButton } from "./Privacy";
import { PlanForm } from "./PlanForm";
import {
  plans,
  quote,
  writePlan,
  saveWithHistory,
  recordOne,
  Changed,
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
  const [id, pick] = useState(selected);
  const [editor, edit] = useState<{ seed: string; initial?: Rule }>();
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

  const rows = plans(data, today);
  const current = rows.find((row) => row.rule.id === id) ?? rows[0];
  const others = rows.filter((row) => row !== current);
  const { rule: r, next: p, history = [] } = current ?? {};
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
          ? "计划或期次已变化，请返回核对"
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
          {!front && <small>{next?.date}</small>}
        </span>
        <b>{label}</b>
        <ChevronRight size={17} />
      </button>
    );
  }
  function back() {
    if (!lock.current) close();
  }
  return (
    <>
      <Layer label="周期扣费" detail slide close={back} blocked={busy}>
        <div
          className="payPage chargeWall"
          ref={top}
          inert={!!editor || !!confirm}
        >
          <header>
            <button aria-label="返回" onClick={back}>
              <ArrowLeft />
            </button>
            <h2>周期扣费</h2>
            <EyeButton />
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
              {[current, ...others].map((row, index) => {
                const i = index - 1;
                const front = index === 0;
                return (
                  <article
                    key={row.rule.id}
                    className={
                      front
                        ? "chargeTicket"
                        : "ticketStub stub" + Math.min(i, 2)
                    }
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
                    {header(row, front)}
                    {front && (
                      <div>
                        <div className="contract">
                          <Money
                            value={p?.amountMinor ?? r.amountMinor}
                            currency={r.currency}
                            iso
                          />
                          {p && (
                            <small>
                              {converted ? (
                                <>
                                  约 <Money value={converted.amount} /> ·{" "}
                                  {converted.source}
                                </>
                              ) : (
                                "汇率待补"
                              )}
                            </small>
                          )}
                        </div>
                        <div className="tear">
                          {p ? (
                            <>
                              <b>
                                {p.date} {r.autoPost ? "自动记账" : "手动确认"}
                              </b>
                              <div>
                                我付 {r.shareBps / 100}%{" "}
                                {converted && (
                                  <>
                                    {" "}
                                    · <Money value={converted.mine} />
                                  </>
                                )}
                              </div>
                              <small>
                                覆盖 {p.date} 至 {plusDays(p.end, -1)}
                                {converted && (
                                  <>
                                    {" "}
                                    · 约 <Money value={converted.daily} daily />
                                  </>
                                )}
                              </small>
                              {p.date <= today && (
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
                                        onChange={(e) =>
                                          setRate(e.target.value)
                                        }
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
                                </>
                              )}
                              <button
                                className="soft"
                                disabled={busy}
                                onClick={() =>
                                  confirmAction(
                                    "确认跳过",
                                    "跳过 " + p.date + "，本期不记账、不分摊。",
                                    async () => {
                                      const changed = {
                                        ...r,
                                        skip: [...r.skip, p.date],
                                      };
                                      await writePlan(
                                        changed,
                                        r,
                                        today,
                                        p.date,
                                      );
                                      skipped(changed, p.date);
                                    },
                                  )
                                }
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
                          <div className="payLine">
                            <button disabled={busy} onClick={() => add("", r)}>
                              编辑计划
                            </button>
                            <label>
                              启用计划{" "}
                              <input
                                type="checkbox"
                                role="switch"
                                checked={r.active}
                                disabled={busy}
                                onChange={() =>
                                  confirmAction(
                                    "确认",
                                    r.active
                                      ? "暂停后续提醒和记账，已付服务仍按原期限分摊。"
                                      : "从 " +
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
                          <small>只影响记物，不会取消商家续费。</small>
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
              {error && <em role="alert">{error}</em>}
              {r.skip.length > 0 && (
                <section className="ticketHistory">
                  <h3>已跳过的期次</h3>
                  {r.skip.map((date) => {
                    const restore = async () => {
                      await writePlan(
                        { ...r, skip: r.skip.filter((d) => d !== date) },
                        r,
                        today,
                        date,
                      );
                    };
                    return (
                      <button
                        key={date}
                        className="soft"
                        disabled={busy}
                        onClick={() =>
                          date <= today && r.autoPost
                            ? confirmAction(
                                "确认恢复",
                                date + " 已到期，恢复后将按计划自动记账。",
                                restore,
                              )
                            : run(restore, true)
                        }
                      >
                        恢复 {date}
                      </button>
                    );
                  })}
                </section>
              )}
              {history.length > 0 && (
                <section className="ticketHistory">
                  <h3>{r.name} · 历史期次</h3>
                  <small>
                    撤销入账只冲正现金，已付服务仍按原期限分摊。未付或免租时，撤销后可取消本期分摊。
                  </small>
                  {history.map((h) => (
                    <div key={h.periodKey} className="payLine">
                      <span
                        tabIndex={h.reversed && h.refund === h.amount ? 0 : -1}
                        role="status"
                      >
                        {h.date}
                        <small>
                          {h.skipped
                            ? "已跳过"
                            : h.reversed
                              ? h.refund === h.amount
                                ? "已冲正 · 已取消分摊"
                                : "已冲正 · 保留分摊"
                              : "已记 · 未核销"}
                          {!h.skipped && (
                            <>
                              {" "}
                              ·{" "}
                              <Money
                                value={h.amount}
                                currency={h.fx?.baseCurrency}
                              />
                            </>
                          )}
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
                      {!h.reversed && !h.skipped && (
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
            </>
          )}
        </div>
        {!editor && !confirm && islands && (
          <div className="chargeDock">{islands}</div>
        )}
      </Layer>
      {editor && (
        <PlanForm
          {...editor}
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
            if (!busy) ask(undefined);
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
                <button
                  className="soft"
                  disabled={busy}
                  onClick={() => ask(undefined)}
                >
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
              <button
                className="soft"
                disabled={busy}
                onClick={() => ask(undefined)}
              >
                取消
              </button>
            )}
          </div>
        </Layer>
      )}
    </>
  );
}
