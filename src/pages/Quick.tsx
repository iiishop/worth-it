import { onBackground } from "../components/onBackground";
import {
  AccountPicker,
  usePayment,
  useSlots,
} from "../components/AccountPicker";
import { Rate, Unit, useQuote } from "../components/Exchange";
import { converted } from "./workflow";
import { FlowChoice } from "./FlowChoice";
import {
  actionLabel,
  defaultSelection,
  makeFlow,
  flowNames,
} from "./flowDraft";
import type { CashFlowRecord } from "../domain/cashflow";
import { type Currency } from "../domain/currency";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Finance } from "./pay/Today";
import { matchRecurringCandidates } from "../domain/recurringMatch";
import {
  RecurringLinkBar,
  resolveChargeAmounts,
  useRecurringSelection,
} from "../components/RecurringLinkBar";
import type { SettleChargeInput } from "../data/posting";
import { motion, useIsPresent } from "motion/react";
import { cardExpandSpring, useQuiet } from "../theme/motion";
import "./quickCommit.css";
import { CreditCard, Delete, Plus } from "lucide-react";
import { Choice, Money, Display } from "../components/Parts";
import { useWorkspacePaused } from "../components/PrivateSurface";
import { Layer, useBack } from "../components/Layer";
import { OwnerChoice } from "./Labels";
import { shanghaiDate, shanghaiTime } from "../domain/civil";
import { itemSchema, type ItemRecord, type QuickPreset } from "../domain/model";
import { parseAmount } from "../services/shareText";
import { pulse } from "../services/haptics";

export const presets: Record<QuickPreset, string> = {
  breakfast: "早餐",
  lunch: "午餐",
  dinner: "晚餐",
  coffee: "咖啡奶茶",
  snack: "零食",
  daily: "日用品",
  transport: "交通",
  other: "其他",
};
export const kinds = { durable: "好物", consumable: "消耗", instant: "账本" };
export type Kind = keyof typeof kinds;
export function Scenes({
  value,
  select,
  order = Object.keys(presets) as QuickPreset[],
}: {
  value?: QuickPreset;
  select: (s: QuickPreset) => void;
  order?: QuickPreset[];
}) {
  return (
    <Choice
      label="场景"
      options={order.map((s) => [s, presets[s]])}
      value={value ?? ""}
      select={(s) => select(s as QuickPreset)}
    />
  );
}

// The sheet mounts under the held pointer. Chromium can retarget its
// compatibility click to a field even when the button captured pointerup.
function consumeRelease(pointerId: number) {
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  const clear = () => controller.abort();
  window.addEventListener("pointerdown", clear, options);
  window.addEventListener("pointercancel", clear, options);
  window.addEventListener("blur", clear, options);
  window.addEventListener("touchend", (e) => e.preventDefault(), {
    ...options,
    passive: false,
    once: true,
  });
  window.addEventListener(
    "pointerup",
    (e) => {
      if (e.pointerId !== pointerId) return;
      window.addEventListener(
        "click",
        (click) => {
          if (!click.detail) return;
          click.preventDefault();
          click.stopPropagation();
          clear();
        },
        options,
      );
      window.setTimeout(clear, 350);
    },
    options,
  );
}

