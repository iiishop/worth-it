import { useId, useMemo, useState } from "react";
import { daysBetween, plusDays } from "../domain/civil";
import { day } from "../domain/model";
import {
  previewPeriod,
  resumeUsage,
  weightedUsage,
  type InfrequentPeriod as Period,
} from "../domain/infrequentWeight";
import "./infrequentTimeline.css";

type Observation = Parameters<typeof weightedUsage>[0];
type Usage = ReturnType<typeof weightedUsage>;
type Context = {
  observation: Observation;
  history: readonly Period[];
  privateMode?: boolean;
  hideGoal?: boolean;
  formatAmount: (minorUnits: number) => string;
  busy?: boolean;
};

const modes = { log: "双曲对数", decay: "快速指数", pause: "完全暂停" };

function describe(
  p: Pick<Period, "startDate" | "endDate" | "mode">,
  label = modes[p.mode],
) {
  const end =
    p.endDate === p.startDate ? "" : p.endDate ? " 至 " + p.endDate : " 至今";
  return p.startDate + end + " · " + label;
}

function contribution(input: Observation, p: Period) {
  // Preserve the purchase date and curve origin. Remove only ordinary days.
  const part = weightedUsage(input, [p]);
  return (
    part.naturalDays -
    part.normalDays +
    " 天 · 计入 " +
    (part.effectiveDays - part.normalDays).toFixed(1) +
    " 天"
  );
}

function forecast(m: NonNullable<Usage["milestone"]>) {
  switch (m.status) {
    case "reached":
      return "已达成";
    case "tracking":
      return "维持现状约 " + m.daysRemaining + " 天可达";
    case "resume_required":
      return "维持现状无法达到，恢复常用后约 " + m.daysAfterResume + " 天可达";
    case "beyond_range":
      return (
        "预计时间超出计算范围，恢复常用后约 " + m.daysAfterResume + " 天可达"
      );
  }
}

function Summary({ usage, context }: { usage: Usage; context: Context }) {
  const { currentWeight, dailyCents, milestone } = usage;
  const { observation, formatAmount, privateMode } = context;
  const weight =
    currentWeight > 0 && currentWeight < 0.01
      ? "<0.01"
      : currentWeight.toFixed(2);
  return (
    <>
      <p>
        有效 {usage.effectiveDays.toFixed(1)} 天 · 自然 {usage.naturalDays} 天 ·{" "}
        {observation.endedOn ? "末日" : "今日"}权重 {weight}
      </p>
      {!privateMode && (
        <>
          <p>
            日均{" "}
            {dailyCents === null ? "待计算" : formatAmount(dailyCents) + "/天"}
          </p>
          {milestone && !context.hideGoal && (
            <p>
              目标 {formatAmount(observation.targetCents)}/天 ·{" "}
              {forecast(milestone)}
            </p>
          )}
        </>
      )}
      {!observation.endedOn &&
        usage.periods.at(-1)?.mode === "pause" &&
        usage.periods.at(-1)?.endDate === null && (
          <p>暂停期间不累积有效天数，恢复常用后从当天起计入。</p>
        )}
    </>
  );
}

