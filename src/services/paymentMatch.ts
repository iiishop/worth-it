import type {
  AccountRecord,
  Currency,
  PotBalanceRecord,
  PotRecord,
} from "../domain/accountModel";
import type { OcrLine } from "./orderScreenshotTypes";

export interface PaymentContext {
  currency: Currency;
  accounts: AccountRecord[];
  pots: PotRecord[];
  balances: PotBalanceRecord[];
}

// Only IDs leave this step. The picker may preselect a singleton, never the first of several.
export function matchPayment(
  lines: readonly Pick<OcrLine, "text">[],
  { currency, accounts, pots, balances }: PaymentContext,
) {
  const text = lines
    .map((l) => l.text)
    .join(" ")
    .normalize("NFKC")
    .replace(/\s/g, "");
  const tails = new Set(
    Array.from(text.matchAll(/尾号[:为*]*(\d{4})(?!\d)/g), (m) => m[1]),
  );
  const channels = ["微信", "支付宝", "多多"].filter((n) => text.includes(n));
  const credit = /信用卡/.test(text),
    debit = /储蓄卡|借记卡/.test(text);
  const walletBalance =
    /(?:微信|支付宝|多多)(?:支付)?[:(·-]?(?:零钱|余额)(?!不足|宝)/.test(text);
  if (tails.size && walletBalance) return [];
  if (tails.size > 1 || (credit && debit)) return [];
  const cards = accounts.filter((a) => {
    if (a.archived) return false;
    if (tails.size)
      return (
        a.type !== "ewallet" &&
        a.type !== "cash" &&
        !!a.last4 &&
        tails.has(a.last4) &&
        (!credit || a.type === "credit") &&
        (!debit || a.type === "debit")
      );
    return (
      !/尾号|银行卡|信用卡|储蓄卡|借记卡/.test(text) &&
      channels.length === 1 &&
      a.type === "ewallet" &&
      a.name.includes(channels[0]) &&
      walletBalance
    );
  });
  const ids = new Set(cards.map((c) => c.id));
  const groups = new Set(
    pots.filter((p) => ids.has(p.accountId)).map((p) => p.id),
  );
  return balances
    .filter((b) => b.currency === currency && groups.has(b.potId))
    .map((b) => b.id);
}
