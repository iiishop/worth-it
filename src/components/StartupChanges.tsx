import { useMemo, useState, type ReactNode } from "react";
import { ArrowLeft, ChevronRight } from "lucide-react";
import type {
  ChangeReason,
  startupComparison,
} from "../domain/startupComparison";
import { pulse } from "../services/haptics";
import { Layer } from "./Layer";
import {
  Evidence,
  StartupAmount,
  reasons,
  useMoney,
  type StartupReference,
} from "./StartupCard";

type Result = ReturnType<typeof startupComparison>;
type Props = {
  result: Result;
  ownerName: string;
  describe: (ref: StartupReference) => string;
  onOpen: (ref: StartupReference) => void;
};
const labels: Record<ChangeReason, string> = {
  purchase: "新购入",
  sale: "出售回血",
  decay: "自然衰减",
  refund: "退款冲减",
  service_start: "服务开始",
  service_end: "服务结束",
  exit_30: "滑出 30 天窗口",
  exit_90: "滑出 90 天窗口",
  window_span: "统计天数变化",
  usage_start: "开始使用",
  usage_end: "使用结束",
  cycle_change: "消耗周期更新",
  pool_update: "储值消耗更新",
};
function Batch<T>({
  list,
  render,
}: {
  list: readonly T[];
  render: (row: T, index: number) => ReactNode;
}) {
  const [limit, setLimit] = useState(12);
  return (
    <>
      {list.slice(0, limit).map(render)}
      {limit < list.length && (
        <button
          type="button"
          className="startup-action"
          onClick={() => {
            pulse();
            setLimit((n) => n + 30);
          }}
        >
          展开其余 {list.length - limit} 笔
          {list.length - limit > 30 ? "（每次 30 笔）" : ""}
        </button>
      )}
    </>
  );
}

export function StartupChanges(props: Props) {
  const [open, setOpen] = useState(false);
  const { result } = props;
  const money = useMoney(result.after.query.baseCurrency);
  const close = () => setOpen(false);
  return (
    <>
      <button
        type="button"
        className="startup-action startup-change"
        aria-haspopup="dialog"
        onClick={() => {
          pulse();
          setOpen(true);
        }}
      >
        {result.state === "ready" ? (
          <>
            {result.scope === "partial" ? "可比部分 · " : ""}比 30 天前
            <strong>
              {result.displayMinor > 0 ? "+" : ""}
              {money(result.displayMinor)}
            </strong>
          </>
        ) : (
          "暂无可比数据"
        )}
        <ChevronRight size={16} aria-hidden />
      </button>
      {open && (
        <Layer label="近 30 天成本变化" close={close}>
          <div className="handle" />
          <div className="startup-sources">
            <button
              type="button"
              className="startup-action"
              onClick={() => {
                pulse();
                close();
              }}
            >
              <ArrowLeft size={18} aria-hidden />
              返回总账
            </button>
            <h2>近 30 天成本变化</h2>
            <ChangeDetails {...props} />
          </div>
        </Layer>
      )}
    </>
  );
}

function ChangeDetails({ result, ownerName, onOpen, describe }: Props) {
  const { before, after, gaps, estimates } = result;
  const ordered = useMemo(
    () =>
      result.state === "ready"
        ? [...result.rows].sort(
            (a, b) => Math.abs(b.rawMinor) - Math.abs(a.rawMinor),
          )
        : [],
    [result],
  );
  const currency = after.query.baseCurrency;
  const money = useMoney(currency);
  function link(ref: StartupReference, body: ReactNode) {
    return (
      <button
        type="button"
        className="startup-link"
        onClick={() => {
          pulse();
          onOpen(ref);
        }}
      >
        <span>
          {describe(ref)}
          {body}
        </span>
        <ChevronRight size={16} aria-hidden />
      </button>
    );
  }
  function note(gap: Result["gaps"][number], index: number) {
    const { kind, id, source, reason, date } = gap;
    const text = (
      <small>
        {date} · {reasons[reason] ?? "资料待核实"}
      </small>
    );
    return (
      <div key={index}>
        {kind && id
          ? link(
              source ? { kind, source } : { kind, gap: { id, reason } },
              text,
            )
          : text}
      </div>
    );
  }
  return (
    <>
      <small>
        {ownerName} · {currency} · {before.query.asOfDate} →{" "}
        {after.query.asOfDate}
      </small>
      {result.state === "ready" ? (
        <>
          <h3>
            {result.scope === "partial" ? "可比部分" : "每日估算"} ·{" "}
            {money(result.comparable.beforeMinor)} →{" "}
            {money(result.comparable.afterMinor)}
          </h3>
          <p>
            增加 {money(result.increaseMinor)}　减少{" "}
            {money(Math.abs(result.decreaseMinor))}　合计{" "}
            {result.displayMinor > 0 ? "+" : ""}
            {money(result.displayMinor)}/天
          </p>
          {result.scope === "partial" && (
            <small>只比较有依据的部分，缺少资料的记录列在下方。</small>
          )}
          {!result.rows.length && <p>可比记录没有变化</p>}
          <Batch
            list={ordered}
            render={(row) => {
              const { kind } = row;
              const source = row.after ?? row.before!;
              const refunds =
                "refundIds" in source
                  ? source.refundIds
                  : source.refunds.map((r) => r.id);
              return (
                <article
                  key={JSON.stringify([
                    kind,
                    source.ownerId,
                    source.id,
                    "openingBasis" in source ? source.openingBasis : null,
                  ])}
                >
                  {link(
                    { kind, source },
                    <>
                      <StartupAmount value={row} signed currency={currency} />
                      {row.reasons.map((r) => labels[r]).join(" · ")}
                      <small>
                        {row.before
                          ? money(row.before.displayMinor)
                          : "尚未开始"}{" "}
                        → {row.after ? money(row.after.displayMinor) : "已退出"}
                      </small>
                    </>,
                  )}
                  <details>
                    <summary>计算依据</summary>
                    {(row.after?.displayMinor ?? 0) -
                      (row.before?.displayMinor ?? 0) !==
                      row.displayMinor && (
                      <small>差额按未舍入金额计算，尾差已分配到明细。</small>
                    )}
                    {row.before && (
                      <small>
                        30 天前 ·{" "}
                        <Evidence row={row.before} currency={currency} />
                      </small>
                    )}
                    {row.after && (
                      <small>
                        今天 · <Evidence row={row.after} currency={currency} />
                      </small>
                    )}
                    {"sampleIds" in source &&
                      source.sampleIds.map((sampleId) => (
                        <div key={sampleId}>
                          {link({ kind, sampleId }, <small>已完成样本</small>)}
                        </div>
                      ))}
                  </details>
                  {refunds.map((refundId) => (
                    <div key={refundId}>
                      {link({ kind, refundId }, <small>关联退款</small>)}
                    </div>
                  ))}
                </article>
              );
            }}
          />
        </>
      ) : (
        <p>暂无可比数据，缺少可核对的记录。</p>
      )}
      {!!gaps.length && (
        <section>
          <h3>未纳入对比</h3>
          <Batch list={gaps} render={note} />
        </section>
      )}
      {!!estimates.length && (
        <section>
          <h3>估算说明</h3>
          <Batch list={estimates} render={note} />
        </section>
      )}
    </>
  );
}
