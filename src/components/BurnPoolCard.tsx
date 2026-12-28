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
export function money(amount: number, currency: Currency) {
  return symbols[currency] + formatCurrency(amount, currency);
}

export type PoolEvent =
  BurnPool["topUps"][number] | BurnPool["checkpoints"][number];

function summarize(pool: BurnPool, today: string) {
  const result = analyzePool(pool, today);
  const {
    overall,
    recent,
    needsReview,
    remainingDays,
    available,
    estimatedBalance,
    mode,
  } = result;
  const last = pool.topUps.filter((row) => row.date <= today).sort(newest)[0];
  const amount = (n: number) => money(n, pool.currency);
  const daily = (period: NonNullable<typeof overall>) =>
    period.consumed && !period.daily ? "＜" + amount(1) : amount(period.daily);
  const projected =
    mode === "closed" ||
    (estimatedBalance !== null &&
      !pool.checkpoints.some((c) => c.date === today));
  function headline() {
    if (needsReview) return "余额待核对";
    if (mode === "pending")
      return last
        ? "上次充 " + amount(last.amount)
        : "期初 " + amount(available);
    return (
      (projected ? "预计剩 " : "剩余 ") + amount(estimatedBalance ?? available)
    );
  }
  function duration() {
    if (needsReview) return "待核对";
    if (!overall) return "待校准";
    if (result.lessThanDay) return "不足 1 天";
    if (remainingDays === null)
      return (recent ?? overall).consumed === 0 ? "暂无消耗" : "待估算";
    if (!remainingDays) return "已见底";
    return remainingDays > 36500 ? "超过百年" : `约 ${remainingDays} 天`;
  }
  return {
    projected,
    balance: headline(),
    days: duration(),
    rate: !needsReview && overall ? daily(overall) : null,
    recentRate: !needsReview && recent ? daily(recent) : null,
    amount,
    result,
  };
}

export function newest(a: PoolEvent, b: PoolEvent) {
  return b.date.localeCompare(a.date) || b.sequence - a.sequence;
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
  const {
    balance: line,
    days: duration,
    rate,
    result,
  } = summarize(pool, today);
  const metric = rate
    ? rate + "/天"
    : result.needsReview
      ? "核对余额"
      : "待估算";
  const label = [
    pool.name,
    pool.currency,
    line,
    duration,
    "日均 " + metric,
    "查看详情",
  ];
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

export function appendEvent(pool: BurnPool, row: PoolEvent): BurnPool {
  return "amount" in row
    ? { ...pool, topUps: [...pool.topUps, row] }
    : { ...pool, checkpoints: [...pool.checkpoints, row] };
}

export function BurnPoolPreview({
  pool,
  draft,
  today,
}: {
  pool: BurnPool;
  draft?: PoolEvent;
  today: string;
}) {
  let view;
  try {
    view = summarize(draft ? appendEvent(pool, draft) : pool, today);
  } catch (error) {
    if (error instanceof ZodError || error instanceof RangeError)
      return (
        <output className="poolPreview">
          无法预览，请核对金额、汇率和流水顺序。
        </output>
      );
    throw error;
  }
  const { balance, days, rate, recentRate, result, amount } = view;
  const { overall, recent, trend, available, estimatedBalance } = result;
  const topUp = draft && "amount" in draft;
  return (
    <output className="poolPreview" aria-atomic="true">
      {topUp && pool.currency !== pool.baseCurrency && (
        <span>
          折合 {money(draft.primaryAmountCents, pool.baseCurrency)} · 保存后锁定
        </span>
      )}
      {draft && !topUp && <span>校准余额不扣账户</span>}
      {result.needsReview ? (
        <strong>余额待核对，暂停估算。</strong>
      ) : (
        <>
          <strong>
            {topUp && result.mode === "checkpoint" && !view.projected
              ? "更新后余额 " + amount(available)
              : balance}
          </strong>
          {estimatedBalance !== null && estimatedBalance !== available && (
            <span>基准余额 {amount(available)}</span>
          )}
          {result.mode === "checkpoint" && overall && (
            <span>累计消耗 {amount(overall.consumed)} · 截至最近盘点</span>
          )}
          {rate ? (
            <>
              <span>总体日均 {rate}</span>
              {recentRate && (
                <span>
                  按近期日均 {recentRate} 估算
                  {trend && overall?.consumed && recent
                    ? " · " +
                      { faster: "↑ 较快", slower: "↓ 较慢", steady: "持平" }[
                        trend
                      ] +
                      (trend === "steady"
                        ? ""
                        : " " +
                          Math.abs(
                            Math.round(
                              100 *
                                ((recent.consumed * overall.days) /
                                  (overall.consumed * recent.days) -
                                  1),
                            ),
                          ) +
                          "%")
                    : ""}
                </span>
              )}
              <span>
                {days}
                {result.depletionDate &&
                (result.lessThanDay || result.remainingDays)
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
