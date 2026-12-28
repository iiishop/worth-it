import {
  convert,
  currencyPrefix,
  formatCurrency,
  type Currency,
} from "../domain/currency";
import { chineseDate } from "./Parts";
import { formatMoney } from "../domain/cost";
import { milestone } from "../domain/milestone";
import type { ItemRecord } from "../domain/model";
import "./milestone.css";

export function MilestoneProgress({
  item,
  today,
  currencySymbol,
  marketRate = item.fxRateToBase,
  baseCurrency = item.baseCurrency,
  fractionDigits = baseCurrency === "JPY" ? 0 : 2,
}: {
  item: ItemRecord;
  today: string;
  currencySymbol: string;
  marketRate?: string;
  baseCurrency?: Currency;
  fractionDigits?: 0 | 2;
}) {
  // The milestone compares a base-currency net with the quote directly.
  const priced =
    item.status === "active" && item.currentPrice !== undefined
      ? {
          ...item,
          currentPrice: convert(item.currentPrice, {
            ...item,
            fxRateToBase: marketRate,
          }),
        }
      : item;
  const result = milestone(priced, today, fractionDigits);
  if (!result) return null;
  const money = (n: number) =>
    (n < 0 ? "−" : "") +
    currencyPrefix(baseCurrency, currencySymbol) +
    (fractionDigits ? formatMoney(Math.abs(n)) : String(Math.abs(n)));
  const perDay = (n: number) => money(n) + "/天";
  const days = result.days;
  function daily(net: number) {
    if (!days) return "待计算";
    if (net !== 0 && Math.abs(net) < days)
      return (net < 0 ? "日赚 " : "") + "< " + perDay(1);
    const rounded = Math.round(Math.abs(net) / days);
    return (net < 0 ? "−" : "") + perDay(rounded);
  }
  function badge(value: number | null, status: string) {
    if (status === "below_minimum") return "极致性价比 < " + perDay(1);
    return value === null ? "" : "已达成 " + perDay(value);
  }
  if (result.kind === "sold") {
    const currency =
      "resaleCurrency" in item
        ? (item.resaleCurrency ?? item.currency)
        : item.currency;
    const resale = result.resalePrice;
    return (
      <div className="milestone">
        {resale === undefined ? (
          "回血金额未记录"
        ) : (
          <>
            <strong>
              回血{" "}
              {currencyPrefix(currency, currencySymbol) +
                formatCurrency(resale, currency)}{" "}
              · 定格 {daily(result.net)}
            </strong>
            <span>
              {result.net < 0
                ? "回血反超买入价 · 净赚 " + money(-result.net)
                : result.net === 0
                  ? "回血与买入价持平"
                  : badge(result.badgeCents, result.status)}
            </span>
          </>
        )}
      </div>
    );
  }
  const price = result.depreciation;
  return (
    <div className="milestone">
      {result.status === "resume_required" ||
      result.status === "beyond_range" ? (
        <strong>
          恢复常用后还需 {result.daysAfterResume} 天 ·{" "}
          {perDay(result.nextTargetCents)}
        </strong>
      ) : result.status === "tracking" ? (
        <>
          <div className="milestone-heading">
            <strong>
              再过 {result.daysRemaining} 天 · {perDay(result.nextTargetCents)}
            </strong>
            <span>
              {result.estimatedDate && chineseDate(result.estimatedDate)}
            </span>
          </div>
          <div
            role="progressbar"
            aria-label="日均里程碑"
            aria-valuenow={Math.floor(result.progress * 100)}
          >
            <i style={{ width: result.progress * 100 + "%" }} />
          </div>
          <span>
            {result.badgeCents !== null &&
              badge(result.badgeCents, result.status) + " · "}
            今日卖出 ≥ {money(result.targetResaleCents)} 即可达标
            {result.resaleGapCents !== null &&
              "，现价" +
                (result.resaleGapCents === 0
                  ? "正好达标"
                  : result.resaleGapCents > 0
                    ? "还差 " + money(result.resaleGapCents)
                    : "高出 " + money(-result.resaleGapCents))}
          </span>
        </>
      ) : (
        <strong>{badge(result.badgeCents, result.status)}</strong>
      )}
      {price && (
        <span>
          按现价卖出，净成本 {money(price.net)} · {daily(price.net)}
          <br />
          {price.status === "already_profitable"
            ? "现价已覆盖买入价 · 提前回本"
            : price.status === "resume_required" ||
                price.status === "beyond_range"
              ? "恢复常用后还需 " + price.daysAfterResume + " 天"
              : price.status === "tracking"
                ? "折旧日均到 " +
                  perDay(price.nextTargetCents) +
                  " 还差 " +
                  price.daysRemaining +
                  " 天"
                : badge(price.badgeCents, price.status)}
        </span>
      )}
    </div>
  );
}
