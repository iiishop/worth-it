import { WalletRoute } from "./WalletPage";
import { useContext, useLayoutEffect, useState, useRef } from "react";
import { AccountPortal } from "../components/AccountPicker";
import { TransferSheet } from "../components/TransferSheet";
import { BalanceCalibrationSheet } from "../components/BalanceCalibrationSheet";
import { motion, AnimatePresence } from "motion/react";
import {
  Plus,
  ScanLine,
  RefreshCw,
  ChevronRight,
  Wallet,
  Layers,
  ChartSpline,
} from "lucide-react";
import { Sheet } from "../components/Exchange";
import { Money } from "../components/Parts";
import { library } from "../data/library";
import {
  holdingValue,
  holdingProfitCents,
  type HoldingRecord as Holding,
  type NetWorthSnapshotRecord as Point,
} from "../domain/holdings";
import { cashFlowSummary } from "../domain/cashflow";
import { formatCurrency, type Currency } from "../domain/currency";
import {
  formatCurrencyCounts,
  partitionWorthHistory,
} from "../domain/worthHistory";
import { refreshClose } from "../services/eodQuotes";
import { pulse } from "../services/haptics";
import type { Snapshot } from "./Home";
import { markets, endDate } from "./position";
import { PositionForm } from "./PositionForm";
import { Breakdown, WorthTrend } from "./WorthTrend";
import { useQuiet, cardExpandSpring } from "../theme/motion";
import { unpriced } from "./useInvestments";
import "./assets.css";

type Candidate = NonNullable<
  NonNullable<Parameters<typeof refreshClose>[2]>["confirmManual"]