// Include both sides of each boundary so even a single paused day stays visible.
function WeightCurve({ input, usage }: { input: Observation; usage: Usage }) {
  const points = useMemo(() => {
    const last = daysBetween(input.purchaseDate, input.endedOn ?? input.today);
    const offsets = new Set<number>();
    const samples = Math.min(120, last);
    for (let i = 0; i < samples; i++)
      offsets.add(Math.round((i * last) / samples));
    offsets.add(last);
    for (const p of usage.periods) {
      if (p.startDate > input.today) continue;
      const start = daysBetween(input.purchaseDate, p.startDate);
      const end = p.endDate ? daysBetween(input.purchaseDate, p.endDate) : last;
      if (start > 0) offsets.add(start - 1);
      offsets.add(start);
      offsets.add(end);
      if (end < last) offsets.add(end + 1);
    }
    let index = 0;
    return [...offsets]
      .sort((a, b) => a - b)
      .map((offset) => {
        const today = plusDays(input.purchaseDate, offset);
        let p = usage.periods[index];
        while (p?.endDate && p.endDate < today) p = usage.periods[++index];
        const { currentWeight } = weightedUsage(
          { ...input, today, endedOn: undefined },
          p ? [p] : [],
        );
        const y = 46 - 44 * currentWeight;
        return last ? (offset / last) * 300 + "," + y : "0," + y + " 300," + y;
      })
      .join(" ");
  }, [input, usage]);
  return (
    <svg aria-hidden="true" viewBox="0 0 300 48" preserveAspectRatio="none">
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

export function InfrequentTimeline(
  props: Context & {
    onEdit: (p: Period) => void;
    onAdd: (id: string) => void;
    onApply: (periods: Period[]) => void;
  },
) {
  const { history, observation, busy, onApply, onEdit, onAdd } = props;
  const usage = useMemo(
    () => weightedUsage(observation, history),
    [observation, history],
  );
  const lastPeriod = usage.periods.at(-1);
  const active =
    !observation.endedOn &&
    lastPeriod &&
    (lastPeriod.endDate === null || lastPeriod.endDate === observation.today);
  function resume() {
    // A closed backfill can also include today. Let the engine end it yesterday.
    const rows =
      lastPeriod?.endDate === observation.today
        ? history.map((p) =>
            p.id === lastPeriod.id ? { ...p, endDate: null } : p,
          )
        : history;
    onApply(resumeUsage(rows, observation.today));
  }
  const visible = usage.periods.filter((p) => p.startDate <= observation.today);
  function start() {
    return {
      id: crypto.randomUUID(),
      startDate: observation.today,
      endDate: null,
      mode: "log" as const,
    };
  }

  return (
    <section className="usage-time" aria-label="不常用时段">
      <Summary usage={usage} context={props} />
      {!observation.endedOn && !active && (
        <div className="usage-controls">
          <button
            type="button"
            className="usage-primary"
            disabled={busy}
            onClick={() => {
              const draft = start();
              const result = previewPeriod(history, draft);
              if (result.intersections.length) onEdit(draft);
              else onApply(result.periods);
            }}
          >
            转不常用
          </button>
          <button type="button" disabled={busy} onClick={() => onEdit(start())}>
            选起始日
          </button>
        </div>
      )}
      {active && (
        <button
          type="button"
          className="usage-primary"
          disabled={busy}
          onClick={resume}
        >
          恢复常用
        </button>
      )}
      <div className="usage-heading">
        <h3>不常用时段</h3>
        <button
          type="button"
          disabled={busy}
          onClick={() => onAdd(crypto.randomUUID())}
        >
          ＋ 补录时段
        </button>
      </div>
      {usage.periods.length ? (
        <>
          <WeightCurve input={observation} usage={usage} />
          <ol>
            {visible.reverse().map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  disabled={busy}
                  className="usage-row"
                  onClick={() => onEdit(p)}
                >
                  {describe(p)}
                  <small>{contribution(observation, p)}</small>
                </button>
              </li>
            ))}
          </ol>
        </>
      ) : (
        <p>还没有记录，可补录过去不常用的时段。</p>
      )}
    </section>
  );
}

