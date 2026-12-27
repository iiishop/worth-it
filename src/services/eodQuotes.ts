import type { Library } from "../data/library";
import {
  quoteKey,
  sameInstrument,
  holdingSchema,
  type HoldingRecord,
} from "../domain/holdings";
import { marketAmount } from "../domain/currency";
import { fetchEodQuote, type EodRequest } from "./eodProvider";
type Market = EodRequest["market"];
// Exchange notices: SSE 2025/45, HKEX CT/075/25 and NYSE hours-calendars.
// Outside the bundled years, use weekdays and the provider's actual bar date.
const closures: Record<string, string> = {
  "2027-CN_A":
    "0101 0205 0208 0209 0210 0211 0212 0405 0503 0504 0505 0609 0915 1001 1004 1005 1006 1007",
  "2027-HK": "0101 0208 0209 0326 0329 0405 0513 0609 0701 0916 1001 1008 1227",
  "2027-US": "0101 0118 0215 0326 0531 0618 0705 0906 1125 1224",
  "2026-CN_A":
    "0101 0102 0216 0217 0218 0219 0220 0223 0406 0501 0504 0505 0619 0925 1001 1002 1005 1006 1007",
  "2026-HK":
    "0101 0217 0218 0219 0403 0406 0407 0501 0525 0619 0701 1001 1019 1225",
  "2026-US": "0101 0119 0216 0403 0525 0619 0703 0907 1126 1225",
};
export function lastClose(market: Market, now: Date) {
  const venue = market === "CN_FUND" ? "CN_A" : market;
  const timeZone =
    venue === "US"
      ? "America/New_York"
      : venue === "HK"
        ? "Asia/Hong_Kong"
        : "Asia/Shanghai";
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const { year, month, day, hour, minute } = Object.fromEntries(
    parts.map((p) => [p.type, p.value]),
  );
  const today = year + "-" + month + "-" + day;
  const early =
    venue === "US"
      ? ["2027-11-26", "2026-11-27", "2026-12-24"]
      : [
          "2027-02-05",
          "2027-12-24",
          "2027-12-31",
          "2026-02-16",
          "2026-12-24",
          "2026-12-31",
        ];
  const close =
    venue === "CN_A"
      ? 1500
      : venue === "HK"
        ? early.includes(today)
          ? 1210
          : 1610
        : early.includes(today)
          ? 1300
          : 1600;
  return sessionOnOrBefore(
    venue,
    Date.parse(today) - (Number(hour + minute) < close ? 86400000 : 0),
  );
}
function sessionOnOrBefore(venue: Market, t: number) {
  for (; ; t -= 86400000) {
    const d = new Date(t),
      date = d.toISOString().slice(0, 10);
    const holidays = closures[date.slice(0, 4) + "-" + venue];
    if (
      d.getUTCDay() % 6 !== 0 &&
      !holidays?.split(" ").includes(date.slice(5).replace("-", ""))
    )
      return date;
  }
}
function adjacentClose(
  market: Market,
  date: string,
  previousDate?: string,
  price?: string,
) {
  if (!previousDate) return;
  const venue = market === "CN_FUND" ? "CN_A" : market;
  const t = Date.parse(date);
  if (
    sessionOnOrBefore(venue, t) === date &&
    sessionOnOrBefore(venue, t - 86400000) === previousDate
  )
    return price;
}
function priced(
  h: HoldingRecord,
  date: string,
  close: string,
  closeSource: NonNullable<HoldingRecord["closeSource"]>,
  previous?: string,
) {
  const cents = (price: string) => marketAmount(price, "1", "1", h.currency);
  return holdingSchema.parse({
    ...h,
    closeSource,
    latestCloseDate: date,
    latestClose: close,
    latestCloseCents: cents(close),
    previousClose: previous,
    previousCloseCents: previous ? cents(previous) : undefined,
    checkedThrough: date,
    updatedAt: Math.max(Date.now(), h.updatedAt + 1),
  });
}
export function manualClose(
  db: Library,
  id: string,
  date: string,
  close: string,
  previous?: string,
) {
  return db.transaction("rw", db.holdings, async () => {
    const h = await db.holdings.get(id);
    if (!h || date < (h.latestCloseDate ?? ""))
      throw Error("持仓不存在或日期过早");
    const row = priced(
      h,
      date,
      close,
      "manual",
      previous ??
        (date === h.latestCloseDate
          ? h.previousClose
          : adjacentClose(h.market, date, h.latestCloseDate, h.latestClose)),
    );
    await db.holdings.put(row);
    return row;
  });
}
type Candidate = {
  id: string;
  updatedAt: number;
  latestCloseDate: string;
  latestClose: string;
  closeSource: NonNullable<HoldingRecord["closeSource"]>;
};
type Options = {
  signal?: AbortSignal;
  confirmManual?: Candidate;
  now?: Date;
  force?: boolean;
  fetch?: typeof fetchEodQuote;
};
type RefreshResult =
  | { status: "ok"; holding: HoldingRecord }
  | {
      status: "partial";
      reason: string;
      holding?: HoldingRecord;
      candidate?: Candidate;
    };
