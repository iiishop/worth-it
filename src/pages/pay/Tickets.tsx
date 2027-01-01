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
import { PlanForm } from "./PlanForm";
import {
  plans,
  archivedPlans,
  planIdentity,
  cadenceLabel,
  nextPeriod,
  readRestoreOutcome,
  restorePlan,
  readDeletePreview,
  previewEndPlan,
  endPlan,
  deletePlan,
  quote,
  writePlan,
  saveWithHistory,
  recordOne,
  Changed,
  type RestoreOutcome,
  type Rule,
  type Charge,
} from "./tickets";

type ConfirmMeta = {
  plan: string;
  status?: string;
  next: string;
  history: string;
  note?: string;
};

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
  const symbol = data.settings.currencySymbol;
  const rows = plans(data, today);
  const archived = archivedPlans(data, today);
  // The default ticket also needs an identity before a write reorders the list.
  const [id, pick] = useState<string | undefined>(
    () => selected || rows[0]?.rule.id,
  );
  const [editor, edit] = useState<{ seed: string; initial?: Rule }>();
  const [endDialog, setEndDialog] = useState<{ rule: Rule; value: string }>();
  const [notice, setNotice] = useState("");
  const [confirm, ask] = useState<{
    text: string;
    label: string;
    dialogLabel?: string;
    danger?: boolean;
    meta?: ConfirmMeta;
    waiver?: { date: string; restoreFocus: () => HTMLElement | null };
    run: () => Promise<void>;
  }>();
  const [manual, setManual] = useState<{ scope: string; value: string }>();
  const [error, report] = useState("");
  const [busy, working] = useState(false);
  const lock = useRef(false);

  const selectedActive = rows.find((row) => row.rule.id === id);
  const selectedArchived = !selectedActive
    ? archived.find((row) => row.rule.id === id)
    : undefined;
  const current = selectedActive ?? (selectedArchived ? undefined : rows[0]);
  const others = current ? rows.filter((row) => row !== current) : rows;
  const { rule: r, next: p, history = [] } = current ?? {};
  const paid = history.filter((h) => !h.skipped);
  const nameCounts = new Map<string, number>();
  for (const row of rows)
    nameCounts.set(row.rule.name, (nameCounts.get(row.rule.name) ?? 0) + 1);
  const hasDuplicateName = (name: string) => (nameCounts.get(name) ?? 0) > 1;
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
    setNotice("");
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
      setEndDialog(undefined);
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
    setNotice("");
    edit({ seed, initial });
    pulse();
  }
  function confirmAction(
    label: string,
    text: string,
    runAction: () => Promise<void>,
    options?: {
      dialogLabel?: string;
      danger?: boolean;
      meta?: ConfirmMeta;
    },
  ) {
    report("");
    ask({ label, text, run: runAction, ...options });
    pulse();
  }
  function openPauseConfirm(
    rule: Rule,
    next: typeof p,
    paidRows: Charge[],
  ) {
    const pausing = rule.active;
    const prepaidCount = paidRows.filter((h) => h.date > today).length;
    confirmAction(
      "确认",
      pausing
        ? `${rule.name} · 暂停后续提醒和记账`
        : `${rule.name} · 从 ${today} 恢复计划`,
      async () => {
        await writePlan(changeRenewal(rule, !rule.active, today), rule, today);
        setNotice(
          pausing
            ? `已暂停「${rule.name}」，可随时恢复`
            : `已恢复「${rule.name}」，暂停期间不补记`,
        );
      },
      {
        meta: {
          plan: planIdentity(rule, symbol),
          next: pausing
            ? next
              ? `暂停 ${next.date} 及之后的提醒与自动记账，可随时恢复。`
              : "暂停后续提醒与自动记账，可随时恢复。"
            : `从 ${today} 起恢复，暂停期间的期次不补记。`,
          history:
            paidRows.length > 0
              ? `已有 ${paidRows.length} 期已付历史全部保留${prepaidCount ? `（含 ${prepaidCount} 期服务尚未开始）` : ""}，流水、钱包与原期限分摊不变。`
              : "尚无已付历史，不影响钱包或其他同名计划。",
          note: "仅作用于本地记账，不影响商家续费。",
        },
      },
    );
  }
  function openEndSheet(rule: Rule) {
    report("");
    setNotice("");
    const suggested =
      rule.endInclusive ?? (today >= rule.firstDue ? today : rule.firstDue);
    setEndDialog({ rule, value: suggested });
    pulse();
  }
  async function openDeleteConfirm(rule: Rule) {
    if (lock.current) return;
    lock.current = true;
    report("");
    let preview;
    try {
      preview = await readDeletePreview(rule, today);
    } catch {
      if (top.current) {
        report("未能核对计划历史，请稍后重试");
        pulse("Warning");
      }
      return;
    } finally {
      lock.current = false;
    }
    if (!top.current) return;
    const statusText = !rule.active
      ? "已暂停"
      : rule.endInclusive
        ? `启用中 · 截止 ${rule.endInclusive}`
        : "启用中";
    const nextText = preview.next
      ? `停止 ${preview.next.date} 及之后所有未来提醒与自动记账。`
      : !rule.active
        ? "原已暂停，删除后彻底停止后续提醒与记账，不再恢复。"
        : "无待扣后续期次，确认后移出在用列表。";
    const historyText = preview.hasHistory
      ? `已有 ${preview.paidCount} 期已付历史${
          preview.prepaidDates.length
            ? `（含 ${preview.prepaidDates.length} 期已提前支付但服务尚未开始：${preview.prepaidDates.join("、")}，到期后仍按原服务区间分摊）`
            : ""
        }。将移出在用列表，保留既有账目、钱包余额、已付分摊与追溯关系，不影响其他同名计划。冲正和取消分摊仍在对应期次单独处理。`
      : "未产生已付历史，将直接彻底删除整份计划；不影响钱包余额或其他同名计划。";
    confirmAction(
      preview.hasHistory ? "确认删除并保留历史" : "确认删除",
      preview.hasHistory
        ? `删除「${rule.name}」并保留已付历史？`
        : `直接删除「${rule.name}」？`,
      async () => {
        const outcome = await deletePlan(rule, today, preview.hasHistory);
        const remaining = rows.find((row) => row.rule.id !== rule.id);
        pick(remaining?.rule.id);
        setNotice(
          outcome === "deleted"
            ? `已删除「${rule.name}」（未产生已付历史）`
            : `已移出「${rule.name}」，停止未来提醒和自动记账，既有账目与分摊已保留`,
        );
        top.current?.scrollTo(0, 0);
      },
      {
        dialogLabel: "确认删除计划",
        danger: true,
        meta: {
          plan: planIdentity(rule, symbol),
          status: statusText,
          next: nextText,
          history: historyText,
          note: "仅作用于本地记账，不影响商家续费。",
        },
      },
    );
  }
  function header(row: NonNullable<typeof current>, front: boolean) {
    const { rule, next } = row;
    const cost = !front && next && quote(data, rule, next);
    const duplicate = hasDuplicateName(rule.name);
    const delta = next ? daysBetween(today, next.date) : 0;
    const label = !rule.active
      ? "已暂停"
      : !next
        ? rule.endInclusive
          ? "已结束"
          : "无后续扣费"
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
          <span className="ticketTitle">{rule.name}</span>
          {front && (duplicate || rule.endInclusive) && (
            <small>
              {planIdentity(rule, symbol)}
              {rule.endInclusive ? ` · 截止 ${rule.endInclusive}` : ""}
            </small>
          )}
          {!front && next && (
            <small>
              {next.date}
              {cost && (
                <>
                  {" "}
                  · 我付 <Money value={cost.mine} />
                </>
              )}
              {duplicate && ` · ${cadenceLabel(rule)} · 首扣 ${rule.firstDue}`}
            </small>
          )}
          {!front && !next && (
            <small>
              {planIdentity(rule, symbol)}
              {rule.endInclusive ? ` · 截止 ${rule.endInclusive}` : ""}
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
  function renderHistory(rule: Rule, paidRows: Charge[]) {
    if (!paidRows.length) return null;
    return (
      <section className="ticketHistory">
        <h3>{rule.name} · 历史期次</h3>
        <small>撤销入账只冲正现金，已付服务仍按原期限分摊。</small>
        {paidRows.map((h) => (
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
                  : h.date > today
                    ? `已提前付 · 服务 ${h.date} 起`
                    : "已记 · 未核销"}{" "}
                · <Money value={h.amount} currency={h.fx?.baseCurrency} />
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
                    text: rule.name,
                    waiver: {
                      date: h.date,
                      restoreFocus: () =>
                        saved || !button.isConnected ? status : button,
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
    );
  }
  function renderArchivedList() {
    if (!archived.length) return null;
    return (
      <details
        className="archivedPlans"
        open={!rows.length && !selectedArchived}
      >
        <summary>已删除计划（保留历史）· {archived.length}</summary>
        {archived.map((row) => (
          <button
            key={row.rule.id}
            className="archivedPlanRow"
            disabled={busy}
            onClick={() => {
              pulse();
              select(row.rule.id);
            }}
          >
            <span>
              <b>{row.rule.name}</b>
              <small>
                已于 {row.rule.deletedAt} 移出 · {row.paidCount} 期已付
                {row.prepaidDates.length > 0
                  ? `（含 ${row.prepaidDates.length} 期服务未开始）`
                  : ""}
                {" · "}
                {planIdentity(row.rule, symbol)}
              </small>
            </span>
            <ChevronRight size={17} />
          </button>
        ))}
      </details>
    );
  }
  const endPreview = endDialog
    ? previewEndPlan(
        endDialog.rule,
        endDialog.value,
        rows.find((row) => row.rule.id === endDialog.rule.id)?.history ?? [],
        today,
      )
    : undefined;
  function back() {
    if (!lock.current) close();
  }
  return (
    <>
      <Layer label="周期扣费" detail slide close={back} blocked={busy}>
        <div
          className="payPage chargeWall"
          ref={top}
          inert={!!editor || !!confirm || !!endDialog}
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
          {notice && (
            <p className="planNotice" role="status">
              {notice}
            </p>
          )}
          {selectedArchived ? (
            <>
              <article
                key={selectedArchived.rule.id}
                className="chargeTicket archivedTicket"
              >
                <div className="ticketHead archivedHead">
                  <Ticket size={22} />
                  <span>
                    <span className="ticketTitle">
                      {selectedArchived.rule.name}
                    </span>
                    <small>{planIdentity(selectedArchived.rule, symbol)}</small>
                  </span>
                  <b className="archivedBadge">已删除 · 保留历史</b>
                </div>
                <div className="tear">
                  <p>
                    已于 {selectedArchived.rule.deletedAt}{" "}
                    移出在用列表，已停止未来提醒和自动记账。
                  </p>
                  <small>
                    既有账目、钱包余额与已付分摊均已保留；冲正和取消分摊可在下方对应期次单独处理。仅作用于本地记账。
                  </small>
                  {rows.length > 0 && (
                    <button
                      className="soft"
                      disabled={busy}
                      onClick={() => select(rows[0].rule.id)}
                    >
                      返回在用计划
                    </button>
                  )}
                </div>
              </article>
              {error && <em role="alert">{error}</em>}
              {renderHistory(
                selectedArchived.rule,
                selectedArchived.history.filter((h) => !h.skipped),
              )}
              {renderArchivedList()}
            </>
          ) : !r ? (
            <>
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
              {renderArchivedList()}
            </>
          ) : (
            <>
              <article key={r.id} className="chargeTicket">
                {header(current!, true)}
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
                          </>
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
              <section className="planManage" aria-label="计划管理">
                <div className="planManageHead">
                  <h3>计划管理</h3>
                  <small>针对整份计划，仅管理本地记账，不影响商家续费。</small>
                </div>
                <div className="payLine planControls">
                  <label>
                    <span>
                      {r.active ? "整份计划已启用" : "重新启用计划"}
                      <small>
                        {r.active
                          ? "暂停后可随时恢复，不影响已付历史"
                          : "已暂停，恢复时暂停期间不补记"}
                      </small>
                    </span>
                    <input
                      type="checkbox"
                      role="switch"
                      aria-label="启用计划"
                      checked={r.active}
                      disabled={busy}
                      onChange={() => openPauseConfirm(r, p, paid)}
                    />
                  </label>
                </div>
                <div className="planActionRow">
                  <button
                    className="soft"
                    disabled={busy}
                    onClick={() => openEndSheet(r)}
                  >
                    {r.endInclusive ? "调整结束日" : "结束计划"}
                  </button>
                  <button
                    className="soft"
                    disabled={busy}
                    onClick={() => add("", r)}
                  >
                    编辑计划
                  </button>
                  <button
                    className="danger"
                    disabled={busy}
                    onClick={() => void openDeleteConfirm(r)}
                  >
                    删除计划
                  </button>
                </div>
                {r.endInclusive && (
                  <small className="planEndHint">
                    当前结束日：{r.endInclusive}（含当天），到期后停止续期。
                  </small>
                )}
              </section>
              {r.skip.length > 1 && (
                <details className="ticketSkipped" key={r.id + "-skips"}>
                  <summary>其他跳过的期次 · {r.skip.length - 1}</summary>
                  {r.skip
                    .slice(0, -1)
                    .reverse()
                    .map((date) => restoreRow(r, date))}
                </details>
              )}
              {renderHistory(r, paid)}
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
              {renderArchivedList()}
            </>
          )}
        </div>
        {!editor && !confirm && !endDialog && islands && (
          <div className="chargeDock">{islands}</div>
        )}
      </Layer>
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
          onDelete={
            editor.initial && !editor.initial.deletedAt
              ? () => {
                  const target = editor.initial!;
                  edit(undefined);
                  report("");
                  void openDeleteConfirm(target);
                }
              : undefined
          }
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
      {endDialog && endPreview && (
        <Layer
          label="结束计划"
          blocked={busy}
          close={() => {
            if (!busy) {
              setEndDialog(undefined);
              report("");
            }
          }}
        >
          <div className="stack planEndSheet planSheetBody">
            <h2>结束「{endDialog.rule.name}」</h2>
            <small>{planIdentity(endDialog.rule, symbol)}</small>
            <label>
              结束日（含当天）
              <input
                type="date"
                min={endDialog.rule.firstDue}
                value={endDialog.value}
                disabled={busy}
                onChange={(e) => {
                  report("");
                  setEndDialog({ ...endDialog, value: e.target.value });
                }}
              />
            </label>
            {endDialog.rule.endInclusive && endDialog.value !== "" && (
              <button
                type="button"
                className="soft"
                disabled={busy}
                onClick={() => {
                  report("");
                  setEndDialog({ ...endDialog, value: "" });
                }}
              >
                清除结束日（恢复长期有效）
              </button>
            )}
            {!endPreview.valid ? (
              <em role="alert">{endPreview.reason}</em>
            ) : (
              <dl className="planConfirmMeta">
                <div>
                  <dt>影响的后续期次</dt>
                  <dd>
                    {endPreview.cleared
                      ? `清除结束日后恢复长期有效${
                          endPreview.nextAfterChange
                            ? `，下期 ${endPreview.nextAfterChange.date}`
                            : ""
                        }。`
                      : `截止至 ${endDialog.value}（含当天）${
                          endPreview.nextAfterChange
                            ? `，下期仍保留 ${endPreview.nextAfterChange.date}`
                            : "，截止日后无待扣期次"
                        }${
                          endPreview.firstStopped
                            ? `；${endPreview.firstStopped} 起停止提醒与自动记账。`
                            : "。"
                        }`}
                  </dd>
                </div>
                <div>
                  <dt>历史数据去向</dt>
                  <dd>
                    {endPreview.paidCount > 0
                      ? `已有 ${endPreview.paidCount} 期已付历史全部保留，不删除流水、不变更钱包、不取消分摊。${
                          endPreview.prepaidDates.length
                            ? `含 ${endPreview.prepaidDates.length} 期已提前支付但服务尚未开始（${endPreview.prepaidDates.join("、")}），到期后仍按原服务区间分摊。`
                            : ""
                        }`
                      : "当前无已付历史，仅作用于本地记账，不影响商家续费。"}
                  </dd>
                </div>
              </dl>
            )}
            {error && <em role="alert">{error}</em>}
            <button
              className="primary"
              disabled={busy || !endPreview.valid}
              onClick={() =>
                run(async () => {
                  const target = endDialog.rule;
                  const nextEnd = endDialog.value || undefined;
                  await endPlan(target, nextEnd, today);
                  setNotice(
                    nextEnd
                      ? `已将「${target.name}」结束日设为 ${nextEnd}（含当天）`
                      : `已清除「${target.name}」结束日`,
                  );
                })
              }
            >
              {endDialog.value ? "确认结束" : "确认清除结束日"}
            </button>
            <button
              className="soft"
              disabled={busy}
              onClick={() => {
                setEndDialog(undefined);
                report("");
              }}
            >
              取消
            </button>
          </div>
        </Layer>
      )}
      {confirm && (
        <Layer
          label={confirm.dialogLabel ?? "确认操作"}
          restoreFocus={confirm.waiver?.restoreFocus}
          blocked={busy}
          close={() => {
            if (!busy) closeConfirm();
          }}
        >
          <div className={confirm.waiver ? "waiverConfirm" : "stack planSheetBody"}>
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
              <>
                <h2>{confirm.text}</h2>
                {confirm.meta && (
                  <dl className="planConfirmMeta">
                    <div>
                      <dt>计划信息</dt>
                      <dd>{confirm.meta.plan}</dd>
                    </div>
                    {confirm.meta.status && (
                      <div>
                        <dt>当前状态</dt>
                        <dd>{confirm.meta.status}</dd>
                      </div>
                    )}
                    <div>
                      <dt>影响的后续期次</dt>
                      <dd>{confirm.meta.next}</dd>
                    </div>
                    <div>
                      <dt>历史数据去向</dt>
                      <dd>{confirm.meta.history}</dd>
                    </div>
                    {confirm.meta.note && (
                      <div>
                        <dt>适用范围</dt>
                        <dd>{confirm.meta.note}</dd>
                      </div>
                    )}
                  </dl>
                )}
              </>
            )}
            {error && <em role="alert">{error}</em>}
            <button
              className={confirm.waiver || confirm.danger ? "danger" : "primary"}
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