// Use the ID from onAdd for backfills. Keep the exact prior history for undo.
export function InfrequentPreview(
  props: Context & {
    draft: Period;
    onChange: (draft: Period) => void;
    onCancel: () => void;
    targetFor?: (periods: Period[]) => number | undefined;
    onConfirm: (periods: Period[], previous: readonly Period[]) => void;
  },
) {
  const { history, observation, draft, onChange, onConfirm, onCancel, busy } =
    props;
  const id = useId();
  const { startDate, endDate } = draft;
  const latest = observation.endedOn ?? observation.today;
  const [regular, setRegular] = useState(false);
  const original = history.find((p) => p.id === draft.id);
  // A continuation beginning tomorrow still depends on today's closed override.
  const canRestore = original && !history.some((p) => p.startDate > latest);
  const outsideOriginal =
    regular &&
    (!canRestore ||
      startDate < original.startDate ||
      (original.endDate !== null &&
        (endDate === null || endDate > original.endDate)));
  function error(value: string) {
    if (!day.safeParse(value).success) return "请选择完整日期";
    if (value < observation.purchaseDate)
      return "不能早于购入日 " + observation.purchaseDate;
    if (value > latest) return "不能晚于 " + latest;
  }
  const startError =
    error(startDate) ??
    (draft.curveStartDate && startDate < draft.curveStartDate
      ? "开始日期早于原衰减起点，请另行补录"
      : undefined);
  const endError =
    endDate === null
      ? observation.endedOn
        ? "已结束持有，请填写结束日期"
        : undefined
      : (error(endDate) ??
        (!startError && endDate < startDate
          ? "结束日期不能早于开始日期"
          : undefined));
  function preview() {
    if (startError || endError || outsideOriginal) return null;
    try {
      const change = previewPeriod(history, draft);
      // The engine assigns fresh IDs to both preserved fragments. Only the
      // selected interval has the draft ID, and regular days need no row.
      return regular
        ? {
            ...change,
            periods: change.periods.filter((p) => p.id !== draft.id),
          }
        : change;
    } catch (error) {
      // A moved edit may no longer intersect the row whose ID it carries.
      if (error instanceof RangeError) return null;
      throw error;
    }
  }
  const result = preview();
  // Compare both projections against the target that will appear after saving.
  const target =
    result && props.targetFor
      ? props.targetFor(result.periods)
      : observation.targetCents;
  const comparison = {
    ...observation,
    targetCents: target ?? observation.targetCents,
  };
  const summaryContext = {
    ...props,
    observation: comparison,
    hideGoal: props.targetFor ? target === undefined : props.hideGoal,
  };
  const originals = new Map(result?.affected.map((p) => [p.id, p.mode]));
  function field(
    key: "startDate" | "endDate",
    title: string,
    message?: string,
  ) {
    return (
      <label>
        {title}
        <input
          type="date"
          min={observation.purchaseDate}
          max={latest}
          value={draft[key] ?? ""}
          aria-invalid={!!message}
          aria-describedby={message ? id + key : undefined}
          onChange={(event) =>
            onChange({ ...draft, [key]: event.currentTarget.value })
          }
        />
        {message && (
          <small role="alert" id={id + key}>
            {message}
          </small>
        )}
      </label>
    );
  }
  return (
    <fieldset className="usage-time" disabled={busy}>
      <legend>不常用时段预览</legend>
      <div className="usage-controls">
        {field("startDate", "开始日期", startError)}
        {endDate !== null || observation.endedOn ? (
          field("endDate", "结束日期", endError)
        ) : (
          <span>持续至今</span>
        )}
      </div>
      <div className="usage-controls">
        {(Object.keys(modes) as Period["mode"][]).map((mode) => (
          <button
            key={mode}
            type="button"
            aria-pressed={!regular && draft.mode === mode}
            onClick={() => {
              setRegular(false);
              onChange({ ...draft, mode });
            }}
          >
            {!regular && draft.mode === mode && "✓ "}
            {modes[mode]}
          </button>
        ))}
        {canRestore && (
          <button
            type="button"
            aria-pressed={regular}
            onClick={() => setRegular(true)}
          >
            {regular && "✓ "}按常用计
          </button>
        )}
      </div>
      <div aria-live="polite">
        {!result && !startError && !endError && (
          <small role="alert">
            {outsideOriginal
              ? "请在原时段内选择要恢复常用的日期。"
              : "选区已离开原时段，请用补录时段新增记录。"}
          </small>
        )}
        {result && (
          <>
            <strong>
              本次选区 ·{" "}
              {describe(draft, regular ? "按常用计" : modes[draft.mode])}
            </strong>
            {!regular && <p>{contribution(observation, draft)}</p>}
            {result.intersections.length > 0 && (
              <>
                <strong>
                  {regular
                    ? "以下日期将恢复常用，其他日期保留原进度"
                    : "以下日期将改用所选档位，其他日期保留原进度"}
                </strong>
                <ul>
                  {result.intersections.map((range) => (
                    <li key={range.id}>
                      {describe({ ...range, mode: originals.get(range.id)! })}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <strong>修改前</strong>
            <Summary
              usage={weightedUsage(comparison, history)}
              context={summaryContext}
            />
            <strong>修改后</strong>
            <Summary
              usage={weightedUsage(comparison, result.periods)}
              context={summaryContext}
            />
          </>
        )}
      </div>
      <div className="usage-controls">
        <button type="button" onClick={onCancel}>
          取消
        </button>
        <button
          type="button"
          className="usage-primary"
          disabled={!result}
          onClick={() => result && onConfirm(result.periods, history)}
        >
          保存
        </button>
      </div>
    </fieldset>
  );
}
