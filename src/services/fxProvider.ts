import { day } from "../domain/model";
import { marketRequest, positiveDecimal, unavailable } from "./marketRequest";

const currencies = ["CNY", "USD", "GBP", "JPY", "EUR", "HKD"] as const;
type Currency = (typeof currencies)[number];

export interface FxRequest {
  currency: Currency;
  baseCurrency: Currency;
  date?: string;
}

// Frankfurter calls the original currency "base". Request that direction
// directly. CSV preserves the published precision even on the native bridge.
export async function fetchFxRate({ currency, baseCurrency, date }: FxRequest) {
  if (
    !currencies.includes(currency) ||
    !currencies.includes(baseCurrency) ||
    currency === baseCurrency ||
    (date !== undefined && !day.safeParse(date).success)
  )
    return unavailable("invalid_request");
  const url = `https://api.frankfurter.dev/v2/rates.csv?base=${currency}&quotes=${baseCurrency}&providers=ECB`;
  return marketRequest(async (get) => {
    const text = await get(date ? url + "&date=" + date : url);
    const lines = text.trim().split(/\r?\n/);
    if (lines.length !== 2 || lines[0] !== "date,base,quote,rate") return;
    const fields = lines[1].split(",");
    const [asOf, from, to, rateToBase] = fields;
    if (
      fields.length !== 4 ||
      from !== currency ||
      to !== baseCurrency ||
      !positiveDecimal(rateToBase) ||
      !day.safeParse(asOf).success ||
      (date && asOf > date)
    )
      return;
    return {
      currency,
      baseCurrency,
      date: asOf,
      rateToBase,
      source: "Frankfurter/ECB" as const,
    };
  });
}
