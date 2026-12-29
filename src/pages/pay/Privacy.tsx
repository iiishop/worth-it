import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ChevronRight } from "lucide-react";
import type { PayrollProfile } from "../../domain/payroll";
import { pulse } from "../../services/haptics";
import "./pay.css";

function visibleEntry() {
  for (const selector of ["main .payLink", "main h1"]) {
    const entry = Array.from(
      document.querySelectorAll<HTMLElement>(selector),
    ).find((el) => el.getClientRects().length);
    if (entry) return entry;
  }
}
export function usePrivacyState(profile?: PayrollProfile) {
  const [salary, show] = useState<"open" | "exiting" | "closed">("closed");
  const salaryActive = salary !== "closed";
  const workspacePaused = salaryActive;
  const suspendedFocus = useRef<HTMLElement | null>(null);
  const wasSalary = useRef(false);
  useLayoutEffect(() => {
    const returning = wasSalary.current && !salaryActive;
    wasSalary.current = salaryActive;
    if (!returning) return;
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
    visibleEntry()?.focus({ preventScroll: true });
  }, [salaryActive]);
  const [pending, resume] = useState(false);
  const [generation, reset] = useState(0);
  function restored() {
    suspendedFocus.current = null;
    reset((n) => n + 1);
    resume(false);
    show("closed");
  }
  return {
    generation,
    // Paint the destination beneath the exit, but grant input only at closed.
    workspaceVisible: salary !== "open",
    workspacePaused,
    suspendedFocus,
    salaryActive,
    restored,
    profile,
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
  };
}
export const Privacy = createContext<ReturnType<typeof usePrivacyState> | null>(
  null,
);
export function usePayroll() {
  return useContext(Privacy)!;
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
