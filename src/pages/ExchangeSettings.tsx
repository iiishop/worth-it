import { AnimatePresence, motion } from "motion/react";
import { Money } from "../components/Parts";
import { toastSpring, useQuiet } from "../theme/motion";
import { useRef, useState, useEffect } from "react";
import { RefreshCw } from "lucide-react";
import { Sheet, Unit } from "../components/Exchange";
import { library } from "../data/library";
import { currencies, type Currency, type FxRecord } from "../domain/currency";
import { describeSnapshotPlan } from "../domain/worthHistory";
import { planBase } from "../services/exchange";
import { refreshRate, fallback } from "../services/fxRates";
import { pulse } from "../services/haptics";

export function ExchangeSettings({
  base,
  cache,
  drafts,
  tell,
}: {
  base: Currency;
  cache: FxRecord[];
  drafts: number;
  tell: (message: string) => void;
}) {
  const quiet = useQuiet();
  const trigger = useRef<HTMLButtonElement>(null);
  const [notice, show] = useState<{ message: string; partial: boolean }>();
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(
      () => show(undefined),
      notice.partial ? 6000 : 3000,
    );
    return () => clearTimeout(timer);
  }, [notice]);
  function sources() {
    show(undefined);
    open(true);
    pulse();
  }
  const [target, choose] = useState<Currency>();
  const [plan, ready] = useState<Awaited<ReturnType<typeof planBase>>>();
  const [error, fail] = useState("");
  const [details, open] = useState(false);
  const [busy, set] = useState<"refresh" | "saving">();
  const token = useRef(0);
  const lookup = useRef<AbortController | null>(null);
  const others = currencies.filter((c) => c !== base);
  const rows = cache.filter((r) => r.baseCurrency === base);
  const latest = rows
    .map((r) => r.checkedOn)
    .sort()
    .at(-1);
  useEffect(
    () => () => {
      token.current++;
      lookup.current?.abort();
    },
    [],
  );
  function cancel() {
    if (busy === "saving") return;
    token.current++;
    lookup.current?.abort();
    choose(undefined);
    ready(undefined);
    fail("");
  }
  async function preview(c: Currency) {
    if (busy) return;
    show(undefined);
    choose(c);
    if (drafts) {
      fail("请先保存或放弃草稿，再切换主币种");
      return;
    }
    const id = ++token.current;
    try {
      lookup.current = new AbortController();
      const p = await planBase(library, c, undefined, lookup.current.signal);
      if (token.current === id) ready(p);
    } catch {
      if (token.current === id) fail("暂时无法统一换算，请更新汇率后重试");
    }
  }
  async function apply() {
    if (!plan || busy) return;
    set("saving");
    try {
      await plan.apply();
      choose(undefined);
      ready(undefined);
      pulse("Success");
      tell("主币已切换 · 原币与历史锁值已保留");
    } catch {
      fail("记录已变化或无法写入，请取消后重试");
      pulse("Warning");
    } finally {
      set(undefined);
    }
  }
  async function refresh() {
    if (busy) return;
    show(undefined);
    set("refresh");
    pulse();
    tell("");
    const id = ++token.current;
    const results = await Promise.allSettled(
      others.map((currency) =>
        refreshRate(library, { currency, baseCurrency: base }, { force: true }),
      ),
    );
    if (id !== token.current) return;
    const ok = results.filter(
      (r) => r.status === "fulfilled" && r.value.status === "ok",
    ).length;
    set(undefined);
    pulse(ok === others.length ? "Success" : "Warning");
    show({
      partial: ok > 0 && ok < others.length,
      message:
        ok === others.length
          ? "汇率已更新 · 已记金额不变"
          : ok
            ? ok + " 项已更新，" + (others.length - ok) + " 项沿用旧值"
            : "暂时无法更新 · 沿用缓存或内置参考",
    });
  }
  return (
    <section className="paper stack fxPanel">
      <h2>币种与汇率</h2>
      <div inert={!!busy}>
        <Unit
          trigger={trigger}
          full
          label="主币种"
          currency={base}
          select={preview}
        />
      </div>
      <div className="between">
        <small>{latest ? "汇率更新于 " + latest : "暂无缓存 · 内置参考"}</small>
        <button className="soft fxRefresh" disabled={!!busy} onClick={refresh}>
          <RefreshCw size={16} />
          {busy === "refresh" ? "正在更新" : "刷新汇率"}
        </button>
      </div>
      {notice && (
        <motion.div
          className="fxNotice"
          data-partial={notice.partial}
          role="status"
          initial={quiet ? false : { y: 16, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          transition={toastSpring}
        >
          <span>{notice.message}</span>
          {notice.partial && <button onClick={sources}>查看汇率</button>}
        </motion.div>
      )}
      <button className="between fxSources" onClick={sources}>
        查看汇率 <small>Frankfurter / ECB ›</small>
      </button>
      <AnimatePresence>
        {details && (
          <Sheet label="汇率来源" close={() => open(false)}>
            {others.map((c) => {
              const row = rows.find((r) => r.currency === c);
              return (
                <div key={c}>
                  <b>
                    1 {c} = {row?.rateToBase ?? fallback(c, base)} {base}
                  </b>
                  <br />
                  <small>
                    {row
                      ? "ECB " + row.date + " · 缓存 " + row.checkedOn
                      : "内置参考"}
                  </small>
                </div>
              );
            })}
          </Sheet>
        )}
      </AnimatePresence>
      <AnimatePresence
        onExitComplete={() => trigger.current?.focus({ preventScroll: true })}
      >
        {target && (
          <Sheet label={"切换主币种 · " + target} close={cancel}>
            <p>
              新记录默认使用 {target}
              。历史金额按原币换算并保留原锁值，净资产旧快照保留原币不换算、不并线。
            </p>
            {error ? (
              <em>{error}</em>
            ) : plan ? (
              <>
                {plan.example.length ? (
                  <div className="fxExample">
                    {plan.example.map(({ currency, amount }, i) => (
                      <div key={i}>
                        <small>{["原币", "当前", "切换后"][i]}</small>
                        <Money currency={currency} value={amount} iso />
                      </div>
                    ))}
                  </div>
                ) : (
                  <b>
                    {base} → {target}
                  </b>
                )}
                {plan.sources.map(([source, n]) => (
                  <small key={source}>
                    {source} · {n} 笔
                  </small>
                ))}
                {describeSnapshotPlan(plan.snapshots, target) && (
                  <small>{describeSnapshotPlan(plan.snapshots, target)}</small>
                )}
                <small>
                  确认后固定本次换算依据，刷新汇率不会改变已记金额。
                </small>
                <button className="primary" disabled={!!busy} onClick={apply}>
                  {busy ? "正在应用" : "应用主币种"}
                </button>
              </>
            ) : (
              <p>正在核对历史汇率…</p>
            )}
          </Sheet>
        )}
      </AnimatePresence>
    </section>
  );
}
