import { Capacitor, CapacitorHttp } from "@capacitor/core";
import { afterEach, expect, it, vi } from "vitest";
import { fetchEodQuote } from "../../src/services/eodProvider";
import { fetchFxRate } from "../../src/services/fxProvider";

vi.mock(import("@capacitor/core"), async (load) => {
  const core = await load();
  return {
    ...core,
    CapacitorHttp: { ...core.CapacitorHttp, get: vi.fn() },
  };
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function web(...bodies: (string | number)[]) {
  const fetch = vi.fn(async () => {
    const body = bodies.shift();
    if (body === undefined) throw Error("private network details");
    return typeof body === "number"
      ? new Response(null, { status: body })
      : new Response(body);
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const through = "2026-12-25";
const stock = { market: "CN_A", symbol: "600519", through } as const;
const fund = { market: "CN_FUND", symbol: "110011", through } as const;
const usd = { currency: "USD", baseCurrency: "CNY" } as const;
const header = "date,base,quote,rate";
const fx = header + "\r\n2026-12-24,USD,CNY,6.679100\r\n";

it("asks for one original unit in book currency, keeping the actual ECB date and decimal", async () => {
  const fetch = web(fx);
  expect(await fetchFxRate({ ...usd, date: through })).toEqual({
    status: "ok",
    ...usd,
    date: "2026-12-24",
    rateToBase: "6.679100",
    source: "Frankfurter/ECB",
  });
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    "https://api.frankfurter.dev/v2/rates.csv?base=USD&quotes=CNY&providers=ECB&date=2026-12-25",
    expect.objectContaining({
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "manual",
    }),
  );
});

it("uses native text GET, keeping fractional JPY rates", async () => {
  vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
  const url =
    "https://api.frankfurter.dev/v2/rates.csv?base=JPY&quotes=HKD&providers=ECB";
  vi.mocked(CapacitorHttp.get).mockResolvedValue({
    status: 200,
    headers: {},
    url,
    data: header + "\n2026-12-24,JPY,HKD,0.048390",
  });
  expect(
    await fetchFxRate({ currency: "JPY", baseCurrency: "HKD" }),
  ).toMatchObject({ status: "ok", rateToBase: "0.048390" });
  expect(CapacitorHttp.get).toHaveBeenCalledWith(
    expect.objectContaining({
      url,
      disableRedirects: true,
      responseType: "text",
      connectTimeout: 8000,
      readTimeout: 8000,
    }),
  );
});

it.each([
  fx.replace("USD,CNY", "CNY,USD"),
  fx.replace("6.679100", "0"),
  fx.replace("6.679100", "1e4"),
  fx.replace("12-24", "02-30"),
  fx.replace("12-24", "12-26"),
  fx.replace("rate", "amount"),
  fx + fx,
])("rejects mismatched or malformed FX %#", async (body) => {
  web(body);
  expect(await fetchFxRate({ ...usd, date: through })).toEqual({
    status: "partial",
    reason: "invalid_response",
  });
});

it("never sends arbitrary inputs or same-currency pairs to a public service", async () => {
  const fetch = web();
  for (const input of [
    { ...usd, date: "2026-02-29" },
    { ...usd, currency: "USD&name=X" as "USD" },
    { ...usd, baseCurrency: "USD" as const },
    { ...usd, baseCurrency: "XYZ" as "USD" },
  ])
    expect(await fetchFxRate(input)).toEqual({
      status: "partial",
      reason: "invalid_request",
    });
  for (const input of [
    { ...stock, symbol: "600519&x=1" },
    { ...stock, through: "2026-02-30" },
    { ...stock, market: "HK" as const },
    { ...fund, symbol: "123" },
    { ...stock, market: "US" as const, symbol: "AAPL,foo" },
    { ...stock, market: "other" as "US" },
  ])
    expect(await fetchEodQuote(input)).toEqual({
      status: "partial",
      reason: "invalid_request",
    });
  expect(fetch).not.toHaveBeenCalled();
});

const rows = [
  ["2026-12-24", "1529.570", "1526.750"],
  ["2026-12-25", "1518.750", "1531.490"],
  ["2026-12-28", "1555.000", "1600.000"],
];
function bars(key: string, id: string, currency: string, day = rows) {
  const fields: string[] = [];
  fields[2] = id;
  fields[key.startsWith("us") ? 35 : key.startsWith("hk") ? 75 : 82] = currency;
  return JSON.stringify({
    code: 0,
    data: { [key]: { day, qt: { [key]: fields } } },
  });
}

it.each([
  ["CN_A", "600519", "sh600519", "CNY"],
  ["CN_A", "000001", "sz000001", "CNY"],
  ["CN_A", "920001", "bj920001", "CNY"],
  ["HK", "00700", "hk00700", "HKD"],
  ["HK", "80700", "hk80700", "CNY"],
] as const)(
  "reads unadjusted %s %s day closes only through the last completed session",
  async (market, symbol, key, currency) => {
    const fetch = web(bars(key, symbol, currency));
    expect(await fetchEodQuote({ market, symbol, through })).toEqual({
      status: "ok",
      source: "Tencent",
      market,
      symbol,
      currency,
      close: "1531.490",
      tradeDate: through,
      previousClose: "1526.750",
      previousTradeDate: "2026-12-24",
    });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=" +
        key +
        ",day,,,5,",
      expect.anything(),
    );
  },
);

it("resolves the returned US exchange before using history, never the spurious 2011 bar", async () => {
  const fetch = web(
    bars("usAAPL", "AAPL.OQ", "USD", [
      ["2011-06-02", "0", "346.220"],
      ["2026-12-24", "0", "345.67"],
    ]),
    bars("usAAPL.OQ", "AAPL.OQ", "USD", [
      ["2026-12-23", "0", "342.430"],
      ["2026-12-24", "0", "345.670"],
    ]),
  );
  expect(
    await fetchEodQuote({ market: "US", symbol: "AAPL", through }),
  ).toEqual({
    status: "ok",
    market: "US",
    symbol: "AAPL",
    source: "Tencent",
    currency: "USD",
    tradeDate: "2026-12-24",
    close: "345.670",
    previousTradeDate: "2026-12-23",
    previousClose: "342.430",
  });
  expect(fetch).toHaveBeenLastCalledWith(
    expect.stringContaining("usAAPL.OQ,day"),
    expect.anything(),
  );
});

it.each([
  "<html>login",
  '{"code":1}',
  "{}",
  bars("sh600519", "000001", "CNY"),
  bars("sh600519", "600519", "USD"),
  ...[
    [],
    [rows[2]],
    [rows[1], rows[0]],
    [rows[0], rows[0]],
    [["2026-02-29", "1", "2"]],
    [["2026-12-25", "0", "-1"]],
    [["2026-12-25", "1", "0.000"]],
  ].map((r) => bars("sh600519", "600519", "CNY", r)),
])("fails closed on invalid bars %#", async (body) => {
  web(body);
  expect(await fetchEodQuote(stock)).toEqual({
    status: "partial",
    reason: "invalid_response",
  });
});
it("does not follow an unrelated US identity", async () => {
  const fetch = web(bars("usKO", "KO.N,extra", "USD"));
  expect(await fetchEodQuote({ market: "US", symbol: "KO", through })).toEqual({
    status: "partial",
    reason: "invalid_response",
  });
  expect(fetch).toHaveBeenCalledTimes(1);
});

const nav =
  'var ishb=false;var fS_name = "合成混合A";var fS_code = "110011";var Data_netWorthTrend = [{"x":1798041600000,"y":4.1562},{"x":1798128000000,"y":4.173600}];var Data_ACWorthTrend = [[1798128000000,5.9636]];';
it("reads only Shanghai unit NAV, without executing script or rounding to cents", async () => {
  const fetch = web(nav + "throw new Error()", nav.replace("合成", "合成美元"));
  expect(await fetchEodQuote(fund)).toEqual({
    status: "ok",
    market: "CN_FUND",
    symbol: "110011",
    source: "Eastmoney",
    currency: "CNY",
    tradeDate: through,
    close: "4.173600",
    previousTradeDate: "2026-12-24",
    previousClose: "4.1562",
  });
  expect(fetch).toHaveBeenCalledWith(
    "https://fund.eastmoney.com/pingzhongdata/110011.js",
    expect.anything(),
  );
  expect(await fetchEodQuote({ ...fund, through: "2026-12-24" })).toEqual({
    status: "ok",
    market: "CN_FUND",
    symbol: "110011",
    source: "Eastmoney",
    currency: "USD",
    tradeDate: "2026-12-24",
    close: "4.1562",
  });
});
it.each([
  "",
  nav.replace("110011", "110012"),
  nav.replace("false", "true"),
  nav.replace("4.173600", "null"),
  nav.replace("1798128000000", "invalid"),
  nav.replace("netWorth", "other"),
])("rejects unsupported NAV %#", async (body) => {
  web(body);
  expect(await fetchEodQuote(fund)).toEqual({
    status: "partial",
    reason: "invalid_response",
  });
});

it("returns fixed failure reasons, never an error or a fake zero quote", async () => {
  web(429, 503);
  expect(await fetchFxRate(usd)).toEqual({
    status: "partial",
    reason: "blocked",
  });
  expect(await fetchEodQuote(stock)).toEqual({
    status: "partial",
    reason: "network",
  });
  expect(await fetchEodQuote(stock)).toEqual({
    status: "partial",
    reason: "network",
  });
});

it("expires a slow request even when the transport ignores cancellation", async () => {
  vi.useFakeTimers();
  let finish!: (value: Response) => void;
  const fetch = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  vi.stubGlobal("fetch", fetch);
  const result = fetchEodQuote({ market: "US", symbol: "KO", through });
  await vi.advanceTimersByTimeAsync(8000);
  expect(await result).toEqual({ status: "partial", reason: "timeout" });
  finish(new Response(bars("usKO", "KO.N", "USD")));
  await vi.runAllTimersAsync();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each([
  nav.replace("1798128000000", "null"),
  nav.replace("1798128000000", "1798128000"),
  nav.replace("1798128000000", "1798128000001"),
])("rejects non-midnight and invalid NAV timestamps %#", async (body) => {
  web(body);
  expect(await fetchEodQuote(fund)).toEqual({
    status: "partial",
    reason: "invalid_response",
  });
});

it.each([
  ["美元债人民币", "CNY"],
  ["国际港币", "HKD"],
  ["海外欧元", "EUR"],
  ["债券美元现汇", "USD"],
])("uses the class denomination for %s", async (name, currency) => {
  web(nav.replace("合成混合", name));
  expect(await fetchEodQuote(fund)).toMatchObject({ status: "ok", currency });
});

it("rejects incomplete instrument metadata, wrong currencies and missing bodies", async () => {
  web(
    '{"code":0}',
    bars("hk00700", "00700", "XYZ"),
    bars("usKO", "KO.N", "USD"),
    bars("usKO.N", "KO.N", "CNY"),
    "x".repeat(2 * 1024 * 1024 + 1),
  );
  for (const [market, symbol] of [
    ["CN_A", "600519"],
    ["HK", "00700"],
    ["US", "KO"],
    ["HK", "00700"],
  ] as const)
    expect(await fetchEodQuote({ market, symbol, through })).toEqual({
      status: "partial",
      reason: "invalid_response",
    });
});
it("rejects a quote in the wrong book currency or with extra columns", async () => {
  web(fx.replace("CNY", "JPY"), fx.replace("6.679100", "6.679100,other"));
  for (let n = 0; n < 2; n++)
    expect(await fetchFxRate(usd)).toEqual({
      status: "partial",
      reason: "invalid_response",
    });
});

it("pins the original fund and closed session across asynchronous UI edits", async () => {
  web(nav);
  const request = { ...fund, through: String(through) };
  const lookup = fetchEodQuote(request);
  request.through = "2026-12-24";
  const result = await lookup;
  expect(result.status).toBe("ok");
  if (result.status === "ok") {
    expect(result.tradeDate).toBe(through);
    expect(result.previousTradeDate).toBe("2026-12-24");
    expect(result.previousClose).toBe("4.1562");
  }
});
