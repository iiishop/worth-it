import { animate } from "motion";
import { useLayoutEffect, useRef, useState } from "react";
import { ChevronRight, Sunrise } from "lucide-react";
import { digitRoll, useQuiet } from "../theme/motion";
import {
  clock,
  useEarningsClock,
  type EarningsFrame,
  type EarningsSchedule,
} from "./earningsClock";
import { SalaryTargets, estimateNotes } from "./SalaryTargets";
import type { StartupResult } from "../pages/startup";
import "./liveEarnings.css";

export interface LiveEarningsProps {
  schedule: EarningsSchedule | null;
  /** Same basis as schedule.net, in CNY fen. null means incomplete pricing. */
  cost: number | null;
  active?: boolean;
  targets?: {
    summary: StartupResult;
    expanded: boolean;
    onExpandedChange: (expanded: boolean) => void;
    onEstimate: () => void;
    onAttendance: () => void;
  };
  onConfigure: () => void;
  onPeriod?: () => void;
  onCost?: () => void;
  onWork?: () => void;
}

export function LiveEarningsHero(props: LiveEarningsProps) {
  if (!props.schedule)
    return (
      <section className="earnings earnings-empty">
        <Sunrise size={36} />
        <h2>算算今天赚了多少</h2>
        <p>填到手工资和上下班时间，就能看今天赚了多少。</p>
        <button type="button" onClick={props.onConfigure}>
          开始设置
          <ChevronRight size={18} />
        </button>
      </section>
    );
  return <Configured {...props} schedule={props.schedule} />;
}

function Row({
  open,
  children,
}: {
  open?: () => void;
  children: React.ReactNode;
}) {
  return open ? (
    <button type="button" className="earnings-row" onClick={open}>
      {children}
      <ChevronRight size={16} />
    </button>
  ) : (
    <div className="earnings-row">{children}</div>
  );
}

function Digit({ value, roll }: { value: string; roll: boolean }) {
  const element = useRef<HTMLSpanElement>(null);
  const last = useRef(value);
  useLayoutEffect(() => {
    const previous = last.current;
    last.current = value;
    if (!roll || previous === value) return;
    const strip = element.current!;
    strip.dataset.previous = previous;
    const animation = animate(
      strip,
      { transform: ["translateY(100%)", "translateY(0%)"] },
      digitRoll,
    );
    return () => {
      animation.cancel();
      delete strip.dataset.previous;
    };
  }, [value, roll]);
  return (
    <span className="earnings-digit">
      <span aria-hidden="true" ref={element}>
        {value}
      </span>
    </span>
  );
}

function Amount({ fen, roll }: { fen: number; roll?: boolean }) {
  const digits = String(fen).padStart(3, "0");
  const groups = digits
    .slice(0, -2)
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",")
    .split(",");
  groups[groups.length - 1] += "." + digits.slice(-2);
  return (
    <span className="earnings-money">
      {roll !== undefined && (
        <span className="sr-only">¥{groups.join(",")}</span>
      )}
      {groups.map((group, i) => (
        <span aria-hidden={roll !== undefined} key={groups.length - i}>
          {i === 0 && <span className="earnings-symbol">¥</span>}
          {group
            .split("")
            .map((d, j) =>
              roll !== undefined && d !== "." ? (
                <Digit key={group.length - j} value={d} roll={roll} />
              ) : (
                d
              ),
            )}
          {i < groups.length - 1 && ","}
        </span>
      ))}
    </span>
  );
}

