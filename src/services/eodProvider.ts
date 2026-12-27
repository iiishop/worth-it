import { day } from "../domain/model";
import { marketRequest, positiveDecimal, unavailable } from "./marketRequest";

export interface EodRequest {
  market: "CN_A" | "HK" | "US" | "CN_FUND";
  symbol: string;
  /** Last completed trading day, from the caller's market calendar. */
  through: string;
}

function ticker({ market, symbol }: EodRequest) {
  switch (market) {
    case "CN_A":
      if (/^6\d{5}$/.test(symbol)) return "sh" + symbol;
      if (/^[03]\d{5}$/.test(symbol)) return "sz" + symbol;
      if (/^(?:92|[48]\d)\d{4}$/.test(symbol)) return "bj" + symbol;
      break;
    case "HK":
      if (/^\d{5}$/.test(symbol)) return "hk" + symbol;
      break;
    case "US":
      if (/^[A-Z]{1,6}(?:\.[A-Z])?$/.test(symbol)) return "us" + symbol;
      break;
    case "CN_FUND":
      if (/^\d{6}$/.test(symbol)) return symbol;
  }
}

type Bar = { tradeDate: string; close: string };
type DailyClose = Bar & { previousTradeDate?: string; previousClose?: string };
function closes(bars: Bar[], through: string): DailyClose | undefined {
  let latest: Bar | undefined;
  let previous: Bar | undefined;
  let lastDate = "";
  for (const bar of bars) {
    const { tradeDate, close } = bar;
    if (
      !day.safeParse(tradeDate).success ||
      tradeDate <= lastDate ||
      !positiveDecimal(close)
    )
      return;
    lastDate = tradeDate;
    if (tradeDate <= through) {
      previous = latest;
      latest = bar;
    }
  }
  if (!latest) return;
  return previous
    ? {
        ...latest,
        previousTradeDate: previous.tradeDate,
        previousClose: previous.close,
      }
    : latest;
}

const denominations = {
  人民币: "CNY",
  美元: "USD",
  港币: "HKD",
  港元: "HKD",
  欧元: "EUR",
  英镑: "GBP",
  日元: "JPY",
} as const;

function fundQuote(body: string, { symbol, through }: EodRequest) {
  const name = body.match(/var fS_name\s*=\s*"([^"]+)";/)?.[1];
  const code = body.match(/var fS_code\s*=\s*"(\d+)";/)?.[1];
  const trend = body.match(/var Data_netWorthTrend\s*=\s*(\[[^;]*\]);/)?.[1];
  if (!name || code !== symbol || !trend || !/var ishb\s*=\s*false;/.test(body))
    return;
  // Never execute the remote JS. Capture numeric y tokens before JSON.parse
  // converts them to floats. x denotes midnight in Shanghai, not UTC.
  const points = JSON.parse(trend.replace(/("y"\s*:\s*)([\d.]+)/g, '$1"$2"'));
  const bars = points.map(({ x, y }: { x: number; y: string }) => {
    if (!Number.isSafeInteger(x) || (x + 8 * 3600_000) % 86400_000 !== 0)
      throw Error();
    return {
      tradeDate: new Date(x + 8 * 3600_000).toISOString().slice(0, 10),
      close: y,
    };
  });
  const values = closes(bars, through);
  // A fund can invest in USD bonds but publish a CNY class NAV.
  const denomination = name
    .match(/人民币|美元(?!债)|港币|港元|欧元|英镑|日元/g)
    ?.at(-1) as keyof typeof denominations | undefined;
  const currency = denomination ? denominations[denomination] : "CNY";
  if (values) return { source: "Eastmoney" as const, currency, ...values };
}

function tencent(body: string, key: string) {
  const response = JSON.parse(body);
  if (response.code !== 0) return;
  const data = response.data?.[key];
  const info = data?.qt?.[key];
  if (!Array.isArray(info)) return;
  return { info, rows: data.day };
}

async function stockQuote(
  get: (url: string) => Promise<string>,
  key: string,
  { market, symbol, through }: EodRequest,
) {
  const load = async (id: string) =>
    tencent(
      await get(
        `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${id},day,,,5,`,
      ),
      id,
    );
  let quote = await load(key);
  let identity = symbol;
  if (market === "US") {
    // Unsuffixed US symbols can include a stale 2011 bar. Resolve the
    // exchange from the same instrument, then read its unadjusted series.
    identity = quote?.info[2];
    if (![symbol + ".OQ", symbol + ".N", symbol + ".A"].includes(identity))
      return;
    quote = await load("us" + identity);
  }
  if (!quote || quote.info[2] !== identity || !Array.isArray(quote.rows))
    return;
  const currency = quote.info[market === "HK" ? 75 : market === "US" ? 35 : 82];
  if (
    market === "HK"
      ? currency !== "HKD" && currency !== "CNY" && currency !== "USD"
      : currency !== (market === "US" ? "USD" : "CNY")
  )
    return;
  const values = closes(
    quote.rows.map(([tradeDate, , close]: string[]) => ({ tradeDate, close })),
    through,
  );
  if (values)
    return {
      source: "Tencent" as const,
      currency: currency as "CNY" | "HKD" | "USD",
      ...values,
    };
}

export async function fetchEodQuote(
  { market, symbol, through }: EodRequest,
  signal?: AbortSignal,
) {
  const input = { market, symbol, through };
  const key = ticker(input);
  if (!key || typeof symbol !== "string" || !day.safeParse(through).success)
    return unavailable("invalid_request");
  return marketRequest(async (get) => {
    const quote =
      market === "CN_FUND"
        ? fundQuote(
            await get(`https://fund.eastmoney.com/pingzhongdata/${key}.js`),
            input,
          )
        : await stockQuote(get, key, input);
    if (quote) return { market, symbol, ...quote };
  }, signal);
}
