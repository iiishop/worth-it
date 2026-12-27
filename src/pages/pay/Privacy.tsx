import { createContext, useContext, useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";
import { motion } from "motion/react";
import { Eye, EyeOff, ChevronRight } from "lucide-react";
import type { PayrollProfile } from "../../domain/payroll";
import { pulse } from "../../services/haptics";
import { useQuiet, controlSpring } from "../../theme/motion";
import { clockTime } from "./plan";
import "./pay.css";

const key = "worthit:mask";
export function usePrivacyState(profile?: PayrollProfile, hasRuns = false) {
  const [visible, set] = useState<boolean | undefined>();
  const [open, show] = useState(false);
  const [pending, resume] = useState(false);
  const [generation, reset] = useState(0);
  const protectedData = !!profile || hasRuns;
  const masked = !(
    visible ??
    (!protectedData && localStorage.getItem(key) !== "1")
  );
  function restored(sensitive: boolean) {
    reset((n) => n + 1);
    resume(false);
    show(false);
    if (sensitive || protectedData || localStorage.getItem(key)) lock();
  }
  function lock() {
    localStorage.setItem(key, "1");
    set(false);
  }
  useLayoutEffect(() => {
    const hide = () => flushSync(() => set(false));
    const background = () => {
      if (
        document.hidden &&
        (visible ||
          protectedData ||
          pending ||
          open ||
          localStorage.getItem(key))
      )
        hide();
    };
    const sync = (e: StorageEvent) => {
      if (e.key === key && e.newValue === "1") hide();
    };
    document.addEventListener("visibilitychange", background);
    window.addEventListener("pagehide", hide);
    window.addEventListener("storage", sync);
    return () => {
      document.removeEventListener("visibilitychange", background);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("storage", sync);
    };
  }, [visible, protectedData, pending, open]);
  return {
    keepVisible: () => {
      if (!masked && !document.hidden) set(true);
    },
    generation,
    restored,
    profile,
    masked,
    open,
    pending,
    resume,
    lock,
    close: () => show(false),
    openConfig: () => {
      pulse("Medium");
      if (!masked) set(true);
      show(true);
    },
    toggle: () => {
      pulse();
      if (masked) {
        localStorage.setItem(key, "0");
        set(true);
      } else lock();
    },
  };
}
export const Privacy = createContext<ReturnType<typeof usePrivacyState> | null>(
  null,
);
export function usePayroll() {
  return useContext(Privacy)!;
}
export function EyeButton() {
  const { masked, toggle } = usePayroll();
  const quiet = useQuiet();
  return (
    <button
      className="payEye"
      onClick={toggle}
      aria-label={masked ? "显示薪资" : "隐藏薪资"}
    >
      <motion.span
        key={String(masked)}
        initial={quiet ? false : { scale: 0.88 }}
        animate={{ scale: 1 }}
        transition={controlSpring}
      >
        {masked ? <EyeOff size={20} /> : <Eye size={20} />}
      </motion.span>
    </button>
  );
}
export function PayLink() {
  const context = useContext(Privacy);
  if (!context) return null;
  const { profile, openConfig, pending } = context;
  return (
    <button className="payLine payLink" onClick={openConfig}>
      {profile ? "工资拆解" : "设置工资"}
      <span>
        {pending ? "继续填写" : profile ? "调整工资" : "班段与发薪日"}{" "}
        <ChevronRight size={16} />
      </span>
    </button>
  );
}
export function Masked({
  tab,
  ledger,
  choose,
}: {
  tab: string;
  ledger: boolean;
  choose: (ledger: boolean) => void;
}) {
  const { profile } = usePayroll();
  return (
    <>
      <header className="pageHead">
        <h1>{tab === "物品" ? "记物" : tab}</h1>
        <EyeButton />
      </header>
      {tab === "物品" && (
        <div className="payLine">
          <button onClick={() => choose(false)}>物品库</button>
          <button onClick={() => choose(true)}>账本</button>
        </div>
      )}
      <section className="paySection">
        <small>金额已隐藏</small>
        {(tab === "统计"
          ? ["净资产", "总投入", "每日成本"]
          : tab === "设置"
            ? ["薪资"]
            : ledger
              ? ["净结余", "总入账", "生活支出"]
              : ["物品总额", "日均成本"]
        ).map((label) => (
          <div key={label} className="payLine">
            {label}
            <b>****</b>
          </div>
        ))}
        <PayLink />
        {profile && (
          <small>
            {profile.shifts
              .map(([s, e]) => clockTime(s) + "–" + clockTime(e))
              .join("　")}{" "}
            · {profile.payDay} 日发薪
          </small>
        )}
        <p>点右上角眼睛显示金额和明细</p>
      </section>
    </>
  );
}
