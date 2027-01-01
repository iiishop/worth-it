import type { EarningsSchedule } from "../../components/earningsClock";
import { createContext, useContext, useState, useMemo } from "react";
import { ChevronRight, ArrowLeft, Ticket, Sunrise } from "lucide-react";
import { LiveEarningsHero } from "../../components/LiveEarningsHero";
import { Layer } from "../../components/Layer";

import { StartupLedger, type StartupRoutes } from "../StartupLedger";
import { type StartupResult, startupState } from "../startup";
import { periodFor } from "../../domain/cnCalendar";
import { plusDays, daysBetween } from "../../domain/civil";
import { projectMonth } from "../../domain/payroll";
import { product } from "../../domain/currency";
import { chargeSchema, reminders } from "../../domain/recurring";
import type { Snapshot } from "../Home";
import { forecast } from "./plan";
import { PayLink, usePayroll } from "./Privacy";
import { pulse } from "../../services/haptics";
import "./tickets.css";

export const Finance = createContext<{
  data: Snapshot;
  routes: StartupRoutes;
  startup: (owner: string) => StartupResult;
  today: string;
  open: (id?: string) => void;
  earnings: () => void;
} | null>(null);
export function ChargeLink() {
  const ctx = useContext(Finance);
  return (
    ctx && (
      <button
        className="payLine financeLink"
        aria-label="周期扣费"
        onClick={() => ctx.open()}
      >
        <Ticket size={20} />
        周期扣费
        <ChevronRight size={18} />
      </button>
    )
  );
}
export function TodayLink({ stats = false }: { stats?: boolean }) {
  const ctx = useContext(Finance);
  if (!ctx) return null;
  return (
    <button className="payLine financeLink" onClick={ctx.earnings}>
      <Sunrise size={20} />
      {stats ? "用今天的成本算回本" : "今日回本"}
      <small>{stats ? "本人今日估算" : "查看"} ›</small>
    </button>
  );
}
export function Reminder() {
  const ctx = useContext(Finance);
  const [hidden, hide] = useState(() => {
    try {
      return localStorage.getItem("charge-dismissed");
    } catch {
      return null;
    }
  });
  const entries = useMemo(() => {
    if (!ctx) return [];
    return reminders(
      ctx.data.charges.filter(
        (r) =>
          !r.deletedAt &&
          r.active &&
          r.remindDays &&
          chargeSchema.safeParse(r).success,
      ),
      ctx.today,
      ctx.data.postings,
    );
  }, [ctx?.data.charges, ctx?.data.postings, ctx?.today]);
  if (!ctx || !entries.length || hidden === ctx.today) return null;
  const first = entries[0];
  return (
    <div className="chargeHint">
      <button onClick={() => ctx.open(first.id)}>
        {entries.length === 1
          ? first.name + " " + daysBetween(ctx.today, first.date) + " 天后续费"
          : entries.length + " 笔即将到期"}{" "}
        · 查看
      </button>
      <button
        aria-label="今天收起提醒"
        onClick={() => {
          pulse();
          hide(ctx.today);
          try {
            localStorage.setItem("charge-dismissed", ctx.today);
          } catch {
            /* session only */
          }
        }}
      >
        ×
      </button>
    </div>
  );
}

export function currentPay(
  data: Snapshot,
  today: string,
): EarningsSchedule | null {
  return scheduleFor(data.profile, today);
}

