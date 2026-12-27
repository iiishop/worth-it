import { z } from "zod";
const integer = z.int();
export const currencies = ["CNY", "USD", "GBP", "JPY", "EUR", "HKD"] as const;
export const currency = z.enum(currencies);
export type CurrencyCode = z.infer<typeof currency>;
export type Currency = CurrencyCode;
export const decimal = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,15})(?:\.\d{1,18})?$/)
  .regex(/[1-9]/);
export const lockedFields = {
  priorRates: z.partialRecord(currency, decimal).optional(),
  currency,
  fxRateToBase: decimal,
  baseCurrency: currency.default("CNY"),
};
export type Locked = {
  currency: Currency;
  fxRateToBase: string;
  baseCurrency?: Currency;
};
export function validLock(row: Required<Locked>) {
  return (
    row.currency !== row.baseCurrency || /^1(?:\.0+)?$/.test(row.fxRateToBase)
  );
}
// Only same-currency sales may inherit the purchase lock. A third
// currency needs its own rate, even when the original purchase was local.
export function resaleLock(
  item: Required<Locked> & {
    resaleCurrency?: CurrencyCode;
    resaleFxRateToBase?: number;
  },
) {
  const currency = item.resaleCurrency ?? item.currency;
  const { baseCurrency } = item;
  const fxRateToBase =
    item.resaleFxRateToBase !== undefined
      ? String(item.resaleFxRateToBase)
      : currency === baseCurrency
        ? "1"
        : currency === item.currency
          ? item.fxRateToBase
          : undefined;
  if (!fxRateToBase) return undefined;
  return { currency, baseCurrency, fxRateToBase };
}
// Cents fields hold integer minor units (whole yen for JPY).
function scale(c: Currency) {
  return c === "JPY" ? 1n : 100n;
}
// Input expressions and OCR amounts use hundredths. A whole-yen
// posting must be exactly representable, never rounded from a fraction.
export function fromHundredths(amount: number | undefined, c: Currency) {
  if (c !== "JPY" || amount === undefined) return amount;
  return amount % 100 === 0 ? amount / 100 : undefined;
}
export function currencyPrefix(c: Currency, symbol: string) {
  return c === "CNY" ? symbol : c + " ";
}
export function formatCurrency(amount: number, c: Currency) {
  const n = BigInt(integer.parse(amount));
  const digits = (n < 0n ? -n : n).toString().padStart(3, "0");
  return c === "JPY"
    ? String(n)
    : (n < 0n ? "-" : "") + digits.slice(0, -2) + "." + digits.slice(-2);
}
// Multiply all decimal factors first, then round once, half away from zero.
export function product(factors: string[], numerator = 1n, denominator = 1n) {
  for (const value of factors) {
    const [whole, frac = ""] = decimal.parse(value).split(".");
    numerator *= BigInt(whole + frac);
    denominator *= 10n ** BigInt(frac.length);
  }
  const abs = numerator < 0n ? -numerator : numerator;
  const rounded = (2n * abs + denominator) / (2n * denominator);
  return integer.parse(Number(numerator < 0n ? -rounded : rounded));
}
export function convert(
  amount: number,
  { currency, fxRateToBase, baseCurrency = "CNY" }: Locked,
) {
  return product(
    [fxRateToBase],
    BigInt(integer.parse(amount)) * scale(baseCurrency),
    scale(currency),
  );
}
// Scope recovery to numeric validation. Never catch lookup or storage errors.
export function tryConvert(amount: number, lock: Locked) {
  try {
    return convert(amount, lock);
  } catch (error) {
    if (error instanceof z.ZodError) return undefined;
    throw error;
  }
}
export function purchase(row: Locked & { purchasePrice: number }) {
  return convert(row.purchasePrice, row);
}
export function marketAmount(
  price: string,
  shares: string,
  rate: string,
  base: Currency,
) {
  return product([price, shares, rate], scale(base));
}
export const fxSchema = z
  .strictObject({
    currency,
    baseCurrency: currency,
    date: z.iso.date(),
    rateToBase: decimal,
    checkedOn: z.iso.date(),
  })
  .refine((r) => r.currency !== r.baseCurrency && r.date <= r.checkedOn);
export type FxRecord = z.infer<typeof fxSchema>;
export type Rates = Partial<Record<Currency, string>>;