>;
export type AssetProps = {
  assets: Point[] | undefined | null;
  active: boolean;
  tell: (message: string) => void;
  layer: (open: boolean) => void;
};
function profit(h: Holding) {
  try {
    const p = holdingProfitCents(h);
    return p === null
      ? h.avgCostCents === undefined
        ? "未填成本"
        : "盈亏待补"
      : (p < 0 ? "累计亏损 " : p ? "累计盈利 +" : "持平 ") +
          h.currency +
          " " +
          formatCurrency(Math.abs(p), h.currency);
  } catch {
    return "请核对成本与份额";
  }
}
export function Assets({
  data,
  today,
  assets,
  active,
  tell,
  layer,
}: AssetProps & { data: Snapshot; today: string }) {
  const quiet = useQuiet();
  const wallet = useContext(WalletRoute);
  const slots = data.slots ?? [];
  const [movement, move] = useState<{ from: string; to?: string }>();
  const from = slots.find((s) => s.id === movement?.from),
    to = slots.find((s) => s.id === movement?.to);
  function rate(a: string, b: string) {
    const r = data.cache.find(
      (q) => q.currency === a && q.baseCurrency === b && q.date <= today,
    );
    return r && { rate: r.rateToBase, source: "本机缓存", date: r.date };
  }
  useLayoutEffect(() => {
    if (movement && (!from || (movement.to && !to))) {
      move(undefined);
      tell("账户已变更，请重新选择");
    }
  }, [movement, from, to, tell]);
  const saving = useRef(false);
  const [panel, show] = useState<{ title: string; h?: Holding }>();
  const [busy, setBusy] = useState(false),
    [checked, time] = useState("");
  const [proposals, propose] = useState<Candidate[]>([]);
  const [issues, mark] = useState<string[]>([]);
  const job = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    layer(!!panel || !!movement);
    return () => layer(false);
  }, [!!panel, !!movement, layer]);
  useLayoutEffect(
    () => () => {
      job.current?.abort();
      job.current = null;
      setBusy(false);
    },
    [active],
  );
  const base = data.settings.baseCurrency;
  const list = data.holdings;
  const last = assets?.at(-1);
  const now = last?.date === today ? last : undefined;
  const missing =
    (now?.missingDurableCount ?? 0) +
    (now?.missingCloseCount ?? 0) +
    (now?.missingRateCount ?? 0);
  const ends = new Map<Holding["market"], string>();
  const stale = list.filter((h) => {
    if (!ends.has(h.market)) ends.set(h.market, endDate(h.market));
    return h.latestCloseDate && h.latestCloseDate < ends.get(h.market)!;
  });
  const goods = data.items.filter(
    (r) =>
      r.itemKind === "durable" &&
      r.purchaseDate <= today &&
      r.status === "active",
  );
  const noValues = !!now && unpriced(data, now, today);
  // The provisional row is useful for today's missing counts only.
  const persisted = noValues ? assets?.slice(0, -1) : assets;
  const {
    active: history,
    otherGroups,
    otherSummary,
  } = partitionWorthHistory(persisted ?? [], base);
  const fx = (h: Holding) =>
    data.cache.find(
      (r) =>
        r.currency === h.currency && r.baseCurrency === base && r.date <= today,
    );
  function value(h: Holding) {
    const rate = base === h.currency ? "1" : fx(h)?.rateToBase;
    if (!h.latestCloseDate || h.latestCloseDate > today) return "待补价";
    if (!rate) return "缺汇率";
    try {
      return <Money value={holdingValue(h, rate, base)?.marketCents} />;
    } catch {
      return "请核对金额";
    }
  }
  function open(title: string, h?: Holding) {
    pulse("Medium");
    show({ title, h });
  }
  function close() {
    if (!saving.current) {
      pulse();
      show(undefined);
    }
  }
  async function refresh(targets: Holding[], confirmManual?: Candidate) {
    if (job.current || !active) return;
    const controller = new AbortController();
    job.current = controller;
    pulse();
    setBusy(true);
    const pending: Candidate[] = [],
      failed: string[] = [];
    let changed = 0,
      delayed = 0;
    for (const h of targets) {
      try {
        const result = await refreshClose(library, h.id, {
          force: true,
          signal: controller.signal,
          confirmManual,
        });
        if (result.status === "partial") {
          if (result.candidate) {
            if (result.holding?.latestClose !== result.candidate.latestClose)
              pending.push(result.candidate);
          } else if (result.reason === "pending") {
            // A delayed bar can have advanced the stored date even though
            // the provider still owes us the latest trading session.
            if (
              (result.holding?.latestCloseDate ?? "") >
              (h.latestCloseDate ?? "")
            )
              delayed++;
          } else failed.push(h.id);
        } else if (
          result.holding.latestCloseDate !== h.latestCloseDate ||
          result.holding.latestClose !== h.latestClose
        )
          changed++;
      } catch {
        failed.push(h.id);
      }
      if (controller.signal.aborted) return;
    }
    const ids = new Set(targets.map((h) => h.id));
    propose((prev) => [...prev.filter((p) => !ids.has(p.id)), ...pending]);
    mark((prev) => [...prev.filter((id) => !ids.has(id)), ...failed]);
    time(new Date().toLocaleTimeString());
    job.current = null;
    setBusy(false);
    const msg = [
      changed ? "已更新 " + changed + " 项收盘价" : "",
      delayed ? "已更新 " + delayed + " 项至较新收盘价，最新交易日待公布" : "",
      failed.length ? failed.length + " 项未更新，保留原记录" : "",
      pending.length ? pending.length + " 项手动价待核对" : "",
    ]
      .filter(Boolean)
      .join(" · ");
    pulse(failed.length ? "Warning" : "Success");
    tell(msg || "暂无新收盘价，已保留原记录");
  }
  const parts = [
    {
      label: now?.cashSource === "wallet" ? "卡包余额" : "累计现金结余",
      amount: now?.cashFlowNetCents,
      Icon: Wallet,
      count: wallet
        ? now?.cashSource === "wallet"
          ? "查看构成"
          : "添加账户"
        : "",
    },
    {
      label: "在役好物现价",
      amount: now?.durableMarketCents,
      Icon: Layers,
      count:
        "已填 " +
        (goods.length - (now?.missingDurableCount ?? 0)) +
        "/" +
        goods.length,
    },
    {
      label: "持仓收盘市值",
      amount: now?.holdingsMarketCents,
      Icon: ChartSpline,
      count:
        "有价 " +
        (list.length - (now?.missingCloseCount ?? 0)) +
        "/" +
        list.length,
    },
  ];
  function card(h: Holding, detail = false) {
    const source =
      h.closeSource === "manual" ? "手动" : (h.closeSource ?? "本机");
    return (
      <>
        <span className="between">
          <motion.b
            transition={cardExpandSpring}
            layoutId={quiet ? undefined : "name-" + h.id}
          >
            {h.name}
          </motion.b>
          <small className="venue">{markets[h.market]}</small>
        </span>
        <small>
          {h.symbol} · {h.currency} · {h.shares} 份
        </small>
        <span className="between">
          <span>
            {h.market === "CN_FUND" ? "净值" : "收盘"} {h.latestClose ?? "待补"}
          </span>
          <motion.b
            transition={cardExpandSpring}
            layoutId={quiet ? undefined : "value-" + h.id}
          >
            市值 {value(h)}
          </motion.b>
        </span>
        <small>
          {h.latestCloseDate && source + " · " + h.latestCloseDate}{" "}
          {stale.includes(h) && " · 旧价"}
        </small>
        <span>{profit(h)}</span>
        {detail && (
          <>
            <span>
              平均成本单价 ·{" "}
              {h.avgCostCents === undefined
                ? "未填"
                : h.currency + " " + formatCurrency(h.avgCostCents, h.currency)}
            </span>
            {h.currency !== base && (
              <small>
                {fx(h)
                  ? "1 " +
                    h.currency +
                    " = " +
                    fx(h)!.rateToBase +
                    " " +
                    base +
                    " · " +
                    fx(h)!.date
                  : "缺估值汇率，未计入"}
              </small>
            )}
            {h.note && <p>{h.note}</p>}
          </>
        )}
      </>
    );
  }
  const title = panel?.title,
    h = panel?.h;
  function body() {
    switch (title) {
      case "估算说明":
        return (
          <p>
            按已记流水和估值计算，未记录的余额、负债和买卖资金不会自动补入。持仓不扣现金，浮盈不重复计入。收盘价取自腾讯或东方财富，查询仅发送市场与代码。缺价、缺汇率的持仓不计入，缺现价的好物不计入。
          </p>
        );
      case "卡包余额":
        return (
          <p>
            按当前汇率折算全部活动账户，含信用欠款。未关联的流水不改变余额。
          </p>
        );
      case "累计现金结余": {
        const cash = cashFlowSummary(
          data.items,
          data.flows,
          "0001-01-01",
          today,
        );
        return (
          <>
            入账 <Money value={cash.incomeCents} /> 减生活支出{" "}
            <Money value={cash.livingCents} /> 减非消费出账{" "}
            <Money value={cash.nonLivingCents} />
          </>
        );
      }
      case "在役好物现价":
        return goods.length
          ? goods.map((r) => (
              <p key={r.id}>
                {r.name} ·{" "}
                {r.currentPrice === undefined ? (
                  "缺现价，未计入"
                ) : (
                  <Money value={r.currentPrice} currency={r.currency} />
                )}
              </p>
            ))
          : "暂无在役好物";
      case "持仓收盘市值":
        return list.length
          ? list.map((r) => (
              <p key={r.id}>
                {r.name} · {value(r)}
              </p>
            ))
          : "暂无持仓";
      case "每日明细": {
        const renderRow = (row: Point, unit: Currency) => (
          <div key={row.date}>
            <Breakdown row={row} currency={unit} showUnit />
            {row.cashSource === "wallet" && wallet && (
              <button
                onClick={() => {
                  show(undefined);
                  wallet();
                }}
              >
                卡包 · 查看当前余额
              </button>
            )}
          </div>
        );
        if (!otherGroups.length) {
          return (
            <>
              <small className="assetDetailScope">
                当前主币 {base} · 共 {history.length} 天
              </small>
              {history
                .slice()
                .reverse()
                .map((row) => renderRow(row, base))}
            </>
          );
        }
        return (
          <>
            <div className="assetDetailGroup">
              <div className="between assetDetailHead">
                <b>当前主币 · {base}</b>
                <small>{history.length} 天</small>
              </div>
              {history.length ? (
                history
                  .slice()
                  .reverse()
                  .map((row) => renderRow(row, base))
              ) : (
                <small>
                  当前主币暂无历史快照，今日记录生成后将按 {base} 展示。
                </small>
              )}
            </div>
            {otherGroups.map(({ currency: unit, rows }) => (
              <div className="assetDetailGroup" key={unit}>
                <div className="between assetDetailHead">
                  <b>保留原币 · {unit}</b>
                  <small>{rows.length} 天</small>
                </div>
                <small>
                  保持 {unit} 原值不换算，切回主币种 {unit} 可查看该币种走势。
                </small>
                {rows
                  .slice()
                  .reverse()
                  .map((row) => renderRow(row, unit))}
              </div>
            ))}
          </>
        );
      }
      case "持仓详情":
        return (
          <>
            {card(h!, true)}
            {["手动改收盘价", "编辑持仓", "删除持仓"].map((t) => (
              <button key={t} className="soft" onClick={() => open(t, h)}>
                {t}
              </button>
            ))}
          </>
        );
      default:
        return (
          <PositionForm
            saving={saving}
            key={title}
            old={h}
            mode={title!}
            done={(message) => {
              show(undefined);
              tell(message);
            }}
          />
        );
    }
  }
  return (
    <div className="stack assets">
      <small>全部记录 · 截至今天 · {base}</small>
      <section className="paper worthHero">
        <div className="between">
          <h2>估算净资产</h2>
          <button onClick={() => open("估算说明")}>
            估算说明 <ChevronRight size={16} />
          </button>
        </div>
        <div className="worthAmount">
          {assets === null ? (
            "估算失败"
          ) : !assets ? (
            "读取中"
          ) : noValues ? (
            "待补价"
          ) : (
            <Money value={now?.totalNetWorthCents ?? 0} />
          )}
        </div>
        {!!missing && (
          <p>
            部分估算 · {missing} 项未计入
            {now?.missingRateCount
              ? " · " + now.missingRateCount + " 项缺汇率"
              : ""}
          </p>
        )}
        {!!stale.length && (
          <small>
            含 {stale.length} 项旧价 · 最早{" "}
            {stale.map((r) => r.latestCloseDate).sort()[0]}
          </small>
        )}
        {parts.map(({ label, amount, Icon, count }) => (
          <button
            className="assetPart"
            key={label}
            onClick={() => (Icon === Wallet && wallet ? wallet() : open(label))}
          >
            <Icon size={18} />
            <span>
              {label}
              <small>{count}</small>
            </span>
            <Money value={amount ?? (assets ? 0 : undefined)} />
          </button>
        ))}
        {slots.length > 0 && (
          <div className="between">
            <button
              disabled={slots.length < 2}
              onClick={() => {
                pulse();
                move({ from: slots[0].id, to: slots[1].id });
              }}
            >
              账户互转
            </button>
            <button
              onClick={() => {
                pulse();
                move({ from: slots[0].id });
              }}
            >
              校准余额
            </button>
          </div>
        )}
        {slots.length === 1 && <small>添加另一个口袋或币种后即可互转</small>}
      </section>
      {history.length ? (
        <section className="paper worthChart">
          {noValues && (
            <small>
              最新快照日 ·{" "}
              <time className="whitespace-nowrap">{history.at(-1)!.date}</time>
            </small>
          )}
          <WorthTrend
            base={base}
            other={otherSummary}
            wallet={wallet}
            rows={history}
            details={() => open("每日明细")}
          />
        </section>
      ) : otherSummary.length ? (
        <section className="paper worthChart">
          <div className="between">
            <b>每日走势</b>
            <small>{base} · 已记录 0 天</small>
          </div>
          <small className="assetOtherScope">
            当前主币 {base} 暂无走势，另有 {formatCurrencyCounts(otherSummary)}
            保留原币 · 每日明细可查，切回原主币看走势
          </small>
          <button onClick={() => open("每日明细")}>
            查看每日明细
            <ChevronRight size={16} />
          </button>
        </section>
      ) : (
        <small>有每日记录后显示走势</small>
      )}
      <div className="between">
        <h2>最新收盘</h2>
        <button
          className={"soft " + (busy ? "assetScan" : "")}
          disabled={busy || !list.length}
          onClick={() => refresh(list)}
        >
          <RefreshCw size={17} />
          {busy ? "检查中" : "刷新收盘价"}
        </button>
      </div>
      {checked && <small>最后检查 · {checked}</small>}
      <div className="pair">
        <button className="primary" onClick={() => open("手动填写")}>
          <Plus size={18} />
          手动添加
        </button>
        <button className="soft" onClick={() => open("持仓截图识别")}>
          <ScanLine size={18} />
          持仓截图识别
        </button>
      </div>
      {!list.length && (
        <p>还没有持仓。添加代码与份额后，可按交易日查看收盘市值。</p>
      )}
      {list.map((r) => {
        const candidate = proposals.find(
          (p) => p.id === r.id && p.updatedAt === r.updatedAt,
        );
        return (
          <article className="paper assetRow" key={r.id}>
            <button className="position" onClick={() => open("持仓详情", r)}>
              {card(r)}
            </button>
            {candidate && (
              <>
                <p>
                  {candidate.latestCloseDate} · {r.currency} {r.latestClose} →{" "}
                  {candidate.closeSource} {candidate.latestClose}
                </p>
                <div className="between">
                  <button
                    onClick={() => {
                      pulse();
                      propose((ps) => ps.filter((p) => p !== candidate));
                    }}
                  >
                    保留原价
                  </button>
                  <button
                    className="soft"
                    disabled={busy}
                    onClick={() => refresh([r], candidate)}
                  >
                    确认用公开价
                  </button>
                </div>
              </>
            )}
            {issues.includes(r.id) && (
              <button disabled={busy} onClick={() => refresh([r])}>
                未更新 · 重试
              </button>
            )}
          </article>
        );
      })}
      <AnimatePresence>
        {movement && from && (
          <AccountPortal key="movement">
            {to ? (
              <TransferSheet
                from={from}
                to={to}
                reference={rate(from.currency, to.currency)}
                reverseReference={rate(to.currency, from.currency)}
                select={(side, id) => move({ ...movement, [side]: id })}
                close={() => move(undefined)}
              />
            ) : (
              <BalanceCalibrationSheet
                slot={from}
                select={(id) => move({ from: id })}
                close={() => move(undefined)}
              />
            )}
          </AccountPortal>
        )}
        {panel && (
          <Sheet label={panel.title} close={close}>
            {body()}
          </Sheet>
        )}
      </AnimatePresence>
    </div>
  );
}
