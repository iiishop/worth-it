import type { EarningsSchedule } from "../../components/earningsClock";
import { createContext, useContext, useState, useMemo } from "react";
import { ChevronRight, ArrowLeft, Ticket, Sunrise } from "lucide-react";
import { LiveEarningsHero } from "../../components/LiveEarningsHero";
import { Layer } from "../../components/Layer";
import { Money } from "../../components/Parts";
import { withFixedCosts, poolDaily } from "../../data/posting";
import { computeDailyLivingCost } from "../../domain/cost";
import { periodFor } from "../../domain/cnCalendar";
import { plusDays, daysBetween } from "../../domain/civil";
import { projectMonth } from "../../domain/payroll";
import { product } from "../../domain/currency";
import { chargeSchema, reminders } from "../../domain/recurring";
import type { Snapshot } from "../Home";
import { forecast } from "./plan";
import { EyeButton, PayLink, usePayroll } from "./Privacy";
import { pulse } from "../../services/haptics";
import "./tickets.css";

export const Finance = createContext<{
  data: Snapshot;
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
      <small>{stats ? "本月全部记录" : "查看"} ›</small>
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
        (r) => r.active && r.remindDays && chargeSchema.safeParse(r).success,
      ),
      ctx.today,
    );
  }, [ctx?.data.charges, ctx?.today]);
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
  const profile = data.profile;
  if (!profile) return null;
  const { cutoff, calendar, shifts, payDay, move } = profile;
  const { start, end } = periodFor(today, cutoff);
  const year = Number(
    projectMonth(profile, plusDays(end, -1)).date.slice(0, 4),
  );
  const event = forecast(profile, year)
    .flatMap((m) => m.events)
    .find((e) => e.start === start);
  if (!event) throw Error();
  return { cutoff, calendar, shifts, payDay, move, net: event.net };
}
function calculate(data: Snapshot, today: string) {
  const daily = computeDailyLivingCost(
    data.items,
    Number(today.slice(-2)),
    today,
  );
  const poolCost = poolDaily(data.pools, today);
  const total = withFixedCosts(
    daily.totalDailyLivingCents + poolCost,
    data.postings,
    data.flows,
    today,
    "",
    "",
    data.charges,
  );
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
  return { daily, total, cost, fx, poolCost };
}
export function Today({
  close,
  active,
}: {
  close: () => void;
  active: boolean;
}) {
  const { data, today } = useContext(Finance)!;
  const { masked, openConfig } = usePayroll();
  const [detail, show] = useState(false);
  const result = useMemo(() => {
    try {
      return { schedule: currentPay(data, today), ...calculate(data, today) };
    } catch {
      return null;
    }
  }, [data, today]);
  const daily = result?.daily;
  const poolCost = result?.poolCost ?? 0;
  const total = result?.total;
  return (
    <Layer detail slide label="今日回本" close={close}>
      <div className="payPage">
        <header>
          <button aria-label="返回" onClick={close}>
            <ArrowLeft />
          </button>
          <h2>今日回本</h2>
          <EyeButton />
        </header>
        <small>{today} · 上海时间 · 人民币</small>
        {result ? (
          <LiveEarningsHero
            schedule={result.schedule}
            cost={result.cost}
            masked={masked}
            active={active && !detail}
            onConfigure={openConfig}
            onPeriod={openConfig}
            onWork={openConfig}
            onCost={() => {
              pulse();
              show(true);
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
        <button
          className="payLine financeLink"
          onClick={() => {
            pulse();
            show(true);
          }}
        >
          开机成本 · 本月全部记录
          <ChevronRight />
        </button>
        <PayLink />
        <ChargeLink />
        {detail && daily && (
          <Layer label="开机成本" close={() => show(false)}>
            <div className="stack">
              <h2>开机成本</h2>
              <small>
                本月截至 {today} · 全部归属 · 有效 {daily.effectiveDays} 天
              </small>
              {(
                [
                  ["在役好物", daily.durableDailyCents],
                  ["消耗品", daily.consumableDailyCents],
                  ["餐饮与日常", daily.instantDailyCents],
                  ...(poolCost ? [["储值额度池", poolCost] as const] : []),
                  [
                    "固定扣费 · 今天",
                    total == null
                      ? null
                      : total - daily.totalDailyLivingCents - poolCost,
                  ],
                ] as const
              ).map(([name, value]) => (
                <div key={name} className="payLine">
                  {name}
                  {value === null ? "待核" : <Money value={value} daily />}
                </div>
              ))}
              <button className="soft" onClick={() => show(false)}>
                返回
              </button>
            </div>
          </Layer>
        )}
      </div>
    </Layer>
  );
}