export async function refreshClose(
  db: Library,
  id: string,
  {
    now = new Date(),
    force,
    signal,
    confirmManual,
    fetch = fetchEodQuote,
  }: Options = {},
): Promise<RefreshResult> {
  const key = quoteKey(id),
    token = crypto.randomUUID();
  const request = await db.transaction(
    "rw",
    db.holdings,
    db.settings,
    db.marketChecks,
    async () => {
      const h = await db.holdings.get(id);
      if (!h) return { status: "partial", reason: "missing" } as const;
      if (signal?.aborted || !(await db.preferences()).investmentsEnabled)
        return { status: "partial", reason: "disabled", holding: h } as const;
      const through = lastClose(h.market, now);
      if (!force && (h.latestCloseDate ?? "") >= through)
        return { status: "ok", holding: h } as const;
      if (!force && h.checkedThrough === through)
        return { status: "partial", reason: "pending", holding: h } as const;
      const check = await db.marketChecks.get(key);
      if (
        !force &&
        check?.day === through &&
        Date.now() - check.startedAt < 10000
      )
        return { status: "partial", reason: "pending", holding: h } as const;
      await db.marketChecks.put({
        key,
        token,
        day: through,
        startedAt: Date.now(),
      });
      return { status: "fetch", h, through } as const;
    },
  );
  if (request.status !== "fetch") return request;
  const { h, through } = request;
  const { market, symbol } = h;
  const result = await fetch({ market, symbol, through }, signal);
  return db.transaction(
    "rw",
    db.holdings,
    db.settings,
    db.marketChecks,
    async () => {
      const current = await db.holdings.get(id);
      const partial = (reason: string) =>
        ({ status: "partial", reason, holding: current }) as const;
      if ((await db.marketChecks.get(key))?.token !== token)
        return partial("superseded");
      await db.marketChecks.delete(key);
      if (!(await db.preferences()).investmentsEnabled || signal?.aborted)
        return partial("disabled");
      if (
        !current ||
        current.updatedAt !== h.updatedAt ||
        !sameInstrument(current, h) ||
        current.latestCloseDate !== h.latestCloseDate ||
        current.latestClose !== h.latestClose
      )
        return partial("changed");
      if (result.status === "partial") return partial(result.reason);
      if (
        result.market !== market ||
        result.symbol !== symbol ||
        result.currency !== h.currency
      )
        return partial("mismatch");
      if (
        result.tradeDate > through ||
        result.tradeDate < (h.latestCloseDate ?? "")
      )
        return partial("stale");
      if (
        result.tradeDate < through &&
        result.tradeDate === h.latestCloseDate
      ) {
        await db.holdings.update(id, { checkedThrough: through });
        return partial("pending");
      }
      let row: HoldingRecord;
      try {
        row = priced(
          current,
          result.tradeDate,
          result.close,
          result.source,
          adjacentClose(
            market,
            result.tradeDate,
            result.previousTradeDate,
            result.previousClose,
          ),
        );
      } catch {
        return partial("invalid_response");
      }
      // Pre-source v5 rows may also be manual. Never infer consent from force.
      if (
        current.latestCloseDate === result.tradeDate &&
        (!current.closeSource || current.closeSource === "manual")
      ) {
        const candidate: Candidate = {
          id,
          updatedAt: current.updatedAt,
          latestCloseDate: result.tradeDate,
          latestClose: result.close,
          closeSource: result.source,
        };
        if (
          !confirmManual ||
          confirmManual.id !== id ||
          confirmManual.updatedAt !== current.updatedAt ||
          confirmManual.latestCloseDate !== result.tradeDate ||
          confirmManual.latestClose !== result.close ||
          confirmManual.closeSource !== result.source
        )
          return { ...partial("manual"), candidate };
      }
      row.checkedThrough = through;
      await db.holdings.put(row);
      return result.tradeDate === through
        ? ({ status: "ok", holding: row } as const)
        : ({ status: "partial", reason: "pending", holding: row } as const);
    },
  );
}
