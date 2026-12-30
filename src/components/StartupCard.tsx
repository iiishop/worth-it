import { useContext, useState, type ReactNode } from "react";

import { ChevronRight, ArrowLeft } from "lucide-react";
import type { startupSummary } from "../domain/startupSummary";
import type { StartupKind, CostGap } from "../domain/startupCost";
import { currencyPrefix, type Currency } from "../domain/currency";
import { daysBetween, plusDays } from "../domain/civil";
import { pulse } from "../services/haptics";
import { Display, groupedAmount, Money } from "./Parts";
import { Layer } from "./Layer";
import { startupState } from "../pages/startup";
import "./startupCard.css";

type Summary = ReturnType<typeof startupSummary>;
type Bucket = Summary["buckets"][StartupKind];
type Source = Bucket["sources"][number];
// Keep the domain identity (including period, pool and sale references).
// The host resolves names and opens records against the same snapshot.
export type StartupReference = { kind: StartupKind } & (
  | { source: Source }
  | { gap: CostGap }
  | { sampleId: string }
  | { refundId: string }
);
type Navigation = {
  describe: (ref: StartupReference) => string;
  onOpen: (ref: StartupReference) => void;
  onPlan?: (periodKey: string) => void;
};
type Props = Navigation & {
  summary: Summary;
  returnLabel?: string;
  ownerName: string;
  comparison?: ReactNode;
  paymentLinks?: ReactNode;
  onSalary?: () => void;
};

const sections = [
  [
    "durable",
    "耐用品",
    1,
    "购入和回血从各自发生日逐日递减，每 365 天减半。退款冲减购入基数。",
  ],
  [
    "consumable",
    "消耗品及储值",
    4,
    "在用时按可比的已完成周期估算。储值按实际消耗分摊。",
  ],
  [
    "fixed",
    "固定开支",
    6,
    "扣费中个人负担的部分，扣除适用退款后按服务天数分摊。",
  ],
  [
    "instant",
    "日常消费",
    3,
    "含今天，近 30 天日均占 70%，近 90 天日均占 30%。初记按实际跨度计算。",
  ],
] as const;
export const reasons: Record<string, string> = {
  pending_charge: "当期扣费待入账，暂未计入",
  unknown_sale: "缺回血价，回血尚未抵减",
  invalid_lock: "缺有效成交汇率，暂未计入",
  base_mismatch: "主币不一致，暂未计入",
  unlinked_refund: "退款未关联原单",
  unlinked_resale: "回血未关联原单",
  before_purchase: "退款早于购买日",
  over_refund: "退款超过实付",
  owner_mismatch: "交易归属不一致",
  invalid_amount: "金额待核实",
  invalid_date: "日期待核实",
  ledger_conflict: "扣费与计划不一致",
  invalid_credit: "退款抵扣待核实",
  undated_refund: "缺退款日期",
  unpaired: "扣费未匹配服务期",
  invalid_refund: "退款待核实",
  invalid_opening: "启用日期待核实",
  pending_pool: "待估 · 盘点后再算",
  review_pool: "储值余额待核实",
  no_records: "当天没有记录",
  coverage_changed:"缺少同归属的可比记录",
  missing_pool_observation:"缺少当日储值记录",
  no_cycle:"还没有完整周期，按 30 天估算",
  stale: "近期缺少日常记录",
};

export function useMoney(currency: Currency) {
  const { currencySymbol } = useContext(Display);
  const prefix = currencyPrefix(currency, currencySymbol);
  return (minor: number) =>
    (minor < 0 ? "−" : "") + prefix + groupedAmount(Math.abs(minor), currency);
}

export function StartupAmount({
  value,
  currency,
  signed = false,
}: {
  value: Pick<Summary, "displayMinor" | "rawMinor">;
  currency: Currency;
  signed?: boolean;
}) {
  const money = useMoney(currency);
  const { displayMinor, rawMinor } = value;
  const tiny = !displayMinor && rawMinor !== 0;
  const sign = rawMinor < 0 ? "−" : signed && rawMinor > 0 ? "+" : "";
  const text =
    sign + (tiny ? "不足 " + money(1) : money(Math.abs(displayMinor)));
  const parts = text.split(",");
  return (
    <strong
      className="startup-value"
      data-credit={rawMinor < 0}
      role="img"
      aria-label={text}
    >
      {parts.map((part, index) => (
        <span key={index}>
          {index > 0 && <wbr />}
          {part}
          {index < parts.length - 1 ? "," : ""}
        </span>
      ))}
    </strong>
  );
}

