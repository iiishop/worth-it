import { useContext } from "react";
import { daysBetween, plusDays } from "../domain/civil";
import {
  countWorkdays,
  periodFor,
  resolveDay,
  computeDailyBreakEven,
} from "../domain/cnCalendar";
import { roundMinor } from "../domain/startupCost";
import type { startupSummary } from "../domain/startupSummary";
import {
  clock,
  type EarningsFrame,
  type EarningsSchedule,
} from "./earningsClock";
import { Display, groupedAmount } from "./Parts";
import "./salaryTargets.css";

type Summary = ReturnType<typeof startupSummary>;
type Props = {
  summary: Summary | null;
  // Same observation and schedule as the salary hero, never a second timer.
  salary: { frame: EarningsFrame; schedule: EarningsSchedule } | null;
  masked: boolean;
  expanded: boolean;
  recalculated?: boolean;
  onExpandedChange: (expanded: boolean) => void;
  onEstimate: () => void;
  onAttendance: () => void;
  onConfigure: () => void;
};

function estimateIssue(summary: Summary | null, date: string) {
  if (
    !summary ||
    summary.query.asOfDate !== date ||
    summary.query.ownerScope === "all" ||
    summary.query.ownerScope.ownerId !== "self"
  )
    return "等待本人今日估算";
  if (summary.query.baseCurrency !== "CNY") return "缺少同币种估算";
  return null;
}

function estimateNotes(summary: Summary) {
  const labels = {
    durable: "耐用品",
    consumable: "消耗品",
    fixed: "固定开支",
    instant: "日常消费",
  };
  const notes = new Set<string>();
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
        case "isolated":
          notes.add("日常消费仅有一天记录");
          break;
        default:
          notes.add(labels[row.kind] + "有待核对项");
      }
    }
  }
  return [...notes].join(" · ");
}

function unavailable(summary: Summary) {
  if (summary.rawMinor < 0) return "净抵减，今天无需覆盖";
  if (!summary.rawMinor) return "今天无需覆盖";
  if (!summary.displayMinor) return "不足一分，暂不计算回本";
  return null;
}

function money(minor: number) {
  return "¥" + groupedAmount(minor, "CNY");
}

function Target({
  live,
  cost,
  label,
  partial,
}: {
  live: EarningsFrame["live"];
  cost: number;
  label: string;
  partial: boolean;
}) {
  const result = computeDailyBreakEven(live, cost);
  if (result.progress === null) return null;
  const time =
    result.at === null ? null : clock((result.at - live.midnight) / 1000);
  return (
    <>
      <strong>
        {label} {money(cost)}
      </strong>
      <progress
        aria-label={partial ? label + "（仅已知和估算部分）" : label}
        max={100}
        value={result.progress}
      />
      <span>
        {result.shortfall
          ? "还差 " + money(result.shortfall)
          : "预估余量 " + money(result.surplus)}{" "}
        ·{" "}
        {time
          ? (result.shortfall
              ? "预计 "
              : partial
                ? "估算部分达标时间 "
                : "已覆盖于 ") + time
          : "今天工时不够"}
      </span>
    </>
  );
}

export function SalaryTargets({
  summary,
  salary,
  masked,
  expanded,
  recalculated,
  onExpandedChange,
  onEstimate,
  onAttendance,
  onConfigure,
}: Props) {
  const { baseCurrency } = useContext(Display);
  if (masked) return null;
  if (!salary)
    return (
      <button type="button" onClick={onConfigure}>
        设置工资
      </button>
    );
  const { frame, schedule } = salary;
  const { live } = frame;
  const issue =
    baseCurrency === "CNY"
      ? estimateIssue(summary, live.date)
      : "缺少同币种估算";
  if (issue || !summary)
    return (
      <button type="button" onClick={onEstimate}>
        {issue} · 核对本人估算
      </button>
    );
  const notes = estimateNotes(summary);
  const hasBasis = Object.values(summary.buckets).some(
    (row) => row.sources.length || row.state === "known_zero",
  );
  const reason = hasBasis
    ? unavailable(summary)
    : notes
      ? "成本待估"
      : "暂无记录";
  const scope = notes ? "仅按已知和估算部分" : "";
  if (reason)
    return (
      <button type="button" onClick={onEstimate}>
        {notes && <small>{notes} · </small>}
        {hasBasis && scope && scope + "，"}
        {reason} · 核对本人估算
      </button>
    );
  const period = periodFor(live.date, schedule.cutoff);
  const days = daysBetween(period.start, period.end);
  const work = countWorkdays(period, schedule.calendar);
  const day = resolveDay(live.date, schedule.calendar);
  const override = schedule.calendar.overrides?.[live.date];
  const pause = !work
    ? "没有应出勤日，无法分摊"
    : !day.work
      ? (day.paidLeave
          ? "带薪休假"
          : override === "leave"
            ? "今天请假"
            : "今天休息") + "，今天不计回本"
      : !live.parts.length
        ? "未设置班段"
        : null;
  const cost = summary.displayMinor;
  const scaled = pause || !live.known ? null : (summary.rawMinor * days) / work;
  const shared =
    scaled !== null && scaled <= Number.MAX_SAFE_INTEGER
      ? roundMinor(scaled)
      : null;
  const merged = shared === cost;
  function toggle() {
    onExpandedChange(!expanded);
  }
  return (
    <section className="salary-targets" aria-label="本人今日回本">
      <button type="button" onClick={onEstimate}>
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
            live={live}
            cost={cost}
          />
        )}
      </button>
      {pause ? (
        <p>{pause}</p>
      ) : (
        <>
          {recalculated && <small>按新成本重算</small>}
          {!live.known ? (
            <p>考勤信息不足，分摊待估</p>
          ) : (
            <>
              <button type="button" onClick={toggle} aria-expanded={expanded}>
                分摊休息日{merged && " · 两道目标相同"}{" "}
                {expanded ? "收起" : "展开"}
              </button>
              {expanded &&
                (shared === null ? (
                  <p>金额超出可计算范围</p>
                ) : (
                  <>
                    {!merged && (
                      <Target
                        partial={!!notes}
                        label="含休息日的工作日目标"
                        live={live}
                        cost={shared}
                      />
                    )}
                    <small>
                      {money(cost)} × {days} ÷ {work} ≈ {money(shared)}
                      （按未舍入估算折算）
                    </small>
                  </>
                ))}
            </>
          )}
          <small>余量仅作估算，实际结余请看账本</small>
        </>
      )}
      {(pause || !live.known || expanded) && (
        <button type="button" onClick={onAttendance}>
          考勤依据 · {period.start} 至 {plusDays(period.end, -1)}
          {live.known && " · " + days + " 个自然日，" + work + " 个应出勤日"}
        </button>
      )}
    </section>
  );
}
