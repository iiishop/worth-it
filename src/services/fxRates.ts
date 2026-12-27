import type { Library } from "../data/library";
import { localDay } from "../domain/cost";
import { fxSchema, type Currency, type FxRecord } from "../domain/currency";
import { day } from "../domain/model";
import { fetchFxRate, type FxRequest } from "./fxProvider";
// Approximate offline seed only, expressed in CNY millionths.
const seed = {
  CNY: 1000000,
  USD: 6700000,
  EUR: 7100000,
  GBP: 8500000,
  JPY: 41000,
  HKD: 850000,
};
export function fallback(from: Currency, to: Currency) {
  const n = (BigInt(seed[from]) * 1000000000000n) / BigInt(seed[to]);
  const digits = n.toString().padStart(13, "0");
  return digits.slice(0, -12) + "." + digits.slice(-12);
}
type Pair = Required<Omit<FxRequest, "date">>;
type Options = { today?: string; force?: boolean; fetch?: typeof fetchFxRate };
async function refresh(
  db: Library,
  { currency, baseCurrency }: Pair,
  { today = localDay(new Date()), force, fetch = fetchFxRate }: Options,
) {
  day.parse(today);
  if (currency === baseCurrency)
    return { status: "ok", rateToBase: "1" } as const;
  const key: [Currency, Currency] = [currency, baseCurrency];
  const receiptKey = "fx:" + currency + baseCurrency,
    token = crypto.randomUUID();
  const partial = (cached: FxRecord | undefined, reason: string) =>
    ({
      status: "partial",
      reason,
      rateToBase: cached?.rateToBase ?? fallback(currency, baseCurrency),
      date: cached?.date,
    }) as const;
  const reuse = await db.transaction(
    "rw",
    db.fxCache,
    db.marketChecks,
    async () => {
      const cached = await db.fxCache.get(key);
      if (!force && cached?.checkedOn === today)
        return { status: "ok", ...cached } as const;
      const check = await db.marketChecks.get(receiptKey);
      if (
        !force &&
        check?.day === today &&
        (check.reason || Date.now() - check.startedAt < 10000)
      )
        return partial(cached, check.reason ?? "pending");
      await db.marketChecks.put({
        key: receiptKey,
        token,
        day: today,
        startedAt: Date.now(),
      });
    },
  );
  if (reuse) return reuse;
  const result = await fetch({ currency, baseCurrency, date: today });
  return db.transaction("rw", db.fxCache, db.marketChecks, async () => {
    const cached = await db.fxCache.get(key);
    if ((await db.marketChecks.get(receiptKey))?.token !== token)
      return partial(cached, "superseded");
    const fail = async (reason: string) => {
      await db.marketChecks.update(receiptKey, { reason });
      return partial(cached, reason);
    };
    if (result.status === "partial") return fail(result.reason);
    if (result.currency !== currency || result.baseCurrency !== baseCurrency)
      return fail("mismatch");
    if (result.date < (cached?.date ?? "") || today < (cached?.checkedOn ?? ""))
      return fail("stale");
    const row = fxSchema.safeParse({
      currency,
      baseCurrency,
      date: result.date,
      rateToBase: result.rateToBase,
      checkedOn: today,
    });
    if (!row.success) return fail("invalid_response");
    await db.marketChecks.delete(receiptKey);
    await db.fxCache.put(row.data);
    return { status: "ok", ...row.data } as const;
  });
}
const pending = new WeakMap<Library, Map<string, ReturnType<typeof refresh>>>();
export function refreshRate(db: Library, pair: Pair, options: Options = {}) {
  const jobs = pending.get(db) ?? new Map<string, ReturnType<typeof refresh>>();
  pending.set(db, jobs);
  const key =
    pair.currency + pair.baseCurrency + (options.today ?? localDay(new Date()));
  const old = jobs.get(key);
  if (old && !options.force) return old;
  const job = refresh(db, pair, options).finally(() => {
    if (jobs.get(key) === job) jobs.delete(key);
  });
  jobs.set(key, job);
  return job;
}
