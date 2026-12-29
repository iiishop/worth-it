import { useBack } from "../Layer";
import type {
  AccountRecord,
  PotRecord,
  PotBalanceRecord,
} from "../../domain/accountModel";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeftRight,
  Coins,
  Banknote,
  CreditCard,
  Landmark,
  WalletCards,
  Smartphone,
  ChevronDown,
  ArrowLeft,
} from "lucide-react";
import { cardExpandSpring as spring, useQuiet } from "../../theme/motion";
import {
  AnimatePresence,
  motion,
  useMotionValue,
  animate,
  useIsPresent,
} from "motion/react";
import {
  currencies,
  formatCurrency,
  type Currency,
} from "../../domain/currency";
import { pulse } from "../../services/haptics";
import { ArtEditor } from "./ArtEditor";
import "./wallet.css";

export const kinds = {
  debit: [Landmark, "储蓄卡"],
  credit: [CreditCard, "信用卡"],
  digital_bank: [Smartphone, "数字银行"],
  ewallet: [WalletCards, "电子钱包"],
  cash: [Banknote, "现金"],
} as const;

// Read-only projections of DEA-899 records and aggregate results. No local ledger.
type Card = Omit<AccountRecord, "isDefault">;
type Pot = Omit<PotRecord, "isPrimary" | "interestMode"> & {
  isPrimary?: boolean;
  interestMode: string;
};
type Slot = Omit<PotBalanceRecord, "updatedAt">;
type Sum = { known: number | null; total: number | null };
type Summary = Sum & {
  accounts: ReadonlyMap<string, Sum>;
  pots: ReadonlyMap<string, Sum>;
};
type Props = {
  accounts: readonly Card[];
  pots: readonly Pot[];
  balances: readonly Slot[];
  base: Currency;
  value: Summary;
  interest: Summary & {
    slots: ReadonlyMap<string, { converted: number | null; positive: boolean }>;
  };
  art?: readonly { accountId: string; image: string }[];
  encodeCardArt?: (source: Blob) => Promise<string>;
  setCardArt?: (
    accountId: string,
    source: Blob | null,
    valid: () => boolean,
  ) => Promise<void>;
  finishControls?: ReactNode;
  material?: (accountId: string) => ReactNode;
  close?: () => void;
  selection?: { id?: string; select: (id?: string) => void };
  onNew?: () => void;
  onManage?: () => void;
  onEdit?: (id: string) => void;
  onNewPot?: (id: string) => void;
  onPot?: (id: string) => void;
  onCurrency?: (id: string) => void;
  source?: { path: string; currency: Currency };
  transfer?: () => void;
  calibrate?: () => void;
  onSlot?: (id: string) => void;
};
function money(n: number, c: Currency) {
  const [whole, frac] = formatCurrency(Math.abs(n), c).split(".");
  return (
    (n < 0 ? "−" : "") +
    (c === "CNY" ? "¥" : c + " ") +
    BigInt(whole).toLocaleString("en-US") +
    (frac ? "." + frac : "")
  );
}
function amount(sum: Sum | undefined, base: Currency, positive = false) {
  if (!sum || sum.known === null) return "超出计算范围";
  if (sum.total === null) return "已知 " + money(sum.known, base) + " · 缺汇率";
  return (positive && sum.total > 0 ? "+" : "") + money(sum.total, base);
}
function CurrencyRows({ children }: { children: ReactNode }) {
  const present = useIsPresent();
  return (
    <motion.div
      inert={!present}
      style={{ overflow: "clip" }}
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={{ duration: present ? 0.15 : 0.12, ease: "easeOut" }}
    >
      {children}
    </motion.div>
  );
}
function Pocket({
  pot,
  rows,
  base,
  value,
  interest,
  onSlot,
}: Pick<Props, "base" | "value" | "interest" | "onSlot"> & {
  pot: Pot;
  rows: Slot[];
}) {
  const [open, setOpen] = useState(false);
  const multiple = rows.length > 1;
  const quiet = useQuiet();
  const name = (
    <>
      {pot.name}
      {pot.isPrimary && <strong className="wi-primaryPot">主口袋</strong>}
    </>
  );
  const lines = rows.map((row) => {
    const daily = interest.slots.get(row.id);
    const rate = row.apyBpsOverride ?? pot.defaultApyBps;
    const content = (
      <>
        <span>
          {multiple ? row.currency : name}
          <small>
            {pot.interestMode === "none" ? (
              "不计息"
            ) : (
              <>
                年化 {formatCurrency(rate, "CNY")}%
                <span className="sr-only">
                  {row.apyBpsOverride === undefined ? "跟随口袋" : "单独设置"}
                </span>
              </>
            )}
          </small>
        </span>
        <span>
          {money(row.balanceCents, row.currency)}
          <small>
            预计{" "}
            {!daily
              ? "超出计算范围"
              : daily.converted === null
                ? "缺汇率"
                : daily.positive && !daily.converted
                  ? "不足 " + money(1, base)
                  : (daily.converted > 0 ? "+" : "") +
                    money(daily.converted, base)}
          </small>
        </span>
      </>
    );
    return onSlot ? (
      <button className="wi-line" key={row.id} onClick={() => onSlot(row.id)}>
        {content}
      </button>
    ) : (
      <div className="wi-line" key={row.id}>
        {content}
      </div>
    );
  });
  return (
    <section className="wi-pocket">
      {multiple && (
        <button
          className="wi-line"
          aria-expanded={open}
          onClick={() => {
            pulse();
            setOpen(!open);
          }}
        >
          <span>
            {name} · {rows.length} 币种 <ChevronDown size={16} aria-hidden />
          </span>
          <span>
            {amount(value.pots.get(pot.id), base)}
            <small>预计 {amount(interest.pots.get(pot.id), base, true)}</small>
          </span>
        </button>
      )}
      {!multiple || quiet ? (
        (!multiple || open) && lines
      ) : (
        <AnimatePresence initial={false}>
          {open && <CurrencyRows>{lines}</CurrencyRows>}
        </AnimatePresence>
      )}
    </section>
  );
}
function Photo({ image }: { image: string }) {
  const [failed, setFailed] = useState(false);
  return !failed && image.startsWith("data:image/jpeg;base64,") ? (
    <img alt="" draggable={false} src={image} onError={() => setFailed(true)} />
  ) : null;
}
// Follow the same physical card without scaling digits or projecting an old
// width onto a longer balance. Content changes mount at rest.
function CardAmount({
  active,
  quiet,
  children,
}: {
  active: boolean;
  quiet: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const prior = useRef<{ left: number; top: number; active: boolean }>(
    undefined,
  );
  const x = useMotionValue(0),
    y = useMotionValue(0);
  useLayoutEffect(() => {
    const el = ref.current!;
    const old = prior.current;
    const left = el.offsetLeft,
      top = el.offsetTop;
    prior.current = { left, top, active };
    if (quiet) {
      x.jump(0);
      y.jump(0);
      return;
    }
    if (!old || old.active === active) return;
    // A layout offset is not a velocity. Carry only an in-flight velocity
    // toward the new target, bounded by the distance left to travel.
    const card = el.parentElement!;
    function follow(
      axis: typeof x,
      origin: number,
      target: number,
      limit: number,
    ) {
      const offset =
        Math.max(12, Math.min(limit, origin + axis.get())) - target;
      const speed = axis.isAnimating() ? axis.getVelocity() : 0;
      axis.jump(offset);
      const velocity =
        speed * offset < 0
          ? Math.sign(speed) * Math.min(Math.abs(speed), Math.abs(offset) * 20)
          : 0;
      animate(axis, 0, { ...spring, velocity });
    }
    follow(x, old.left, left, card.clientWidth - el.offsetWidth - 12);
    follow(y, old.top, top, card.clientHeight - el.offsetHeight - 12);
  });
  return (
    <motion.strong ref={ref} style={{ x, y }}>
      {children}
    </motion.strong>
  );
}
function Face({
  card,
  active,
  front,
  image,
  children,
  onToggle,
  quiet,
  material,
}: {
  card: Card;
  active: boolean;
  front: boolean;
  image?: string;
  children: ReactNode;
  onToggle: () => void;
  quiet: boolean;
  material?: Props["material"];
}) {
  const [Icon, label] = kinds[card.type];
  const beam = useRef<HTMLSpanElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const dragged = useRef(false);
  const release = () => {
    start.current = null;
    beam.current?.style.removeProperty("transform");
  };
  return (
    <motion.button
      type="button"
      className="wi-face"
      data-kind={card.type}
      data-front={front}
      data-tone={card.themeToken === "selected" ? "selected" : undefined}
      layoutDependency={active}
      layout={quiet ? false : "position"}
      transition={quiet ? { duration: 0 } : spring}
      aria-expanded={active}
      onPointerDown={(e) => {
        dragged.current = false;
        start.current = { x: e.clientX, y: e.clientY };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!start.current) return;
        const dx = e.clientX - start.current.x,
          dy = e.clientY - start.current.y;
        if (Math.hypot(dx, dy) > 9) dragged.current = true;
        if (!quiet && beam.current && Math.abs(dx) > Math.abs(dy))
          beam.current.style.transform =
            "translateX(" + Math.max(-22, Math.min(22, dx / 5)) + "%)";
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onClick={(e) => {
        if (!e.detail || !dragged.current) onToggle();
      }}
    >
      <span className="wi-film" aria-hidden>
        {image && <Photo key={image} image={image} />}
        {active && material?.(card.id)}
        <span ref={beam} className="wi-beam" />
      </span>
      <span className="wi-name">
        <Icon size={20} aria-hidden />
        <span className="sr-only">{label}</span>
        {card.name}
        {card.last4 && <span>{"·· " + card.last4}</span>}
      </span>
      <CardAmount key={String(children)} active={active} quiet={quiet}>
        {children}
      </CardAmount>
    </motion.button>
  );
}
export function Wallet(props: Props) {
  const {
    accounts,
    pots,
    balances,
    art,
    base,
    value,
    interest,
    encodeCardArt,
    setCardArt,
  } = props;
  const cards = accounts
    .filter((c) => !c.archived)
    .sort((a, b) => a.order - b.order);
  const [local, choose] = useState<string>();
  const selected = props.selection ? props.selection.id : local;
  const select = props.selection?.select ?? choose;
  const [editing, edit] = useState(false);
  const current = cards.find((c) => c.id === selected);
  const CardIcon = current ? kinds[current.type][0] : undefined;
  const index = useRef(0);
  const top = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  const quiet = useQuiet();
  function toggle(id: string) {
    if (!current) {
      top.current = root.current!.scrollTop;
      index.current = cards.findIndex((c) => c.id === id);
    }
    pulse("Light", "wallet");
    select(current ? undefined : id);
  }
  const activeId = current?.id;
  const previous = useRef<string>(undefined);
  useLayoutEffect(() => {
    const panel = root.current!;
    if (!activeId && selected) {
      select(undefined);
      edit(false);
    }
    if (activeId || previous.current) {
      const buttons = panel.querySelectorAll<HTMLButtonElement>(".wi-face");
      const match = cards.findIndex(
        (c) => c.id === (activeId ?? previous.current),
      );
      const target =
        buttons[match < 0 ? Math.min(index.current, cards.length - 1) : match];
      panel.scrollTop = activeId ? 0 : top.current;
      (target ?? panel.querySelector("button"))?.focus({ preventScroll: true });
    }
    previous.current = activeId;
  }, [activeId, selected]);
  useBack(() => {
    if (current) toggle(current.id);
    else props.close?.();
  }, !!props.close && !editing);
  const total = current ? interest.accounts.get(current.id) : interest;
  return (
    <motion.div
      ref={root}
      layoutScroll
      className="wi-wallet"
      onKeyDown={(e) => {
        if (!props.close && e.key === "Escape" && !editing && current) {
          e.stopPropagation();
          toggle(current.id);
        }
      }}
    >
      <header>
        {current ? (
          <button onClick={() => toggle(current.id)}>
            <ArrowLeft size={18} />
            收回卡片
          </button>
        ) : (
          <>
            {props.close && (
              <button aria-label="返回" onClick={props.close}>
                <ArrowLeft />
              </button>
            )}
            <h1>卡包</h1>
            {props.onManage && <button onClick={props.onManage}>管理</button>}
            {props.onNew && (
              <button aria-label="添加账户" onClick={props.onNew}>
                ＋
              </button>
            )}
          </>
        )}
        {current && props.onEdit && (
          <button onClick={() => props.onEdit?.(current.id)}>编辑</button>
        )}
        {current && encodeCardArt && setCardArt && (
          <button onClick={() => edit(true)}>换卡面</button>
        )}
      </header>
      {!cards.length ? (
        <div className="wi-empty">
          <WalletCards size={44} />
          <h2>还没有账户</h2>
          {props.onNew && (
            <button className="primary" onClick={props.onNew}>
              创建第一张卡
            </button>
          )}
          {props.close && <button onClick={props.close}>继续记账</button>}
        </div>
      ) : (
        <>
          {!current && (
            <div className="wi-summary">
              卡包余额 · {base}
              <strong>{amount(value, base)}</strong>
              今日预计利息 {amount(total, base, true)}
            </div>
          )}
          <div className="wi-stack">
            {cards.map((card, i) => (
              <div
                key={card.id}
                className="wi-slot"
                inert={!!current && card !== current}
              >
                <Face
                  card={card}
                  active={card === current}
                  front={card === current || i === cards.length - 1}
                  image={art?.find((a) => a.accountId === card.id)?.image}
                  quiet={quiet}
                  material={props.material}
                  onToggle={() => toggle(card.id)}
                >
                  {amount(value.accounts.get(card.id), base)}
                </Face>
              </div>
            ))}
          </div>
          {current && (
            <motion.section
              key={current.id}
              initial={quiet ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{
                duration: quiet ? 0 : 0.15,
                delay: quiet ? 0 : 0.08,
              }}
            >
              {props.source && (
                <>
                  <div className="wi-source">
                    {props.source.path} · {props.source.currency}
                  </div>
                  <div className="wi-actions">
                    {props.transfer ? (
                      <button onClick={props.transfer}>
                        <ArrowLeftRight size={18} />
                        账户互转
                      </button>
                    ) : (
                      <button onClick={() => props.onNewPot?.(current.id)}>
                        ＋ 添加口袋后互转
                      </button>
                    )}
                    <button onClick={props.calibrate}>
                      <Coins size={18} />
                      校准余额
                    </button>
                  </div>
                </>
              )}
              <div className="between">
                <h2>口袋</h2>
                {props.finishControls}
                {props.onNewPot && (
                  <button onClick={() => props.onNewPot?.(current.id)}>
                    ＋口袋
                  </button>
                )}
              </div>
              <p>
                今日预计利息 · {base}
                {"　"}
                {amount(total, base, true)}
              </p>
              {pots
                .filter((p) => p.accountId === current.id)
                .sort((a, b) => a.order - b.order)
                .map((p) => (
                  <div key={p.id}>
                    <Pocket
                      pot={p}
                      rows={balances
                        .filter((s) => s.potId === p.id)
                        .sort(
                          (a, b) =>
                            currencies.indexOf(a.currency) -
                            currencies.indexOf(b.currency),
                        )}
                      base={base}
                      value={value}
                      interest={interest}
                      onSlot={props.onSlot}
                    />
                    {props.onPot && (
                      <div className="wi-tools">
                        <button onClick={() => props.onPot?.(p.id)}>
                          管理口袋
                        </button>
                        {props.onCurrency && (
                          <button onClick={() => props.onCurrency?.(p.id)}>
                            ＋添加币种
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
            </motion.section>
          )}
          {current && editing && encodeCardArt && setCardArt && (
            <ArtEditor
              key={"art-" + current.id}
              name={
                <>
                  {CardIcon && <CardIcon size={18} aria-hidden />}
                  {current.name}
                  {current.last4 && " ·· " + current.last4}
                </>
              }
              amount={amount(value.accounts.get(current.id), base)}
              encode={encodeCardArt}
              save={(blob, valid) => setCardArt(current.id, blob, valid)}
              close={() => edit(false)}
            />
          )}
        </>
      )}
    </motion.div>
  );
}