export function Evidence({
  row,
  currency,
}: {
  row: Source;
  currency: Currency;
}) {
  const money = useMoney(currency);
  const { from, to } = row.interval;
  if ("itemId" in row)
    return (
      <>
        {row.reason === "sale"
          ? "回血抵减"
          : row.reason === "gift"
            ? "收到礼物 · 自付"
            : "购入基数"}{" "}
        {money(row.principalMinor)} · {from} 至 {to}
      </>
    );
  if ("days30" in row)
    return (
      <>
        {row.purchaseDate} · 净支出 {money(row.amountMinor)}
        <br />
        短窗 {plusDays(to, 1 - row.days30)} 至 {to}（{row.days30} 天）
        <br />
        长窗 {from} 至 {to}（{row.days90} 天）
      </>
    );
  if ("periodKey" in row)
    return (
      <>
        原扣费个人负担 {money(row.paidMinor)}
        {row.serviceCreditMinor > 0 &&
          " · 服务抵扣 " + money(row.serviceCreditMinor)}{" "}
        · 服务 {from} 至 {to}（{daysBetween(from, to) + 1} 天）
      </>
    );
  return (
    <>
      {row.openingBasis === "pool"
        ? "储值消耗"
        : row.sampleIds.length
          ? "已完成周期"
          : "暂无完整周期 · 首次估算"}{" "}
      · {money(row.basisMinor)} ÷ {row.days} 天<br />
      {row.openingBasis === "purchase"
        ? "按购入日启用"
        : row.openingBasis === "explicit"
          ? "启用"
          : "盘点区间"}{" "}
      {from} 至 {to}
    </>
  );
}

function Sources({
  bucket,
  describe,
  onOpen,
  onPlan,
}: Navigation & { bucket: Bucket }) {
  const {
    kind,
    state,
    sources,
    gaps,
    query: { baseCurrency: currency },
  } = bucket;
  const money = useMoney(currency);
  function link(ref: StartupReference, body?: ReactNode) {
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
        <ChevronRight aria-hidden size={18} />
      </button>
    );
  }
  return (
    <>
      {state === "no_records" && <p>暂无记录</p>}
      {state === "known_zero" && !sources.length && (
        <p>
          {kind === "fixed"
            ? "今天没有有效服务期内的扣费"
            : "今天没有在用的消耗记录"}
        </p>
      )}
      {gaps
        .filter((gap) => gap.reason !== "no_cycle")
        .map((gap) => (
          <div key={JSON.stringify([gap.id, gap.reason])}>
            {link(
              { kind, gap },
              <small>
                {gap.reason === "invalid_date" && gap.id.startsWith("resale:")
                  ? "出售日缺失或无效，回血尚未抵减"
                  : (reasons[gap.reason] ?? "资料待核实")}
                {"lastRecorded" in gap &&
                  typeof gap.lastRecorded === "string" &&
                  " · 上次记录 " + gap.lastRecorded}
              </small>,
            )}
          </div>
        ))}
      {sources.map((source) => {
        const refunds =
          "refundIds" in source
            ? source.refundIds.map((id) => ({ id, label: "关联退款" }))
            : source.refunds.map((r) => ({
                id: r.id,
                label:
                  "cashMinor" in r
                    ? "关联退款 · 到账 " +
                      money(r.cashMinor) +
                      " · 抵扣 " +
                      money(r.creditMinor)
                    : "关联退款 · " + r.date + " · " + money(r.amountMinor),
              }));
        return (
          <article key={source.id}>
            {link(
              { kind, source },
              <>
                <StartupAmount value={source} currency={currency} signed />
                <small>
                  <Evidence row={source} currency={currency} />
                </small>
                {!source.displayMinor && source.rawMinor !== 0 && (
                  <small>
                    舍入前 {source.rawMinor.toPrecision(5)}{" "}
                    {currency === "JPY" ? "日元" : "分"}/天
                  </small>
                )}
              </>,
            )}
            {"periodKey" in source && onPlan && (
              <button
                type="button"
                className="startup-action"
                onClick={() => {
                  pulse();
                  onPlan(source.periodKey);
                }}
              >
                核对扣费计划
              </button>
            )}
            {"sampleIds" in source &&
              source.sampleIds.map((sampleId) => (
                <div key={sampleId}>
                  {link({ kind, sampleId }, <small>已完成样本</small>)}
                </div>
              ))}
            {refunds.map((refund) => (
              <div key={refund.id}>
                {link(
                  { kind, refundId: refund.id },
                  <small>{refund.label}</small>,
                )}
              </div>
            ))}
          </article>
        );
      })}
    </>
  );
}

