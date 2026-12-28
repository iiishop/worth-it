import {
  useId,
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { LayoutGroup, motion, useInView } from "motion/react";
import {
  Headphones,
  LampDesk,
  Keyboard,
  Disc3,
  Package,
  Shirt,
  SprayCan,
  ExternalLink,
  type LucideIcon,
} from "lucide-react";
import {
  controlSpring,
  digitRoll,
  mediaSpring,
  fade,
  useQuiet,
} from "../theme/motion";
import {
  currencyPrefix,
  formatCurrency,
  type Currency,
} from "../domain/currency";
import { pulse } from "../services/haptics";
import type { CategoryRecord } from "../domain/model";
export const Display = createContext<{
  rates?: import("../domain/currency").Rates;
  dates?: import("../domain/currency").Rates;
  baseCurrency: Currency;
  currencySymbol: string;
  owners: import("../domain/model").OwnerRecord[];
  categories: CategoryRecord[];
}>({
  rates: {} as import("../domain/currency").Rates,
  dates: {} as import("../domain/currency").Rates,
  baseCurrency: "CNY" as Currency,
  currencySymbol: "¥",
  owners: [] as import("../domain/model").OwnerRecord[],
  categories: [] as CategoryRecord[],
});
export const icons = new Map<string, [LucideIcon, string]>([
  ["digital", [Headphones, "var(--plot-1)"]],
  ["clothes", [Shirt, "var(--plot-2)"]],
  ["home", [LampDesk, "var(--plot-3)"]],
  ["peripheral", [Keyboard, "var(--plot-4)"]],
  ["daily", [SprayCan, "var(--plot-5)"]],
  ["hobby", [Disc3, "var(--plot-6)"]],
  ["other", [Package, "var(--plot-7)"]],
]);
const icon = (id: string) => icons.get(id) ?? icons.get("other")!;
export function categoryStyle(c?: CategoryRecord): [LucideIcon, string] {
  if (!c || c.builtin) return icon(c?.id ?? "other");
  return [icon(c.icon)[0], icon(c.color)[1]];
}
function useStyle(id: string) {
  return categoryStyle(useContext(Display).categories.find((c) => c.id === id));
}
export function Mark({ id, size = 16 }: { id: string; size?: number }) {
  const [Icon, color] = useStyle(id);
  return <Icon aria-hidden color={color} size={size} />;
}
export function Cover({
  children,
  category,
  image,
  preview = false,
  anchor,
}: {
  category: string;
  image?: string;
  preview?: boolean;
  anchor?: string;
  children?: React.ReactNode;
}) {
  const quiet = useQuiet();
  const [failed, setFailed] = useState("");
  const [loaded, setLoaded] = useState("");
  const [, color] = useStyle(category);
  const has = image && image !== failed;
  return (
    <motion.span
      className="cover"
      data-anchor={anchor}
      style={{
        position: children ? "relative" : undefined,
        background: has
          ? "var(--slot)"
          : "color-mix(in srgb, " + color + " 12%, var(--card))",
        borderRadius: 12,
      }}
    >
      {has ? (
        <motion.img
          key={image}
          alt=""
          src={image}
          decoding="async"
          draggable={false}
          referrerPolicy="no-referrer"
          onLoad={() => {
            if (preview) setLoaded(image);
          }}
          onError={() => setFailed(image)}
          initial={
            preview && !quiet ? { y: 12, scale: 0.94, opacity: 0 } : false
          }
          animate={
            preview && !quiet && loaded !== image
              ? { y: 12, scale: 0.94, opacity: 0 }
              : { y: 0, scale: 1, opacity: 1 }
          }
          transition={quiet ? fade : mediaSpring}
        />
      ) : (
        <Mark id={category} size={40} />
      )}
      {has && children}
      {preview && image && !has && <small>图片不可用</small>}
    </motion.span>
  );
}
export function Choice({
  options,
  value,
  select,
  feedback = true,
  style = "strip",
  label,
}: {
  options: [string, ReactNode, string?][];
  value: string;
  select: (id: string) => void;
  feedback?: boolean;
  style?: string;
  label: string;
}) {
  const group = useId(),
    quiet = useQuiet();
  const track = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const rail = track.current;
    const active = rail?.querySelector<HTMLButtonElement>(
      'button[aria-pressed="true"]',
    );
    if (!rail || !active || !rail.classList.contains("strip")) return;
    function align() {
      const box = rail!.getBoundingClientRect(),
        selected = active!.getBoundingClientRect();
      if (box.width && (selected.left < box.left || selected.right > box.right))
        rail!.scrollLeft +=
          (selected.left + selected.right - box.left - box.right) / 2;
    }
    align();
    const observer = new ResizeObserver(align);
    observer.observe(rail);
    for (const button of rail.querySelectorAll("button"))
      observer.observe(button);
    return () => observer.disconnect();
  }, [value, style, options.length]);
  return (
    <LayoutGroup id={group}>
      <motion.div
        ref={track}
        layoutScroll
        role="group"
        aria-label={label}
        className={style}
      >
        {style === "nav" && (
          <motion.span
            key={quiet ? `slider-${value}` : "slider"}
            aria-hidden
            className="pill"
            initial={false}
            animate={{
              x: `${options.findIndex(([id]) => id === value) * 100}%`,
            }}
            transition={quiet ? { duration: 0 } : controlSpring}
            style={{
              width: `calc((100% - 8px) / ${options.length})`,
              borderRadius: 32,
            }}
          />
        )}
        {options.map(([id, content, title]) => (
          <button
            type="button"
            key={id}
            aria-label={title}
            aria-pressed={id === value}
            onClick={(e) => {
              if (feedback && value !== id) pulse("Light", label);
              select(id);
              const button = e.currentTarget,
                parent = button.parentElement!;
              if (parent.scrollWidth > parent.clientWidth)
                parent.scrollLeft =
                  button.offsetLeft -
                  (parent.clientWidth - button.offsetWidth) / 2;
            }}
          >
            {style !== "nav" && id === value && (
              <motion.span
                className="pill"
                layoutId={quiet ? undefined : "pill"}
                transition={controlSpring}
                style={{ borderRadius: 32 }}
              />
            )}
            {content}
          </button>
        ))}
      </motion.div>
    </LayoutGroup>
  );
}
function Wheel({
  value,
  text,
  prefix = "",
}: {
  value: number;
  text: string;
  prefix?: string;
}) {
  const formatted = prefix + text;
  const ref = useRef<HTMLSpanElement>(null),
    visible = useInView(ref),
    quiet = useQuiet();
  useLayoutEffect(() => {
    const box = ref.current;
    if (
      !box?.closest(".money") ||
      box.closest(
        ".quick:not(.quickIso),.living,.journal,.batch,.signedMoney,.flowDetailAmount",
      )
    )
      return;
    const digits = box.lastElementChild as HTMLElement;
    function fit() {
      if (!box?.clientWidth) return;
      digits.style.removeProperty("font-size");
      const limit = box.clientWidth;
      const natural = digits.offsetWidth;
      if (natural > limit + 1) {
        const base = parseFloat(getComputedStyle(box).fontSize);
        digits.style.fontSize = (base * (limit - 1)) / natural + "px";
      }
    }
    const observer = new ResizeObserver(fit);
    observer.observe(box.parentElement!);
    fit();
    return () => observer.disconnect();
  }, [text, visible, quiet]);
  return (
    <span ref={ref} className="wheel">
      <span className="sr-only">{text}</span>
      <span aria-hidden>
        {visible && !quiet && formatted.length <= 10 ? (
          <RollingDigits value={value} text={formatted} />
        ) : (
          groups(formatted, (part) => part)
        )}
      </span>
    </span>
  );
}
// Keep the currency with the first group and the decimal with the last.
function groups(
  text: string,
  render: (part: string, start: number) => ReactNode,
) {
  let start = 0;
  const parts = text.split(",");
  return parts.map((part, i) => {
    const segment = part + (i < parts.length - 1 ? "," : "");
    const offset = start;
    start += segment.length;
    return (
      <span className="wheelGroup" key={parts.length - i}>
        {render(segment, offset)}
      </span>
    );
  });
}
// Mount from the current value on every viewport entry, never from a stale pair.
function RollingDigits({ value, text }: { value: number; text: string }) {
  const [pair, setPair] = useState({
    old: { value, text },
    current: { value, text },
  });
  if (pair.current.value !== value)
    setPair({ old: pair.current, current: { value, text } });
  const old = pair.old;
  const direction = value >= old.value ? 1 : -1;

  return groups(text, (part, start) =>
    Array.from(part, (char, i) => {
      const place = text.length - start - i;
      const prior = old.text.at(-place);
      if (!/\d/.test(char)) return char;
      const roll = prior !== char && prior && /\d/.test(prior);
      return (
        <span className="slot" key={place}>
          <motion.span
            key={char}
            initial={
              roll
                ? { y: direction * 100 + "%", filter: "blur(1.5px)" }
                : prior
                  ? false
                  : { opacity: 0 }
            }
            animate={{ y: "0%", opacity: 1, filter: "blur(0px)" }}
            transition={digitRoll}
          >
            {roll && (
              <span className="past" style={{ top: -direction * 100 + "%" }}>
                {prior}
              </span>
            )}
            {char}
          </motion.span>
        </span>
      );
    }),
  );
}
export function Count({ n }: { n: number }) {
  return <Wheel value={n} text={String(n)} />;
}
export function groupedAmount(value: number, currency: Currency) {
  return formatCurrency(value, currency).replace(
    /\B(?=(\d{3})+(?:\.|$))/g,
    ",",
  );
}
export function Money({
  value,
  currency: original,
  daily = false,
  iso = false,
  sign,
}: {
  iso?: boolean;
  value?: number;
  currency?: Currency;
  daily?: boolean;
  sign?: "+" | "−";
}) {
  const { currencySymbol, baseCurrency } = useContext(Display);
  const currency = original ?? baseCurrency;
  if (value === undefined) return <>—</>;
  const text =
    (value < 0 ? "−" : "") +
    (iso ? currency + " " : currencyPrefix(currency, currencySymbol)) +
    groupedAmount(Math.abs(value), currency);
  return (
    <strong
      className={sign ? "money signedMoney" : "money"}
      role={sign ? "img" : undefined}
      aria-label={sign ? sign + text : undefined}
    >
      <Wheel value={value} text={text} prefix={sign} />
      {daily && <small>/天</small>}
    </strong>
  );
}
export function ItemDaily({
  currency: original,
  days,
  effectiveDays = days,
  net,
  daily,
}: {
  currency?: Currency;
  days: number;
  effectiveDays?: number;
  net: number;
  daily: number | null;
}) {
  const { currencySymbol, baseCurrency } = useContext(Display);
  const currency = original ?? baseCurrency;
  if (daily === null) return <strong>待计算</strong>;
  if (net > 0 && net < effectiveDays)
    return (
      <strong className="money">
        <Wheel
          value={1}
          text={
            "< " +
            currencyPrefix(currency, currencySymbol) +
            formatCurrency(1, currency)
          }
        />
        <small>/天</small>
      </strong>
    );
  return <Money currency={currency} daily value={daily} />;
}
export function Badge({
  days,
  effectiveDays = days,
  net,
  daily,
}: {
  days: number;
  effectiveDays?: number;
  net: number;
  daily: number | null;
}) {
  const { currencySymbol, baseCurrency } = useContext(Display);
  const prefix = currencyPrefix(baseCurrency, currencySymbol);
  const unit = baseCurrency === "JPY" ? 1 : 100;
  const label =
    !days || daily === null
      ? ""
      : net < 0
        ? "已赚回"
        : !net
          ? "零成本"
          : net < effectiveDays
            ? "不足 " + prefix + formatCurrency(1, baseCurrency) + "/天"
            : daily < unit
              ? "日均低于 " + prefix + "1"
              : "";
  const old = useRef(daily),
    quiet = useQuiet();
  const shine =
    old.current !== null &&
    daily !== null &&
    old.current >= unit &&
    daily < unit &&
    !quiet;
  useLayoutEffect(() => {
    old.current = daily;
  }, [daily]);
  return label ? (
    <motion.span
      className="badge"
      initial={shine ? { scale: 0.94 } : false}
      animate={{ scale: 1 }}
      transition={mediaSpring}
    >
      {label}
      {shine && <i className="shine" />}
    </motion.span>
  ) : null;
}
export function Original({
  url,
  label = "打开原链接",
}: {
  url: string;
  label?: string;
}) {
  return (
    <a
      href={url}
      rel="noopener noreferrer"
      target="_blank"
      onClick={() => pulse()}
    >
      {label}
      <ExternalLink size={16} />
    </a>
  );
}

export function chineseDate(day: string) {
  const [y, m, d] = day.split("-");
  return day ? y + "年" + Number(m) + "月" + Number(d) + "日" : "请选择日期";
}
