import { baselines } from "./receiptLayout";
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
  // Payment information is a row, not the concatenation of the whole page.
  const positioned = lines.filter((l): l is OcrLine => "box" in l && !!l.box);
  const rows =
    positioned.length === lines.length
      ? baselines(positioned)
      : lines.map((l) => [l]);
  const fields = rows.map((row) =>
    row
      .map((l) => l.text)
      .join("")
      .normalize("NFKC")
      .replace(/\s/g, ""),
  );
  const methods = fields.filter((f) => /^(?:支付|付款)方式/.test(f));
  // Outside a dedicated method row, only a standalone tail field or a
  // payment instrument can introduce card digits.
  const instruments = (methods.length ? methods : fields)
    .map((row) => row.replace(/^(?:支付|付款)方式:?/, ""))
    .filter(
      (row) =>
        !row.includes("尾号") ||
        /^(?:[^:()]*?(?:银行|银行卡|信用卡|储蓄卡|借记卡|支付|支付宝)[:(·-]?)?尾号/.test(
          row,
        ),
    );
  const text = instruments.join("\n");
  const tails = new Set(
    Array.from(text.matchAll(/尾号[:为*]*(\d{4})(?!\d)/g), (m) => m[1]),
  );
  const credit = /信用卡/.test(text),
    debit = /储蓄卡|借记卡/.test(text);
  const balance =
    /^(?:支付方式|付款方式)?[:：]?(.+?)(?:支付)?[:(·-]?(?:零钱|余额)(?:支付)?[)]?$/;
  const sources = new Set(
    text.split("\n").flatMap((row) => row.match(balance)?.[1] ?? []),
  );
  const walletBalance = sources.size > 0;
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
      sources.size === 1 &&
      a.type === "ewallet" &&
      Array.from(sources).some(
        (provider) => provider.length >= 2 && a.name.includes(provider),
      )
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