export function StartupCard(props: Props) {
  const { ownerScope, baseCurrency } = props.summary.query;
  const owner = ownerScope === "all" ? null : ownerScope.ownerId;
  return <VisibleCard key={JSON.stringify([owner, baseCurrency])} {...props} />;
}

function VisibleCard({
  summary,
  ownerName,
  comparison,
  paymentLinks,
  onSalary,
  returnLabel = "返回总账",
  ...navigation
}: Props) {
  const [selected, select] = useState<StartupKind>();

  const {
    buckets,
    query: { baseCurrency: currency, ownerScope, asOfDate },
  } = summary;
  const rows = Object.values(buckets);
  const { known, gaps } = startupState(summary);
  const partial = gaps.length > 0;
  const chart =
    summary.rawMinor > 0 &&
    rows.every(
      (b) =>
        b.rawMinor >= 0 && (b.state === "ready" || b.state === "known_zero"),
    );
  const current = sections.find(([kind]) => kind === selected);
  const scope = (
    <small>
      {asOfDate} · {ownerScope === "all" ? "全部归属" : ownerName} · {currency}
    </small>
  );
  return (
    <section className="startup-card sunrise">
      <div className="startup-title">
        <h2>每日开机成本 · 估算</h2>
        {scope}
      </div>
      {known ? (
        <div className="startup-total display">
          {!summary.displayMinor && summary.rawMinor !== 0 ? (
            <StartupAmount value={summary} currency={currency} />
          ) : (
            <Money value={summary.displayMinor} currency={currency} />
          )}
        </div>
      ) : partial ? (
        <div className="display">待核</div>
      ) : (
        <p>还没有记录，记下第一笔后再估算</p>
      )}
      {partial && (
        <p>
          {known ? "含可估部分" : "资料不足，暂无法估算"} ·{" "}
          {gaps
            .map((g) => sections.find(([k]) => k === g.kind)?.[1])
            .join("、")}
          待核，点开查看原因
        </p>
      )}
      {known && summary.rawMinor < 0 && (
        <p>净抵减 · 回血抵减超过成本，不计作今日收入</p>
      )}
      {comparison}
      {paymentLinks}
      {paymentLinks && <h2 className="startup-breakdown">估算构成</h2>}
      {chart && (
        <div className="startup-chart" aria-hidden>
          {sections.map(([kind, , color]) => (
            <i
              key={kind}
              style={{
                flex: (100 * buckets[kind].rawMinor) / summary.rawMinor,
                background: "var(--plot-" + color + ")",
              }}
            />
          ))}
        </div>
      )}
      {sections.map(([kind, title, color]) => {
        const bucket = buckets[kind];
        return (
          <button
            type="button"
            key={kind}
            className="startup-row"
            aria-haspopup="dialog"
            onClick={() => {
              pulse();
              select(kind);
            }}
          >
            <span>
              <i style={{ background: "var(--plot-" + color + ")" }} />
              {title}
              {kind === "consumable" &&
                buckets.consumable.sources.some(
                  (r) => r.openingBasis === "pool",
                ) && <small>储值额度池</small>}
              {bucket.gaps.length > 0 && <small>待核</small>}
            </span>
            <span>
              {bucket.state === "no_records" ? (
                "暂无记录"
              ) : bucket.state === "insufficient_history" &&
                !bucket.sources.length ? (
                "待估"
              ) : (
                <StartupAmount value={bucket} currency={currency} signed />
              )}
              <ChevronRight aria-hidden size={16} />
            </span>
          </button>
        );
      })}
      <details>
        <summary>为什么和旧版不同？</summary>
        <p>
          以前合计好物日均，现在按使用周期、服务期和近期消费估算。旧记录无需补填，实际支出不变。
        </p>
      </details>
      {onSalary && (
        <button
          type="button"
          className="startup-action"
          onClick={() => {
            pulse();
            onSalary();
          }}
        >
          用本人估算看今日回本
        </button>
      )}
      {current && (
        <Layer label={current[1] + "来源"} close={() => select(undefined)}>
          <div className="handle" />
          <div className="startup-sources">
            <button
              type="button"
              className="startup-action"
              onClick={() => {
                pulse();
                select(undefined);
              }}
            >
              <ArrowLeft aria-hidden size={18} />
              {returnLabel}
            </button>
            <h2>{current[1]}来源</h2>
            {scope}
            <p>{current[3]}</p>
            <Sources bucket={buckets[current[0]]} {...navigation} />
          </div>
        </Layer>
      )}
    </section>
  );
}