export function scheduleFor(
  profile: Snapshot["profile"],
  today: string,
  rows?: ReturnType<typeof forecast>,
) {
  if (!profile) return null;
  const { cutoff, calendar, shifts, payDay, move } = profile;
  const { start, end } = periodFor(today, cutoff);
  // The current attendance period may be paid outside the preview year.
  let event = rows?.flatMap((m) => m.events).find((e) => e.start === start);
  if (!event) {
    const year = Number(
      projectMonth(profile, plusDays(end, -1)).date.slice(0, 4),
    );
    event = forecast(profile, year)
      .flatMap((m) => m.events)
      .find((e) => e.start === start);
  }
  if (!event) throw Error();
  // A shortfall stays in payroll for review and cannot fund a live clock.
  if (event.net < 0) return null;
  return { cutoff, calendar, shifts, payDay, move, net: event.net };
}
export function salaryEstimate(
  data: Snapshot,
  startup: (owner: string) => StartupResult,
) {
  const summary = startup("self");
  const today = summary.query.asOfDate;
  const { known, gaps } = startupState(summary);
  const total = known ? summary.displayMinor : null;
  const base = data.settings.baseCurrency;
  const fx = data.cache.find(
    (r) => r.baseCurrency === base && r.currency === "CNY" && r.date <= today,
  );
  let cost = total;
  if (base !== "CNY" && total !== null) {
    // Salary is denominated in fen. Invert the base-per-yuan quote once, without floats.
    const [whole, frac = ""] = (fx?.rateToBase ?? "").split(".");
    cost = fx
      ? product(
          [],
          BigInt(total) *
            10n ** BigInt(frac.length) *
            (base === "JPY" ? 100n : 1n),
          BigInt(whole + frac),
        )
      : null;
  }
  return {
    summary,
    total,
    cost: cost === null ? null : Math.max(0, cost),
    fx,
    partial: gaps.length > 0,
  };
}
export function Today({
  close,
  active,
}: {
  close: () => void;
  active: boolean;
}) {
  const { data, today, routes, startup } = useContext(Finance)!;
  const { openConfig } = usePayroll();
  const [detail, show] = useState(false);
  const [expanded, expand] = useState(() => {
    try {
      return localStorage.getItem("salary-share-days") === "1";
    } catch {
      return false;
    }
  });
  function changeExpanded(value: boolean) {
    pulse();
    expand(value);
    try {
      localStorage.setItem("salary-share-days", value ? "1" : "0");
    } catch {
      /* Session only. */
    }
  }
  function openEstimate() {
    pulse();
    show(true);
  }
  const result = useMemo(() => {
    try {
      return {
        schedule: currentPay(data, today),
        ...salaryEstimate(data, startup),
      };
    } catch {
      return null;
    }
  }, [data, today, startup]);
  return (
    <Layer detail slide label="今日回本" close={close}>
      <div className="payPage">
        <header>
          <button aria-label="返回" onClick={close}>
            <ArrowLeft />
          </button>
          <h2>今日回本</h2>
        </header>
        <small>{today} · 上海时间 · 人民币</small>
        {result && data.profile && !result.schedule ? (
          <em>本期工资负差待核，暂不估算已赚与回本</em>
        ) : result ? (
          <LiveEarningsHero
            schedule={result.schedule}
            cost={result.cost}
            active={active && !detail}
            onConfigure={openConfig}
            onPeriod={openConfig}
            onWork={openConfig}
            targets={{
              summary: result.summary,
              expanded,
              onExpandedChange: changeExpanded,
              onEstimate: openEstimate,
              onAttendance: openConfig,
            }}
          />
        ) : (
          <em>金额超出范围，请检查工资与成本</em>
        )}
        {data.settings.baseCurrency !== "CNY" && (
          <small>
            {result?.fx
              ? "按 " + result.fx.date + " 报价折回人民币"
              : "缺人民币汇率，暂不比较"}
          </small>
        )}
        {result?.partial && !result.schedule && (
          <small>
            {result.total === null
              ? "暂无估算依据"
              : "按可估部分计算，待核项见本人估算"}
          </small>
        )}
        {result && result.summary.rawMinor < 0 && (
          <small>净抵减，不计作今日收入</small>
        )}
        <button className="payLine financeLink" onClick={openEstimate}>
          开机成本 · 本人今日估算
          <ChevronRight />
        </button>
        <PayLink />
        <ChargeLink />
        {detail && result && (
          <Layer label="开机成本" close={() => show(false)}>
            <StartupLedger
              data={data}
              routes={routes}
              summary={result.summary}
            />
            <button className="soft" onClick={() => show(false)}>
              返回
            </button>
          </Layer>
        )}
      </div>
    </Layer>
  );
}