export function Add({
  label,
  short,
  long,
}: {
  label: string;
  short: () => void;
  long: () => void;
}) {
  const pending = useRef<{
    id: number;
    x: number;
    y: number;
    timer: number;
  } | null>(null);
  const [holding, hold] = useState(false);
  const suppress = useRef(false);
  function cancel() {
    if (!pending.current) return;
    clearTimeout(pending.current.timer);
    pending.current = null;
    suppress.current = true;
    hold(false);
  }
  const present = useIsPresent();
  const quiet = useQuiet();
  useLayoutEffect(() => {
    if (!present) cancel();
  }, [present]);
  useBack(cancel, present && holding);
  useEffect(() => {
    window.addEventListener("blur", cancel);
    document.addEventListener("visibilitychange", cancel);
    return () => {
      cancel();
      window.removeEventListener("blur", cancel);
      document.removeEventListener("visibilitychange", cancel);
    };
  }, []);
  // Collapse the gap and the 56px slot together, keeping the button round.
  const hidden = { marginLeft: -56, opacity: 0, scale: quiet ? 1 : 0.9 };
  return (
    <motion.button
      initial={quiet ? false : hidden}
      hidden={quiet && !present}
      animate={{ marginLeft: 14, opacity: 1, scale: 1 }}
      exit={hidden}
      transition={
        quiet
          ? { duration: 0 }
          : {
              ...cardExpandSpring,
              opacity: { duration: present ? 0.2 : 0.14, ease: "easeOut" },
            }
      }
      disabled={!present}
      aria-hidden={!present}
      className="primary add"
      aria-label={label}
      data-holding={holding}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (!present || !e.isPrimary || e.button !== 0) return;
        suppress.current = false;
        e.currentTarget.setPointerCapture(e.pointerId);
        hold(true);
        pending.current = {
          id: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          timer: window.setTimeout(() => {
            cancel();
            consumeRelease(e.pointerId);
            long();
          }, 400),
        };
      }}
      onPointerMove={(e) => {
        const p = pending.current,
          b = e.currentTarget.getBoundingClientRect();
        if (
          p?.id === e.pointerId &&
          (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10 ||
            e.clientX < b.left ||
            e.clientX > b.right ||
            e.clientY < b.top ||
            e.clientY > b.bottom)
        )
          cancel();
      }}
      onLostPointerCapture={cancel}
      onPointerCancel={cancel}
      onPointerUp={(e) => {
        if (pending.current?.id === e.pointerId) {
          cancel();
          suppress.current = false;
        }
      }}
      onClick={(e) => {
        if (!e.detail || !suppress.current) short();
      }}
    >
      <Plus size={28} />
    </motion.button>
  );
}

