import { useId, useMemo } from "react";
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
  privateMode: boolean;
  formatAmount: (minorUnits: number) => string;
  busy?: boolean;
};

const modes = { log: "双曲对数", decay: "快速指数", pause: "完全暂停" };

function describe(p: Period) {
  return (
    p.startDate +
    (p.endDate ? " 至 " + p.endDate : " 至今") +
    " · " +
    modes[p.mode]
  );
}

function contribution(input: Observation, p: Period) {
  const part = weightedUsage(
    { ...input, purchaseDate: p.startDate, endedOn: p.endDate ?? undefined },
    [p],
  );
  return (
    part.naturalDays + " 天 · 计入 " + part.effectiveDays.toFixed(1) + " 天"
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
          {milestone && (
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
    const last = usage.naturalDays - 1;
    const offsets = new Set<number>();
    const samples = Math.min(120, last);
    for (let i = 0; i < samples; i++)
      offsets.add(Math.round((i * last) / samples));
    offsets.add(last);
    for (const p of usage.periods) {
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
    onAdd: () => void;
    onResume: (periods: Period[]) => void;
  },
) {
  const { history, observation, busy, onResume, onEdit, onAdd } = props;
  const usage = useMemo(
    () => weightedUsage(observation, history),
    [observation, history],
  );
  const active = usage.periods.at(-1)?.endDate === null;
  const canAdd =
    !!observation.endedOn || observation.purchaseDate < observation.today;
  return (
    <section className="usage-time" aria-label="不常用时段">
      <Summary usage={usage} context={props} />
      {active && (
        <button
          type="button"
          className="usage-primary"
          disabled={busy}
          onClick={() => onResume(resumeUsage(history, observation.today))}
        >
          恢复常用
        </button>
      )}
      <header>
        <h3>不常用时段</h3>
        {canAdd && (
          <button type="button" disabled={busy} onClick={onAdd}>
            ＋ 补录时段
          </button>
        )}
      </header>
      {usage.periods.length ? (
        <>
          <WeightCurve input={observation} usage={usage} />
          <ol>
            {[...usage.periods].reverse().map((p) => (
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
        <p>
          {canAdd
            ? "还没有记录，可补录过去不常用的时段。"
            : "还没有可补录的历史日期。"}
        </p>
      )}
    </section>
  );
}

// The host owns the draft and supplies a fresh id for additions, the original id for edits.
export function InfrequentPreview(
  props: Context & {
    draft: Period;
    onChange: (draft: Period) => void;
    onCancel: () => void;
    onConfirm: (periods: Period[]) => void;
  },
) {
  const { history, observation, draft, onChange, onConfirm, onCancel, busy } =
    props;
  const id = useId();
  const { startDate, endDate } = draft;
  const latest =
    observation.endedOn ??
    (endDate === null ? observation.today : plusDays(observation.today, -1));
  function error(value: string) {
    if (!day.safeParse(value).success) return "请选择完整日期";
    if (value < observation.purchaseDate)
      return "不能早于购入日 " + observation.purchaseDate;
    if (value > latest) return "不能晚于 " + latest;
  }
  const startError = error(startDate);
  const endError =
    endDate === null
      ? observation.endedOn
        ? "已结束持有，请填写结束日期"
        : undefined
      : (error(endDate) ??
        (!startError && endDate < startDate
          ? "结束日期不能早于开始日期"
          : undefined));
  const result =
    !startError && !endError ? previewPeriod(history, draft) : null;
  const merged = result?.periods.find((p) => p.id === draft.id);
  const merging = !!result?.affected.length;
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
            aria-pressed={draft.mode === mode}
            onClick={() => onChange({ ...draft, mode })}
          >
            {draft.mode === mode && "✓ "}
            {modes[mode]}
          </button>
        ))}
      </div>
      <div aria-live="polite">
        {result && merged && (
          <>
            {merging && (
              <>
                <strong>将合并以下时段，按本次档位重新计算</strong>
                <ul>
                  {result.affected.map((p) => (
                    <li key={p.id}>{describe(p)}</li>
                  ))}
                </ul>
              </>
            )}
            <strong>
              {merging ? "合并后" : "本段"} · {describe(merged)}
            </strong>
            <p>{contribution(observation, merged)}</p>
            <strong>修改前</strong>
            <Summary
              usage={weightedUsage(observation, history)}
              context={props}
            />
            <strong>修改后</strong>
            <Summary
              usage={weightedUsage(observation, result.periods)}
              context={props}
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
          onClick={() => result && onConfirm(result.periods)}
        >
          {merging ? "合并并保存" : "保存"}
        </button>
      </div>
    </fieldset>
  );
}
