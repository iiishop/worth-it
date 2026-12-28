import { z } from "zod";
import type {
  AccountRecord,
  Currency,
  PotBalanceRecord,
  PotRecord,
} from "../../domain/accountModel";
import { safeText } from "./fields";

export const paymentHintSchema = z.union([
  z.strictObject({
    type: z.enum(["credit", "debit", "card"]),
    last4: z.string().regex(/^\d{4}$/),
  }),
  z.strictObject({
    type: z.literal("ewallet"),
    wallet: z
      .string()
      .max(40)
      .refine((value) => !!safeText(value)),
  }),
]);
export type PaymentHint = z.infer<typeof paymentHintSchema>;
export interface PaymentContext {
  currency: Currency;
  accounts: readonly Pick<
    AccountRecord,
    "id" | "archived" | "type" | "last4" | "name"
  >[];
  pots: readonly Pick<PotRecord, "id" | "accountId">[];
  balances: readonly Pick<PotBalanceRecord, "id" | "potId" | "currency">[];
}

// Keep account data local. The picker can preselect only a singleton.
export function matchPaymentHint(
  hint: PaymentHint | null | undefined,
  { currency, accounts, pots, balances }: PaymentContext,
): string[] {
  if (!hint) return [];
  const matches = accounts.filter((account) => {
    if (account.archived) return false;
    if (hint.type === "ewallet")
      return (
        account.type === "ewallet" && account.name.trim() === hint.wallet.trim()
      );
    return (
      account.type !== "cash" &&
      account.type !== "ewallet" &&
      account.last4 === hint.last4 &&
      (hint.type === "card" || hint.type === account.type)
    );
  });
  const ids = new Set(matches.map((a) => a.id));
  const eligible = new Set(
    pots.filter((p) => ids.has(p.accountId)).map((p) => p.id),
  );
  return balances
    .filter((b) => b.currency === currency && eligible.has(b.potId))
    .map((b) => b.id);
}
