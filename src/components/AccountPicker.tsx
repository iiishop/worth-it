import {
  useContext,
  useState,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, useIsPresent } from "motion/react";
import { ChevronDown, Check } from "lucide-react";
import { Finance } from "../pages/pay/Today";
import { Privacy } from "../pages/pay/Privacy";
import { usePrivatePortal, useWorkspacePaused } from "./PrivateSurface";
import { Layer } from "./Layer";
import { pulse } from "../services/haptics";
import { formatCurrency, type Currency } from "../domain/currency";
import type {
  AccountRecord,
  PotBalanceRecord,
  PotRecord,
} from "../domain/accountModel";
import "./accountPicker.css";

export function paymentSlots(
  accounts: AccountRecord[],
  pots: PotRecord[],
  balances: PotBalanceRecord[],
) {
  const cards = new Map(
    accounts.filter((a) => !a.archived).map((a) => [a.id, a]),
  );
  const groups = new Map(pots.map((p) => [p.id, p]));
  return balances
    .flatMap((b) => {
      const pot = groups.get(b.potId),
        account = pot && cards.get(pot.accountId);
      if (!pot || !account) return [];
      return [
        {
          ...b,
          account,
          pot,
          path:
            account.name +
            (account.last4 ? " ••" + account.last4 : "") +
            " · " +
            pot.name,
          preferred: account.isDefault && pot.isPrimary,
        },
      ];
    })
    .sort(
      (a, b) =>
        Number(b.preferred) - Number(a.preferred) ||
        a.account.order - b.account.order ||
        a.pot.order - b.pot.order,
    );
}
export type Slot = ReturnType<typeof paymentSlots>[number];
export function useSlots() {
  return useContext(Finance)?.data.slots ?? [];
}
// undefined follows the initial suggestion, null is an explicit opt-out.
export function usePayment(
  currency: Currency,
  choice?: string | null,
  candidates?: string[],
) {
  const live = useSlots();
  const [defaults] = useState(() =>
    live
      .filter((s) => s.preferred)
      .map(({ currency, id }) => ({ currency, id })),
  );
  const slots = live.filter((s) => s.currency === currency);
  if (choice !== undefined) return choice ?? undefined;
  if (candidates)
    return candidates.length === 1
      ? slots.find((s) => s.id === candidates[0])?.id
      : undefined;
  const initial = defaults.find((s) => s.currency === currency);
  return slots.find((s) => s.id === initial?.id)?.id;
}

// The salary editor owns a separate surface while the workspace is suspended.
export function AccountPortal({ children }: { children: ReactNode }) {
  const paused = useWorkspacePaused();
  const workspace = usePrivatePortal(),
    salary = useContext(Privacy)?.open && !paused;
  const [host] = useState(() => document.createElement("div"));
  const portal = salary ? host : workspace;
  const present = useIsPresent();
  useLayoutEffect(() => {
    if (salary) document.body.append(host);
    return () => host.remove();
  }, [salary, host]);
  useLayoutEffect(() => {
    if (paused || !present) return;
    const peers = Array.from(document.body.children).filter(
      (el): el is HTMLElement =>
        el instanceof HTMLElement && el !== portal && !el.inert,
    );
    peers.forEach((el) => (el.inert = true));
    return () => peers.forEach((el) => (el.inert = false));
  }, [paused, present, portal]);
  return createPortal(<div className="fxPortal">{children}</div>, portal);
}

type PickerProps = {
  currency?: Currency;
  value?: string;
  select: (id: string | undefined) => void;
  label?: string;
  candidates?: string[];
  exclude?: string;
  required?: boolean;
  disabled?: boolean;
  pot?: boolean;
};
export function AccountPicker({
  currency,
  value,
  select,
  label = "付款账户",
  candidates,
  exclude,
  required,
  disabled,
  pot,
}: PickerProps) {
  const [open, show] = useState(false);
  const slots = useSlots();
  const options = slots.filter(
    (s) => (!currency || s.currency === currency) && s.id !== exclude,
  );
  const key = (s: Slot) => (pot ? s.potId : s.id);
  const selected = options.find((s) => key(s) === value);
  const matches = options.filter((s) => candidates?.includes(s.id));
  const trigger = useRef<HTMLButtonElement>(null);
  if (!slots.length && !value) return null;
  function choose(id?: string) {
    pulse();
    select(id);
    show(false);
  }
  return (
    <>
      <button
        type="button"
        className="accountChip"
        ref={trigger}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open && !disabled}
        onClick={() => {
          pulse();
          show(true);
        }}
      >
        <span>
          {label} ·{" "}
          {disabled
            ? "收礼不扣款"
            : selected
              ? selected.path + " · " + selected.currency
              : value
                ? "账户不可用，请重选"
                : required
                  ? "请选择"
                  : "不关联"}
          {!disabled && candidates && (
            <small>
              {matches.length === 1
                ? "截图建议 · 更换"
                : matches.length
                  ? "有 " + matches.length + " 个可能的账户 · 选择"
                  : "未匹配 · 手选"}
            </small>
          )}
        </span>
        <ChevronDown size={16} />
      </button>
      <AnimatePresence>
        {open && !disabled && (
          <AccountPortal>
            <Layer
              label={label}
              close={() => show(false)}
              restoreFocus={() => trigger.current}
            >
              <div className="handle" />
              <header>
                <h2>{label}</h2>
                <button type="button" onClick={() => show(false)}>
                  取消
                </button>
              </header>
              <div className="body accountList">
                {!required && (
                  <button
                    type="button"
                    aria-pressed={!value}
                    onClick={() => choose()}
                  >
                    不关联
                  </button>
                )}
                {!options.length && (
                  <p>请先在卡包添加{currency}币种余额或其他口袋</p>
                )}
                {options.map((s) => (
                  <button
                    type="button"
                    key={s.id}
                    aria-pressed={s === selected}
                    onClick={() => choose(key(s))}
                  >
                    <span>
                      {s.path}
                      <small>
                        {matches.includes(s)
                          ? "截图建议 · "
                          : s.preferred
                            ? "默认 · "
                            : ""}
                        {s.currency}{" "}
                        {formatCurrency(s.balanceCents, s.currency)}
                      </small>
                    </span>
                    {s === selected && <Check size={18} />}
                  </button>
                ))}
              </div>
            </Layer>
          </AccountPortal>
        )}
      </AnimatePresence>
    </>
  );
}
