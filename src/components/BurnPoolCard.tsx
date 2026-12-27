import { WalletCards, type LucideIcon } from "lucide-react";
import { ZodError } from "zod";
import { analyzePool, type BurnPool } from "../domain/burnPool";
import { formatCurrency, type Currency } from "../domain/currency";
import "./burnPoolCard.css";

const symbols: Record<Currency, string> = {
  CNY: "¥",
  JPY: "JP¥",
  USD: "$",
  HKD: "HK$",
  EUR: "€",
  GBP: "£",
};
function money(amount: number, currency: Currency) {
  return symbols[currency] + formatCurrency(amount, currency);
}

type Draft = BurnPool["topUps"][number] | BurnPool["checkpoints"][number];

function summarize(pool: BurnPool) {
  const result = analyzePool(pool);
  const { overall, recent, needsReview, remainingDays, available, mode } =
    result;
  const events: Draft[] = [...pool.topUps, ...pool.checkpoints];
  const last = events.reduce<Draft | undefined>(
    (latest, row) =>
      !latest ||
      row.date > latest.date ||
      (row.date === latest.date && row.sequence > latest.sequence)
        ? row
        : latest,
    undefined,
  );
  const date = last?.date ?? pool.startDate;
  // R1 requires a real interval before displaying a rate, even when the
  // engine uses a one-day denominator for same-day postings.
  const pending =
    mode === "pending" ||
    (mode === "closed"
      ? !pool.topUps.some((row) => row.date < date)
      : !pool.checkpoints.some((row) => row.date > pool.startDate));
  const amount = (n: number) => money(n, pool.currency);
  const daily = (period: NonNullable<typeof overall>) =>
    period.consumed && !period.daily ? "＜" + amount(1) : amount(period.daily);
  const balance =
    !pool.checkpoints.length && pending
      ? last && "amount" in last
        ? "上次充 " + amount(last.amount)
        : "期初 " + amount(available)
      : (mode === "closed" ? "预计剩 " : "剩余 ") + amount(available);
  const days = needsReview
    ? "待核对"
    : pending
      ? "待校准"
      : remainingDays === null
        ? (recent ?? overall)?.consumed === 0
          ? "暂无消耗"
          : "待估算"
        : remainingDays === 0
          ? "已见底"
          : remainingDays > 36500
            ? "超过百年"
            : `约 ${remainingDays} 天`;
  return {
    date,
    balance,
    days,
    rate: !needsReview && !pending && overall ? daily(overall) : null,
    recentRate: !needsReview && !pending && recent ? daily(recent) : null,
    amount,
    result,
  };
}

type CardProps = {
  pool: BurnPool;
  today: string;
  onOpen: () => void;
  icon?: LucideIcon;
};
export function BurnPoolCard({
  pool,
  today,
  onOpen,
  icon: Icon = WalletCards,
}: CardProps) {
  const { date, balance, days, rate, result } = summarize(pool);
  const dated = date !== today && !!rate;
  const duration = dated ? "当时" + days : days;
  const metric = rate
    ? rate + "/天"
    : result.needsReview
      ? "核对余额"
      : "待估算";
  const label = [
    pool.name,
    pool.currency,
    dated ? date + " " + balance : balance,
    duration,
    "日均 " + metric,
    "查看详情",
  ];
  const line = dated
    ? date.slice(5).replace("-", "/") + " " + balance
    : balance;
  return (
    <button
      type="button"
      className="poolCard"
      onClick={onOpen}
      aria-label={label.join("，")}
    >
      <span className="poolArt" aria-hidden="true">
        <Icon size={42} strokeWidth={1.6} />
      </span>
      <span className="poolName">{pool.name}</span>
      <span
        className="poolBalance"
        style={{
          fontSize: `min(.8125rem, (100cqi - 88px) / ${line.length * 0.68 + 2})`,
        }}
      >
        {line}
      </span>
      <span
        className="poolFoot"
        data-long={metric.length + duration.length > 17}
        style={
          {
            "--digits": rate ? metric.length * 0.64 + 0.6 : metric.length,
          } as React.CSSProperties
        }
      >
        <span className="poolDays">{duration}</span>
        <strong>
          <span>
            {rate ? (
              <>
                {rate}
                <small>/天</small>
              </>
            ) : (
              metric
            )}
          </span>
        </strong>
      </span>
    </button>
  );
}

function preview(pool: BurnPool, draft: Draft) {
  try {
    return summarize(
      "amount" in draft
        ? { ...pool, topUps: [...pool.topUps, draft] }
        : { ...pool, checkpoints: [...pool.checkpoints, draft] },
    );
  } catch (error) {
    if (error instanceof ZodError || error instanceof RangeError) return null;
    throw error;
  }
}

// The caller supplies a complete proposed event, including its locked amounts.
// Re-rendering always starts from the persisted pool, never the previous draft.
export function BurnPoolPreview({
  pool,
  draft,
}: {
  pool: BurnPool;
  draft: Draft;
}) {
  const view = preview(pool, draft);
  if (!view)
    return (
      <output className="poolPreview">
        无法预览，请核对金额、汇率和流水顺序。
      </output>
    );
  const { balance, date, days, rate, recentRate, result, amount } = view;
  const topUp = "amount" in draft;
  return (
    <output className="poolPreview" aria-atomic="true">
      {topUp && pool.currency !== pool.baseCurrency && (
        <span>
          折合 {money(draft.primaryAmountCents, pool.baseCurrency)} · 保存后锁定
        </span>
      )}
      {!topUp && <span>校准余额不扣账户</span>}
      {result.needsReview ? (
        <strong>余额待核对，暂停估算。</strong>
      ) : (
        <>
          <strong>
            截至 {date} ·{" "}
            {topUp && result.mode === "checkpoint"
              ? "更新后余额 " + amount(result.available)
              : balance}
          </strong>
          {!topUp && result.overall && (
            <span>累计消耗 {amount(result.overall.consumed)}</span>
          )}
          {rate ? (
            <>
              <span>总体日均 {rate}</span>
              {recentRate && <span>按近期日均 {recentRate} 估算</span>}
              <span>
                {days}
                {result.remainingDays && result.depletionDate
                  ? " · 预计 " + result.depletionDate + " 见底"
                  : null}
              </span>
            </>
          ) : (
            <span>待估算，另一天再充值或校准余额。</span>
          )}
        </>
      )}
    </output>
  );
}
