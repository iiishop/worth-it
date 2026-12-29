import { useContext, useMemo, type ReactNode } from "react";
import { daysBetween, plusDays } from "../domain/civil";
import {
  countWorkdays,
  periodFor,
  resolveDay,
  computeDailyBreakEven,
} from "../domain/cnCalendar";
import { bundled } from "../domain/holidayData";
import { roundMinor } from "../domain/startupCost";
import { startupState, type StartupResult as Summary } from "../pages/startup";
import {
  clock,
  earnedAtWork,
  type EarningsFrame,
  type EarningsSchedule,
} from "./earningsClock";
import { Display, groupedAmount } from "./Parts";
import "./salaryTargets.css";

type Props = {
  summary: Summary | null;
  // Same observation and schedule as the salary hero, never a second timer.
  salary: { frame: EarningsFrame; schedule: EarningsSchedule } | null;
  horizon?: ReactNode;
  expanded: boolean;
  recalculated?: boolean;
  onExpandedChange: (expanded: boolean) => void;
  onEstimate: () => void;
  onAttendance: () => void;
  onConfigure: () => void;
};

function estimateIssue(summary: Summary | null, date: string, base: string) {
  if (
    !summary ||
    summary.query.asOfDate !== date ||
    summary.query.ownerScope === "all" ||
    summary.query.ownerScope.ownerId !== "self"
  )
    return "等待本人今日估算";
  if (summary.query.baseCurrency !== base) return "缺少同币种估算";
  return null;
}

export function estimateNotes(summary: Summary) {
  const labels = {
    durable: "耐用品",
    consumable: "消耗品",
    fixed: "固定开支",
    instant: "日常消费",
  };
  const notes = new Set<string>();
  if (summary.buckets.instant.sources.some((source) => source.days90 === 1))
    notes.add("日常消费仅有一天记录");
  for (const row of Object.values(summary.buckets)) {
    for (const gap of row.gaps) {
      switch (gap.reason) {
        case "no_cycle":
          notes.add("消耗品已按 30 天首次估算");
          break;
        case "pending_pool":
          notes.add("储值卡待估");
          break;
        case "review_pool":
          notes.add("储值余额待核实");
          break;
        case "stale":
          notes.add("日常消费近期无记录");
          break;
        default:
          notes.add(labels[row.kind] + "有待核对项");
      }
    }
  }
  return [...notes].join(" · ");
}

function unavailable(summary: Summary, cost: number | null) {
  if (summary.rawMinor < 0) return "净抵减，今天无需覆盖";
  if (!summary.rawMinor) return "今天无需回本";
  if (cost === null) return "缺人民币汇率，暂不比较";
  if (!cost) return "不足一分，暂不计算回本";
  return null;
}

function money(minor: number) {
  return "¥" + groupedAmount(minor, "CNY");
}

function attendance(date: string, { calendar, cutoff }: EarningsSchedule) {
  const period = periodFor(date, cutoff);
  const days = daysBetween(period.start, period.end);
  const work = countWorkdays(period, calendar);
  const changes: string[] = [];
  const overrides = {
    leave: "请假",
    paidLeave: "带薪休假",
    overtime: "加班",
    rest: "休息",
    work: "出勤",
  };
  for (let d = period.start; d < period.end; d = plusDays(d, 1)) {
    const year = Number(d.slice(0, 4));
    const holiday = calendar.years?.[year] ?? bundled[year];
    const override = calendar.overrides?.[d];
    if (override) changes.push(d.slice(5) + " " + overrides[override]);
    else if (holiday?.work.includes(d)) changes.push(d.slice(5) + " 调休补班");
    else if (holiday?.off.includes(d)) changes.push(d.slice(5) + " 放假");
  }
  return { period, days, work, changes };
}

function Target({
  frame,
  cost,
  label,
  partial,
}: {
  frame: EarningsFrame;
  cost: number;
  label: string;
  partial: boolean;
}) {
  const { live } = frame;
  const result =
    frame.cost === cost ? frame.result : computeDailyBreakEven(live, cost);
  if (result.progress === null) return null;
  const time =
    result.at === null ? null : clock((result.at - live.midnight) / 1000);
  let timing = "今天工时不够";
  if (time && result.at !== null) {
    if (!earnedAtWork(live, result.at))
      timing = (result.shortfall ? "预计 " : "") + time + "（含带薪休假计薪）";
    else if (result.shortfall) timing = "预计 " + time;
    else timing = (partial ? "估算部分达标时间 " : "已覆盖于 ") + time;
  }
  return (
    <>
      <strong>
        {label} {money(cost)}
      </strong>
      <span className="targetTrack">
        <progress
          aria-label={partial ? label + "（仅已知和估算部分）" : label}
          max={100}
          value={result.progress}
        />
        <i aria-hidden="true" />
      </span>
      <span className="targetResult">
        {result.shortfall
          ? "还差 " + money(result.shortfall)
          : "预估余量 " + money(result.surplus)}{" "}
        · {timing}
      </span>
    </>
  );
}