export function BreakEvenProgress({
  targets,
  schedule,
  frame,
  flash,
}: {
  frame: EarningsFrame;
  flash: boolean;
  targets?: LiveEarningsProps["targets"];
  schedule: EarningsSchedule;
}) {
  const { cost, live, result, now, breakEvenTime: at } = frame;
  // The Shanghai date key resets the cost comparison on a new day.
  const previousCost = useRef(cost);
  const [recalculated, setRecalculated] = useState(false);
  useLayoutEffect(() => {
    setRecalculated(
      previousCost.current !== null &&
        cost !== null &&
        previousCost.current !== cost,
    );
    previousCost.current = cost;
  }, [cost]);
  const reached = result.shortfall === 0;
  const level = cost ? Math.max(0.1, 0.88 - (0.38 * live.today) / cost) : 0;
  const horizon = !!live.parts.length && (
    <div aria-hidden="true" className="earnings-land" data-covered={reached}>
      <i className="earnings-sun" />
      <div
        className="earnings-sea"
        style={{ transform: "translateY(" + 100 * level + "%)" }}
      />
      <div className="earnings-line">
        {flash && (
          <span className="earnings-flash">
            <i />
            <i />
            <i />
          </span>
        )}
      </div>
    </div>
  );
  if (targets)
    return (
      <SalaryTargets
        {...targets}
        salary={{ frame, schedule }}
        horizon={horizon}
        recalculated={recalculated}
        onConfigure={targets.onAttendance}
      />
    );
  if (live.missing) return <strong>核对排班</strong>;
  if (cost === null) return <strong>开机成本待补全</strong>;
  if (!cost) return <strong>今天无需回本</strong>;
  return (
    <div className="earnings-result">
      {horizon}
      <div className="earnings-pair">
        {reached ? (
          <strong className="earnings-covered">{at} 已覆盖今日成本</strong>
        ) : (
          <>
            <strong>
              还差 <Amount fen={cost - live.today} />
            </strong>
            <span>
              {at
                ? "预计 " + at + " 回本"
                : now >= live.midnight + (live.parts.at(-1)?.[1] ?? 0) * 1000
                  ? "今日未覆盖"
                  : "预计下班仍有差额"}
            </span>
          </>
        )}
      </div>
      <div className="earnings-meta">
        今日开机成本 <Amount fen={cost} />
        {" · "}
        {reached ? (
          <>
            余量 <Amount fen={result.surplus} />
          </>
        ) : (
          "本人现金负担"
        )}
        {recalculated && <div>按新成本重算</div>}
      </div>
    </div>
  );
}

function Configured({
  schedule,
  cost,
  active = true,
  targets,
  onConfigure,
  onPeriod,
  onCost,
  onWork,
}: LiveEarningsProps & { schedule: EarningsSchedule }) {
  const { ref, frame, continuous, flash } = useEarningsClock(
    schedule,
    cost,
    active,
    targets?.summary.query.asOfDate,
  );
  const { live, label, working, pay, hours, seconds } = frame;
  const quiet = useQuiet();
  const partial = flash && targets && estimateNotes(targets.summary);
  const animate = continuous && !quiet;
  const roll = animate && working && !live.paidLeave;
  const progress = (
    <BreakEvenProgress
      key={live.date}
      frame={frame}
      schedule={schedule}
      targets={targets}
      flash={flash && animate}
    />
  );
  return (
    <section
      ref={ref}
      className="earnings"
      data-live={animate}
      data-working={working && !live.paidLeave}
    >
      <div className="earnings-pair">
        <span>今日此时已赚</span>
        <span className="earnings-meta">
          <i className="earnings-dot" />
          {label}
        </span>
      </div>
      <div className="earnings-main">
        {live.missing ? "—" : <Amount fen={live.today} roll={roll} />}
      </div>
      <Row open={onPeriod}>
        <span className="earnings-meta">
          {schedule.cutoff && schedule.cutoff !== 31 ? "本周期" : "本月"}已赚 ·
          税后估算
        </span>
        {live.missing ? "—" : <Amount fen={live.period} roll={roll} />}
      </Row>
      {!live.known && <p>调休待确认 · 仅供参考</p>}
      <span
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {flash
          ? frame.breakEvenTime +
            (partial ? " 已覆盖估算部分" : " 已覆盖今日成本")
          : ""}
      </span>
      {targets ? (
        progress
      ) : (
        <Row open={live.missing ? onConfigure : onCost}>{progress}</Row>
      )}
      <div className="earnings-work">
        {hours !== null && (
          <>
            <div className="earnings-pair">
              <b>今日工时</b>
              <b>{Math.floor(hours * 100)}%</b>
            </div>
            <div className="earnings-track">
              <i style={{ transform: "scaleX(" + hours + ")" }}>
                {roll && seconds % 3600 === 0 && <span />}
              </i>
            </div>
          </>
        )}
        <Row open={pay ? onWork : onConfigure}>
          <div>
            {pay ? (
              <div className="earnings-pair">
                <b>
                  {pay.days
                    ? Number(pay.date.slice(5, 7)) +
                      " 月 " +
                      Number(pay.date.slice(8)) +
                      " 日预计发薪"
                    : "今天预计发薪"}
                </b>
                {!!pay.days && <span>还有 {pay.days} 天</span>}
              </div>
            ) : (
              "补发薪日，查看倒计时"
            )}
            <div className="earnings-meta">
              {live.parts.map(([s, e]) => clock(s) + "–" + clock(e)).join("　")}
              {pay && !!pay.days && (
                <span className="earnings-days">
                  剩 {pay.workdays} 个工作日
                </span>
              )}
              {pay && !pay.known && " · 调休待确认"}
            </div>
          </div>
        </Row>
      </div>
    </section>
  );
}
