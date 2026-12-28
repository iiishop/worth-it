import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { motion } from "motion/react";
import { Eye, EyeOff, ChevronRight } from "lucide-react";
import type { PayrollProfile } from "../../domain/payroll";
import { pulse } from "../../services/haptics";
import { useQuiet, controlSpring } from "../../theme/motion";
import { clockTime } from "./plan";
import "./pay.css";

const key = "worthit:mask";
const capture =
  Capacitor.getPlatform() === "android"
    ? registerPlugin<{ protect(): Promise<void>; masked(): Promise<void> }>(
        "ScreenPrivacy",
      )
    : undefined;
function visibleEntry() {
  for (const selector of ["main .payLink", "main .payEye"]) {
    const entry = Array.from(
      document.querySelectorAll<HTMLElement>(selector),
    ).find((el) => el.getClientRects().length);
    if (entry) return entry;
  }
}
export function usePrivacyState(profile?: PayrollProfile) {
  // Revealing is a foreground capability. No persistent value can grant it.
  const [masked, setMasked] = useState(true);
  const revealRequest = useRef(0);
  useLayoutEffect(() => {
    if (masked) void capture?.masked().catch(() => {});
  }, [masked]);
  const [salary, show] = useState<"open" | "exiting" | "closed">("closed");
  const salaryActive = salary !== "closed";
  const workspacePaused = masked || salaryActive;
  const suspendedFocus = useRef<HTMLElement | null>(null);
  const wasSalary = useRef(false);
  // Runs on Workspace after its surfaces and portals have reattached. Do
  // not give focus back to an editor on a still-locked salary return.
  useLayoutEffect(() => {
    const returning = wasSalary.current && !salaryActive;
    wasSalary.current = salaryActive;
    if (salaryActive) return;
    if (!workspacePaused) {
      const target = suspendedFocus.current;
      suspendedFocus.current = null;
      if (
        target?.isConnected &&
        !target.closest("[inert]") &&
        target.getClientRects().length
      ) {
        target.focus({ preventScroll: true });
        return;
      }
      const dialog = Array.from(
        document.querySelectorAll<HTMLElement>(".layer [role=dialog]"),
      )
        .reverse()
        .find((el) => !el.closest("[inert]"));
      if (dialog) {
        dialog.focus({ preventScroll: true });
        return;
      }
    }
    if (returning) visibleEntry()?.focus({ preventScroll: true });
  }, [workspacePaused, salaryActive]);
  const [pending, resume] = useState(false);
  const [generation, reset] = useState(0);
  function lock() {
    revealRequest.current++;
    setMasked(true);
    // Each lock must reach other tabs, even after another tab revealed locally.
    try {
      localStorage.setItem(key, crypto.randomUUID());
    } catch {
      /* Private WebViews may disable storage. */
    }
  }
  function restored() {
    suspendedFocus.current = null;
    reset((n) => n + 1);
    resume(false);
    show("closed");
    lock();
  }
  useLayoutEffect(() => {
    const hide = () => {
      revealRequest.current++;
      flushSync(() => setMasked(true));
    };
    const shield = (event: Event) => {
      hide();
      // Acknowledge only after React has detached private surfaces.
      event.preventDefault();
    };
    const background = () => {
      if (document.hidden) hide();
    };
    const sync = (e: StorageEvent) => {
      if (e.key === key) hide();
    };
    document.addEventListener("visibilitychange", background);
    window.addEventListener("worthit:shield", shield);
    window.addEventListener("pagehide", hide);
    window.addEventListener("storage", sync);
    return () => {
      revealRequest.current++;
      document.removeEventListener("visibilitychange", background);
      window.removeEventListener("worthit:shield", shield);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return {
    generation,
    // Paint the destination beneath the exit, but grant input only at closed.
    workspaceVisible: !masked && salary !== "open",
    workspacePaused,
    suspendedFocus,
    salaryActive,
    restored,
    profile,
    masked,
    open: salary === "open",
    pending,
    resume,
    close: () => show("exiting"),
    exited: () =>
      show((current) => (current === "exiting" ? "closed" : current)),
    openConfig: () => {
      pulse("Medium");
      show("open");
    },
    toggle: async () => {
      pulse();
      if (masked) {
        if (document.hidden) return;
        const request = ++revealRequest.current;
        try {
          if (capture) await capture.protect();
        } catch {
          return;
        }
        if (request === revealRequest.current && !document.hidden)
          setMasked(false);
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
      type="button"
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
    <button
      className="payLine payLink"
      onClick={(event) => {
        event.currentTarget.focus({ preventScroll: true });
        openConfig();
      }}
    >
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