export function calculate(expression: string, currency: Currency = "CNY") {
  if (!expression || /[.+-]$/.test(expression)) return;
  let total = 0;
  for (const term of expression.split(/(?=[+-])/)) {
    const cents = parseAmount(term.replace(/^[+-]/, ""), currency);
    if (cents === undefined) return;
    total += term.startsWith("-") ? -cents : cents;
    if (!Number.isSafeInteger(total)) return;
  }
  return total;
}
export function quickDraft(
  items: ItemRecord[],
  baseCurrency: Currency = "CNY",
) {
  const counts = new Map<QuickPreset, number>();
  for (const i of items)
    if (i.itemKind === "instant" && i.quickPreset)
      counts.set(i.quickPreset, (counts.get(i.quickPreset) ?? 0) + 1);
  const order = (Object.keys(presets) as QuickPreset[]).sort(
    (a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0),
  );
  return {
    order,
    paymentChoices: {} as Record<string, string | null>,
    selection: defaultSelection,
    baseCurrency,
    currency: baseCurrency,
    manualRate: undefined as string | undefined,
    id: crypto.randomUUID(),
    date: shanghaiDate(Date.now()),
    scene: undefined as QuickPreset | undefined,
    expression: "",
    note: "",
    ownerId: "self",
  };
}
export type QuickDraft = ReturnType<typeof quickDraft>;
export function Quick({
  initial,
  today,
  refreshDay,
  busy,
  error,
  close,
  saveFlow,
  saveLinkedCharge,
  save,
  waiting,
}: {
  initial: QuickDraft;
  today: string;
  refreshDay: (day: string) => void;
  busy: boolean;
  error: string;
  waiting: boolean;
  close: (d?: QuickDraft) => void;
  saveFlow: (row: CashFlowRecord, rect: DOMRect) => Promise<boolean>;
  saveLinkedCharge?: (
    input: Omit<SettleChargeInput, "today" | "baseCurrency">,
    rect: DOMRect,
  ) => Promise<boolean>;
  save: (row: ItemRecord, rect: DOMRect) => Promise<boolean>;
}) {
  const [d, set] = useState(initial),
    [warn, report] = useState(""),
    [writing, write] = useState(false),
    [confirmed, confirm] = useState("");
  const { owners, categories } = useContext(Display);
  const repeat = useRef<{ pointer: number; timer: number } | null>(null),
    erased = useRef(false);

  const note = useRef<HTMLInputElement>(null);
  const { baseCurrency } = d;
  const { direction } = d.selection;
  const living = direction === "living";
  const label = actionLabel(d.selection);
  const { currency } = d;
  const side = direction === "income" ? "收款账户" : "付款账户";
  const keyForSlot = side + currency;
  const potBalanceId = usePayment(currency, d.paymentChoices[keyForSlot]);
  const slots = useSlots();
  const payment = slots.find(
    (s) => s.id === potBalanceId && s.currency === currency,
  );
  const unavailable = !!potBalanceId && !payment;
  const amount = calculate(d.expression, currency);
  const reference = useQuote(currency, baseCurrency, d.date);
  const rate =
    currency === baseCurrency ? "1" : (d.manualRate ?? reference?.rate);
  const finance = useContext(Finance);
  const recurringMatch = useMemo(() => {
    if (!living || !finance) {
      return {
        mode: "none" as const,
        candidates: [],
        allLinkable: [],
        alreadySettled: [],
      };
    }
    return matchRecurringCandidates(
      finance.data.charges,
      finance.data.postings,
      finance.data.flows,
      finance.today,
      {
        name: d.scene ? presets[d.scene] : "",
        note: d.note,
        categoryId: d.scene === "daily" ? "daily" : undefined,
        ownerId: d.ownerId,
        currency,
        amountMinor: amount,
        paidDate: d.date,
        ignoreGenericSceneName: true,
      },
    );
  }, [living, finance, d.scene, d.note, d.ownerId, currency, amount, d.date]);
  const {
    selected: recurringLink,
    dismissed: recurringDismissed,
    select: selectRecurringLink,
    clear: clearRecurringLink,
  } = useRecurringSelection(recurringMatch);
  const linkedSummary =
    recurringLink && amount !== undefined && amount > 0
      ? resolveChargeAmounts(
          recurringLink.rule,
          recurringLink.period,
          amount,
          recurringLink.shareMode,
        )
      : undefined;
  const old = d.date !== today && confirmed !== today;
  const destination =
    (currency === "JPY" ? "日元不使用小数 · " : "") +
    (direction === "living"
      ? recurringLink
        ? `将关联 ${recurringLink.rule.name} · ${recurringLink.period.date} 期`
        : "将记入账本"
      : flowNames[d.selection[direction]]) +
    " · 上海 " +
    d.date;
  const problem = unavailable
    ? "账户不可用，请重选"
    : old
      ? "请选择入账日期"
      : currency === "JPY" && d.expression.includes(".")
        ? "日元不使用小数 · 请改金额或换回原币"
        : amount === undefined
          ? d.expression && !/[.+-]$/.test(d.expression)
            ? "金额超出范围"
            : "请补全金额"
          : amount < 0
            ? "合计不能为负数"
            : converted(amount, currency, baseCurrency, rate) === undefined
              ? "请检查汇率与折算金额"
              : (!living || !!recurringLink) && amount === 0
                ? "金额必须大于零"
                : living && !d.scene && !recurringLink
                  ? "请选择场景"
                  : !owners.some((o) => o.id === d.ownerId)
                    ? "请重新选择归属"
                    : "";
  const present = useIsPresent();
  const paused = useWorkspacePaused() || !present || busy;
  function key(k: string) {
    if (busy || (k === "." && currency === "JPY")) return;
    pulse("Light", "key" + k);
    report("");
    set((prev) => {
      let text = prev.expression;
      const last = text.split(/[+-]/).at(-1)!;
      if (k === "退格") text = text.slice(0, -1);
      else if (k === "清空") text = "";
      else if (k === "+" || k === "-") {
        if (text && !text.endsWith(".")) text = text.replace(/[+-]$/, "") + k;
      } else if (k === ".") {
        if (!last.includes(".")) text += last ? "." : "0.";
      } else if (!/\.\d{2}$/.test(last)) text += k;
      return { ...prev, expression: text };
    });
    if (
      (k === "." && d.expression.split(/[+-]/).at(-1)?.includes(".")) ||
      (/^\d$/.test(k) && /\.\d{2}$/.test(d.expression))
    )
      report("金额最多两位小数");
  }
  useLayoutEffect(() => {
    if (paused) return;
    function press(e: KeyboardEvent) {
      if (
        !writing &&
        !document.querySelector(".fxPortal") &&
        !e.isComposing &&
        !e.ctrlKey &&
        !e.metaKey &&
        /^(?:[0-9.+-]|Backspace)$/.test(e.key)
      ) {
        e.preventDefault();
        key(e.key === "Backspace" ? "退格" : e.key);
      }
    }
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  });
  function stop() {
    if (repeat.current) clearTimeout(repeat.current.timer);
    repeat.current = null;
  }
  function release(e: React.PointerEvent) {
    if (repeat.current?.pointer === e.pointerId) stop();
  }
  useLayoutEffect(() => {
    if (paused) return;
    function interrupt() {
      if (repeat.current) erased.current = true;
      stop();
    }
    window.addEventListener("blur", interrupt);
    const remove = onBackground(interrupt);
    return () => {
      interrupt();
      window.removeEventListener("blur", interrupt);
      remove();
    };
  }, [paused]);
  function back() {
    if (busy) return;
    if (writing) {
      note.current?.blur();
      return;
    }
    close(
      !living ||
        d.currency !== baseCurrency ||
        d.expression ||
        d.scene ||
        d.note ||
        Object.keys(d.paymentChoices).length > 0 ||
        d.ownerId !== "self"
        ? d
        : undefined,
    );
  }
  const submitting = useRef(false);
  async function submit(rect: DOMRect) {
    if (
      submitting.current ||
      paused ||
      problem ||
      amount === undefined ||
      !rate
    )
      return;
    const now = Date.now();
    const current = shanghaiDate(now);
    if (current !== today) {
      refreshDay(current);
      return;
    }
    const lock = { currency, baseCurrency, fxRateToBase: rate };
    if (living && !d.scene && !recurringLink) return;
    submitting.current = true;
    let saved = false;
    try {
      saved = !living
        ? await saveFlow(makeFlow({ ...d, potBalanceId }, amount, lock), rect)
        : recurringLink && saveLinkedCharge
          ? await saveLinkedCharge(
              {
                rule: recurringLink.rule,
                periodDate: recurringLink.period.date,
                paidDate: d.date,
                amountMinor: linkedSummary!.amountMinor,
                shareBps: linkedSummary!.shareBps,
                potBalanceId,
                rate: currency !== baseCurrency ? rate : undefined,
                note: d.note.trim() || undefined,
              },
              rect,
            )
          : await save(
            itemSchema.parse({
              ...lock,
              potBalanceId,
              id: d.id,
              itemKind: "instant",
              name: presets[d.scene!],
              quickPreset: d.scene,
              ownerId: d.ownerId,
              purchaseDate: d.date,
              occurredTime: shanghaiTime(now),
              purchasePrice: amount,
              channel: "其他",
              categoryId:
                d.scene === "daily" && categories.some((c) => c.id === "daily")
                  ? "daily"
                  : "other",
              note: d.note || undefined,
              status: "active",
              tags: [],
              createdAt: now,
              updatedAt: now,
            }),
            rect,
          );
    } finally {
      // A successful sheet may still receive input during its exit.
      if (!saved) submitting.current = false;
    }
  }
  return (
    <Layer label="极速记一笔" close={back} blocked={busy}>
      <div className="handle" />
      <div
        className={currency === "CNY" ? "quick" : "quick quickIso"}
        inert={busy}
      >
        <div className="quickFields">
          <header>
            <h2>极速记一笔</h2>
            <button
              onClick={() => {
                pulse();
                close();
              }}
            >
              放弃草稿
            </button>
            <button
              onClick={() => {
                pulse();
                back();
              }}
            >
              收起
            </button>
          </header>
          {waiting && <small>收到图片 · 稍后处理</small>}
          {old && (
            <div className="row">
              <button onClick={() => confirm(today)}>记到 {d.date}</button>
              <button onClick={() => set({ ...d, date: today })}>今天</button>
            </div>
          )}
          <FlowChoice
            value={d.selection}
            select={(selection) => set({ ...d, selection })}
          >
            <Scenes
              value={d.scene}
              select={(scene) => set({ ...d, scene })}
              order={d.order}
            />
          </FlowChoice>
          <div className="between fxReadout">
            <Unit
              currency={currency}
              label="记账币种"
              select={(currency) => {
                report("");
                set({ ...d, currency, manualRate: undefined });
              }}
            />
            <div className="readout">
              <button aria-label="清空金额" onClick={() => key("清空")}>
                {d.expression || "输入金额"}
              </button>
              <Money currency={currency} value={amount} />
            </div>
          </div>
          <Rate
            currency={currency}
            base={baseCurrency}
            amount={amount}
            reference={reference}
            manual={d.manualRate}
            apply={(manualRate) => set({ ...d, manualRate })}
          />
          <div className="quickOwner">
            <OwnerChoice
              value={d.ownerId}
              select={(ownerId) => set({ ...d, ownerId })}
            />
            <input
              ref={note}
              aria-label="快捷备注"
              placeholder="备注"
              value={d.note}
              onFocus={() => write(true)}
              onBlur={() => write(false)}
              onChange={(e) => set({ ...d, note: e.target.value })}
            />
          </div>
          <small role="status" className="quickStatus">
            <span aria-hidden="true">{destination}</span>
            <span>{error || warn || problem || destination}</span>
          </small>
        </div>
        {writing ? (
          <button
            className="soft"
            onClick={() => note.current?.blur()}
            onPointerDown={(e) => e.preventDefault()}
          >
            完成备注
          </button>
        ) : (
          <div className="pad">
            {[
              "1",
              "2",
              "3",
              "退格",
              "4",
              "5",
              "6",
              "+",
              "7",
              "8",
              "9",
              "-",
              ".",
              "0",
              "清空",
            ].map((k) => (
              <button
                key={k}
                aria-label={k}
                className="soft"
                disabled={k === "." && currency === "JPY"}
                onContextMenu={(e) => e.preventDefault()}
                onPointerDown={(e) => {
                  if (k !== "退格" || e.button !== 0 || !e.isPrimary) return;
                  stop();
                  erased.current = false;
                  const hold = { pointer: e.pointerId, timer: 0 };
                  repeat.current = hold;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  hold.timer = window.setTimeout(function erase() {
                    if (repeat.current !== hold) return;
                    erased.current = true;
                    key("退格");
                    hold.timer = window.setTimeout(erase, 100);
                  }, 450);
                }}
                onPointerMove={(e) => {
                  if (repeat.current?.pointer !== e.pointerId) return;
                  const box = e.currentTarget.getBoundingClientRect();
                  if (
                    e.clientX < box.left ||
                    e.clientX > box.right ||
                    e.clientY < box.top ||
                    e.clientY > box.bottom
                  ) {
                    erased.current = true;
                    stop();
                  }
                }}
                onPointerLeave={release}
                onPointerUp={release}
                onPointerCancel={release}
                onLostPointerCapture={release}
                onClick={(e) => {
                  if (k !== "退格" || !erased.current || !e.detail) key(k);
                }}
              >
                {k === "退格" ? <Delete /> : k}
              </button>
            ))}
            {living && (
              <RecurringLinkBar
                compact
                match={recurringMatch}
                selected={recurringLink}
                dismissed={recurringDismissed}
                paidDate={d.date}
                enteredMinor={amount}
                disabled={busy}
                onSelect={selectRecurringLink}
                onClear={clearRecurringLink}
              />
            )}
            <div className="quickCommit">
              <div className="quickPayment">
                <AccountPicker
                  currency={currency}
                  label={side}
                  value={potBalanceId}
                  select={(id) =>
                    set({
                      ...d,
                      paymentChoices: {
                        ...d.paymentChoices,
                        [keyForSlot]: id ?? null,
                      },
                    })
                  }
                />
                <span
                  className="quickCard"
                  aria-hidden={!!slots.length || !!potBalanceId}
                >
                  {payment && <CreditCard size={24} />}
                  <span>
                    {payment ? (
                      <>
                        <b>
                          <span>{payment.account.name}</span>
                          {payment.account.last4 &&
                            " ••" + payment.account.last4}
                        </b>
                        <small>
                          <span>{payment.pot.name}</span> · {currency}
                        </small>
                      </>
                    ) : unavailable ? (
                      "请重选账户"
                    ) : (
                      <>
                        只记账<small>不关联账户</small>
                      </>
                    )}
                  </span>
                </span>
              </div>
              <button
                className="primary"
                aria-label={label}
                disabled={!!problem}
                onClick={(e) => submit(e.currentTarget.getBoundingClientRect())}
              >
                <span>{busy ? "保存中…" : label}</span>
                {amount !== undefined && amount >= 0 && (
                  <small>
                    {living
                      ? recurringLink
                        ? recurringLink.rule.name
                        : d.scene
                          ? presets[d.scene]
                          : "支出"
                      : flowNames[d.selection[direction]]}{" "}
                    <Money
                      currency={currency}
                      value={linkedSummary ? linkedSummary.myOutlay : amount}
                      sign={
                        (linkedSummary ? linkedSummary.myOutlay : amount)
                          ? direction === "income"
                            ? "+"
                            : "−"
                          : undefined
                      }
                    />
                  </small>
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </Layer>
  );
}