export function SalaryTargets({
  summary,
  salary,
  horizon,
  expanded,
  recalculated,
  onExpandedChange,
  onEstimate,
  onAttendance,
  onConfigure,
}: Props) {
  const { baseCurrency } = useContext(Display);

  const date = salary?.frame.live.date;
  const plan = salary?.schedule;
  const cycle = useMemo(
    () => (date && plan ? attendance(date, plan) : null),
    [date, plan],
  );
  const notes = useMemo(
    () => (summary ? estimateNotes(summary) : ""),
    [summary],
  );
  if (!salary || !cycle)
    return (
      <button type="button" onClick={onConfigure}>
        设置工资
      </button>
    );
  const { frame, schedule } = salary;
  const { live } = frame;
  const issue = estimateIssue(summary, live.date, baseCurrency);
  if (issue || !summary)
    return (
      <button type="button" onClick={onEstimate}>
        {issue} · 核对本人估算
      </button>
    );

  const { known: hasBasis } = startupState(summary);
  // Today converts foreign totals once using the same quote as the clock.
  const cost = baseCurrency === "CNY" ? summary.displayMinor : frame.cost;
  const reason = hasBasis
    ? unavailable(summary, cost)
    : notes
      ? "成本待估"
      : "暂无记录";
  const scope = notes ? "仅按已知和估算部分" : "";
  if (reason || cost === null)
    return (
      <button type="button" onClick={onEstimate}>
        {notes && <small>{notes} · </small>}
        {hasBasis && scope && scope + "，"}
        <span>{reason}</span> · 核对本人估算
      </button>
    );
  const { period, days, work, changes } = cycle;
  const day = resolveDay(live.date, schedule.calendar);
  const override = schedule.calendar.overrides?.[live.date];
  let pause: string | null = null;
  if (!frame.hasWork) {
    if (!work) pause = "没有应出勤日，无法分摊";
    else if (day.work) pause = "未设置班段";
    else {
      const reason =
        live.parts.length || day.paidLeave
          ? "带薪休假"
          : override === "leave"
            ? "今天请假"
            : "今天休息";
      pause = reason + "，今天不计回本";
    }
  }
  const basis = baseCurrency === "CNY" ? summary.rawMinor : cost;
  const canShare = day.work && work > 0;
  const scaled =
    pause || !live.known || !canShare ? null : (basis * days) / work;
  const shared =
    scaled !== null && scaled <= Number.MAX_SAFE_INTEGER
      ? roundMinor(scaled)
      : null;
  const merged = shared === cost;
  // A rounded first line can differ by a cent after scaling. Show the operand
  // at higher precision when that would make the displayed math misleading.
  const operand =
    shared !== null && Math.round((cost * days) / work) !== shared
      ? "¥" + (basis / 100).toFixed(4)
      : money(cost);
  function toggle() {
    onExpandedChange(!expanded);
  }
  return (
    <section
      className="salary-targets earnings-result"
      aria-label="本人今日回本"
    >
      <button type="button" onClick={onEstimate}>
        {!pause && horizon}
        {notes && (
          <small>
            {scope} · {notes}
          </small>
        )}
        {pause ? (
          <span>本人今日估算 {money(cost)}</span>
        ) : (
          <Target
            partial={!!notes}
            label="本人今日估算"
            frame={frame}
            cost={cost}
          />
        )}
      </button>
      {pause ? (
        <p>{pause}</p>
      ) : (
        <>
          {recalculated && <small>按新成本重算</small>}
          {!canShare ? (
            <p>跨夜班延续到今天，今天不分摊休息日</p>
          ) : !live.known ? (
            <p>考勤信息不足，分摊待估</p>
          ) : (
            <>
              {shared !== null && !merged && (
                <Target
                  partial={!!notes}
                  label="含休息日的工作日目标"
                  frame={frame}
                  cost={shared}
                />
              )}
              <button type="button" onClick={toggle} aria-expanded={expanded}>
                分摊休息日{merged && " · 两道目标相同"}{" "}
                <span>{expanded ? "收起" : "展开"}</span>
              </button>
              {shared === null ? (
                <p>金额超出可计算范围</p>
              ) : (
                expanded && (
                  <small>
                    {operand} × {days} ÷ {work} ≈ {money(shared)}
                    {baseCurrency === "CNY"
                      ? "（按未舍入估算折算）"
                      : "（按折回人民币的目标分摊）"}
                  </small>
                )
              )}
            </>
          )}
          <small>余量仅作估算，实际结余请看账本</small>
        </>
      )}
      {(pause || !canShare || !live.known || expanded) && (
        <button type="button" onClick={onAttendance}>
          考勤依据 · {period.start} 至 {plusDays(period.end, -1)}
          {live.known && " · " + days + " 个自然日，" + work + " 个应出勤日"}
          {changes.length > 0 && <small>{changes.join("、")}</small>}
          <span>查看工资与班段 ›</span>
        </button>
      )}
    </section>
  );
}
