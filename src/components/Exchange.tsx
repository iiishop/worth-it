import { AnimatePresence, useIsPresent } from "motion/react";
import {
  useEffect,
  useState,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import { useWorkspacePaused, usePrivatePortal } from "./PrivateSurface";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { library } from "../data/library";
import { currencies, decimal, type Currency } from "../domain/currency";
import { day } from "../domain/model";
import { quote, type Quote } from "../services/exchange";
import { pulse } from "../services/haptics";
import {
  converted,
  locks,
  needsRefundRate,
  type Draft,
} from "../pages/workflow";
import { Layer } from "./Layer";
import { Money } from "./Parts";
import "./exchange.css";

const names = {
  CNY: "人民币",
  USD: "美元",
  GBP: "英镑",
  JPY: "日元",
  EUR: "欧元",
  HKD: "港币",
};
export function Sheet({
  label,
  close,
  children,
}: {
  label: string;
  close: () => void;
  children: ReactNode;
}) {
  const portal = usePrivatePortal(),
    paused = useWorkspacePaused();
  const present = useIsPresent();
  useLayoutEffect(() => {
    if (!present || paused) return;
    const siblings = Array.from(document.body.children).filter(
      (el): el is HTMLElement =>
        el instanceof HTMLElement && el !== portal && !el.inert,
    );
    siblings.forEach((el) => (el.inert = true));
    return () => siblings.forEach((el) => (el.inert = false));
  }, [present, paused, portal]);
  return createPortal(
    <div className="fxPortal">
      <Layer label={label} close={close}>
        <div className="handle" />
        <div className="stack fxBody">
          <header>
            <h2>{label}</h2>
            <button type="button" onClick={close}>
              取消
            </button>
          </header>
          {children}
        </div>
      </Layer>
    </div>,
    portal,
  );
}
export function Unit({
  symbol,
  currency,
  label,
  select,
  full = false,
  trigger,
}: {
  currency: Currency;
  label: string;
  select: (c: Currency) => void;
  full?: boolean;
  symbol?: string;
  trigger?: React.Ref<HTMLButtonElement>;
}) {
  const [open, set] = useState(false);
  return (
    <>
      <button
        type="button"
        ref={trigger}
        className={full ? "between fxBase" : "fxChip"}
        aria-label={label + " " + currency}
        aria-haspopup="dialog"
        onClick={() => {
          pulse();
          set(true);
        }}
      >
        {full && (
          <>
            <b>{label}</b>
            <span>{names[currency]}</span>
          </>
        )}
        <span className="fxCode">
          {symbol ?? currency}
          <ChevronDown size={16} />
        </span>
      </button>
      {open && (
        <Sheet label={label} close={() => set(false)}>
          {currencies.map((c) => (
            <button
              type="button"
              key={c}
              aria-pressed={currency === c}
              className="fxOption"
              onClick={() => {
                pulse();
                set(false);
                if (c !== currency) select(c);
              }}
            >
              <b>{c}</b>
              {names[c]}
              <Check
                size={18}
                style={{ visibility: currency === c ? "visible" : "hidden" }}
              />
            </button>
          ))}
        </Sheet>
      )}
    </>
  );
}

export function useQuote(
  currency: Currency,
  base: Currency,
  date: string,
  enabled = true,
) {
  const [result, set] = useState<Quote & { key: string }>();
  const key = currency + base + date;
  useEffect(() => {
    if (!enabled || currency === base || !day.safeParse(date).success) return;
    let live = true;
    quote(library, currency, base, date).then(
      (q) => {
        if (live) set({ ...q, key });
      },
      () => {
        if (live) set({ key, rate: "", source: "请手动填写" });
      },
    );
    return () => {
      live = false;
    };
  }, [key, enabled, currency, base, date]);
  return enabled && result?.key === key ? result : undefined;
}
export function useDraftQuotes(d?: Draft) {
  const purchase = useQuote(
    d?.currency ?? "CNY",
    d?.baseCurrency ?? "CNY",
    d?.date ?? "",
    !!d && !locks(d).purchase,
  );
  const sale = useQuote(
    d?.resaleCurrency ?? d?.currency ?? "CNY",
    d?.baseCurrency ?? "CNY",
    d?.end ?? "",
    d?.status === "sold" && !d.unknown && !needsRefundRate(d) && !locks(d).sale,
  );
  return { purchase, sale };
}
export function Rate({
  currency,
  base,
  amount,
  reference,
  manual,
  apply,
  sale = false,
  locked,
}: {
  currency: Currency;
  base: Currency;
  amount?: number;
  reference?: Quote;
  manual?: string;
  apply: (s: string) => void;
  sale?: boolean;
  locked?: string;
}) {
  const [value, set] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  const current = manual ?? locked ?? reference?.rate;
  const estimate = converted(amount, currency, base, current);
  const after = converted(amount, currency, base, value);
  const valid =
    decimal.safeParse(value).success &&
    (amount === undefined || after !== undefined) &&
    (!sale ||
      String(Number(value)) ===
        value?.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, ""));
  if (currency === base) return null;
  return (
    <>
      <button
        type="button"
        ref={trigger}
        className="fxLine"
        aria-label={sale ? "微调回血汇率" : "微调汇率"}
        onClick={() => {
          pulse();
          set(current ?? "");
        }}
      >
        <span>
          ≈ <Money currency={base} value={estimate} />
        </span>
        <span>
          1 {currency} = {current || "…"} {base} ·{" "}
          <span style={{ whiteSpace: "nowrap" }}>微调</span>
        </span>
        <small>
          {manual
            ? "手动"
            : locked
              ? "已锁定"
              : (reference?.source ?? "正在查询")}
          {(!locked || manual) && " · 保存时锁定"}
        </small>
      </button>
      <AnimatePresence
        onExitComplete={() => trigger.current?.focus({ preventScroll: true })}
      >
        {value !== undefined && (
          <Sheet label="本笔汇率" close={() => set(undefined)}>
            <label>
              1 {currency} 等于多少 {base}
              <input
                inputMode="decimal"
                value={value}
                onChange={(e) => set(e.target.value)}
              />
            </label>
            <small>
              {reference?.source ?? (locked ? "已锁定" : "正在查询")} ·{" "}
              {reference?.rate ?? locked}
            </small>
            <div className="between">
              当前折算
              <Money currency={base} value={estimate} />
            </div>
            <div className="between">
              修改后
              <Money currency={base} value={valid ? after : undefined} />
            </div>
            {!valid && <em>请输入有效正数，检查金额范围与汇率精度</em>}
            <button
              className="soft"
              disabled={!reference?.rate && !locked}
              onClick={() => set(reference?.rate ?? locked)}
            >
              恢复参考
            </button>
            <button
              className="primary"
              disabled={!valid}
              onClick={() => {
                pulse();
                apply(value);
                set(undefined);
              }}
            >
              应用本笔
            </button>
          </Sheet>
        )}
      </AnimatePresence>
    </>
  );
}
