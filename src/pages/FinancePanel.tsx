import { useContext, useMemo, useState } from "react";
import {
  ArrowLeft,
  CalendarDays,
  ChevronRight,
  Coins,
  Landmark,
  Plus,
  Sun,
  TrendingUp,
} from "lucide-react";
import { Display, Money } from "../components/Parts";
import { Layer } from "../components/Layer";
import {
  useEarningsClock,
  type EarningsSchedule,
} from "../components/earningsClock";
import { walletValue } from "../domain/accounts";
import { share } from "../domain/recurring";
import { pulse } from "../services/haptics";
import { Finance, currentPay, salaryEstimate } from "./pay/Today";
import { archivedPlans, plans } from "./pay/tickets";
import { usePayroll } from "./pay/Privacy";
import { ExchangeSettings } from "./ExchangeSettings";
import { Assets, type AssetProps } from "./Assets";
import "./finance.css";

export type Destination = "持仓与净资产" | "币种与汇率";

function WalletSummary({ open }: { open: (create: boolean) => void }) {
  const {
    data: { slots = [], hasArchivedAccounts },
  } = useContext(Finance)!;
  const { rates, baseCurrency } = useContext(Display);
  const cards = new Map(slots.map((s) => [s.account.id, s.account]));
  const first = slots[0]?.account;
  let total: number | null = null;
  try {
    total = walletValue(
      [...cards.values()],
      slots.map((s) => s.pot),
      slots,
      rates ?? {},
      baseCurrency,
    ).total;
  } catch {
    /* As in WalletPage, keep the raw balances reachable on overflow. */
  }
  return (
    <button
      className="financeCard"
      aria-label="卡包与账户"
      onClick={() => open(!first && !hasArchivedAccounts)}
    >
      <span className="between">
        <b>卡包与账户</b>
        <span>
          {cards.size > 0 && cards.size + " 张卡"}
          <ChevronRight size={17} />
        </span>
      </span>
      <span className="between">
        <span>
          {first ? (
            <>
              账户余额 · {baseCurrency}
              <br />
              {total === null ? "查看分币种余额" : <Money value={total} />}
            </>
          ) : (
            <>
              {hasArchivedAccounts ? "暂无在用卡" : "还没有卡"}
              <br />
              <b>{hasArchivedAccounts ? "管理已归档账户" : "创建第一张卡"}</b>
            </>
          )}
        </span>
        <span className="financeSample">
          {first ? (
            <>
              <Landmark size={19} />
              <span>{first.name}</span>
              {first.last4 && "•• " + first.last4}
            </>
          ) : (
            <Plus />
          )}
        </span>
      </span>
    </button>
  );
}

function Progress({
  schedule,
  cost,
  partial,
  today,
  active,
}: {
  schedule: EarningsSchedule;
  cost: number | null;
  partial: boolean;
  today: string;
  active: boolean;
}) {
  const {
    ref,
    frame: { live },
  } = useEarningsClock(schedule, cost, active, today);
  return (
    <span ref={ref}>
      <span className="between">
        <span>
          <small>此时已赚 · 估算</small>
          <Money currency="CNY" value={live.missing ? undefined : live.today} />
        </span>
        <span>
          <small>{partial ? "已知成本" : "今日成本"}</small>
          <Money currency="CNY" value={cost ?? undefined} />
        </span>
      </span>
      <small>
        今日回本 ·{" "}
        {live.missing ? (
          "核对排班"
        ) : cost === null ? (
          "成本待核对"
        ) : !cost ? (
          "今天无需回本"
        ) : live.today >= cost ? (
          "已回本"
        ) : (
          <>
            还差 <Money currency="CNY" value={cost - live.today} />
          </>
        )}
      </small>
      {!live.missing && cost !== null && cost > 0 && (
        <progress
          aria-label="今日回本进度"
          value={Math.min(cost, live.today)}
          max={cost}
        />
      )}
    </span>
  );
}

function Wages({ active }: { active: boolean }) {
  const { data, today, startup, earnings } = useContext(Finance)!;
  const { openConfig, pending } = usePayroll();
  const estimate = useMemo(() => {
    try {
      const schedule = currentPay(data, today);
      if (schedule) return { schedule, ...salaryEstimate(data, startup) };
    } catch {
      /* Invalid schedules can still be corrected in Salary. */
    }
  }, [data, today, startup]);
  return (
    <div className="financeWages">
      <button
        className="financeRow payLink"
        aria-label="工资与回本"
        onClick={openConfig}
      >
        <Sun />
        <span>
          工资与回本
          <small>
            {pending
              ? "继续填写"
              : data.profile
                ? "调整工资"
                : "设置工资和工时"}
          </small>
        </span>
        <ChevronRight size={18} />
      </button>
      {data.profile && (
        <button
          className="financeProgress"
          aria-label="今日回本"
          onClick={earnings}
        >
          {estimate ? (
            <Progress
              schedule={estimate.schedule}
              cost={estimate.cost}
              partial={estimate.partial}
              today={today}
              active={active}
            />
          ) : (
            "查看今日回本"
          )}
        </button>
      )}
    </div>
  );
}

export function FinancePanel({
  wallet,
  go,
  active,
}: {
  wallet: (create: boolean) => void;
  go: (page: Destination) => void;
  active: boolean;
}) {
  const { data, today, open } = useContext(Finance)!;
  const bill = useMemo(() => plans(data, today)[0], [data, today]);
  const archivedCount = useMemo(
    () => archivedPlans(data, today).length,
    [data, today],
  );
  const next = bill?.next;
  const { baseCurrency, investmentsEnabled } = data.settings;
  const latest = data.cache
    .filter((r) => r.baseCurrency === baseCurrency)
    .map((r) => r.date)
    .sort()
    .at(-1);
  return (
    <div className="financePanel">
      <WalletSummary open={wallet} />
      <button
        className="financeRow"
        aria-label="周期账单"
        onClick={() => open(bill?.rule.id)}
      >
        {next ? (
          <time dateTime={next.date}>
            <small>{Number(next.date.slice(5, 7))} 月</small>
            {next.date.slice(-2)}
          </time>
        ) : (
          <CalendarDays />
        )}
        <span>
          周期账单
          <small>
            {bill
              ? bill.rule.name +
                (next
                  ? next.date === today
                    ? " · 今天待确认"
                    : " · 下期"
                  : bill.rule.active
                    ? " · 暂无下期"
                    : " · 已暂停")
              : archivedCount > 0
                ? `暂无在用计划 · ${archivedCount} 份已删历史`
                : "添加房租、会员或其他账单"}
          </small>
        </span>
        {next && (
          <span>
            <Money
              value={share(next.amountMinor, bill.rule.shareBps)}
              currency={bill.rule.currency}
            />
            <small>下次我付</small>
          </span>
        )}
        <ChevronRight size={18} />
      </button>
      <Wages active={active} />
      <button
        className="financeRow"
        aria-label="持仓与净资产"
        onClick={() => go("持仓与净资产")}
      >
        <TrendingUp />
        <span>
          持仓与净资产
          <small>
            {investmentsEnabled ? "查看资产构成与投资记录" : "投资已关闭"}
          </small>
        </span>
        <ChevronRight size={18} />
      </button>
      <button
        className="financeRow"
        aria-label="币种与汇率"
        onClick={() => go("币种与汇率")}
      >
        <Coins />
        <span>
          币种与汇率
          <small>
            {baseCurrency}
            {latest && " · " + latest}
          </small>
        </span>
        <ChevronRight size={18} />
      </button>
    </div>
  );
}

export function FinanceDetail({
  page,
  close,
  drafts,
  enable,
  failed,
  ...assets
}: Omit<AssetProps, "tell"> & {
  page: Destination;
  close: () => void;
  drafts: number;
  enable: () => void;
  failed: boolean;
}) {
  const { data, today } = useContext(Finance)!;
  const [message, tell] = useState("");
  return (
    <Layer detail slide label={page} close={close}>
      <div className="financeDetail">
        <header>
          <button
            aria-label="返回财务"
            onClick={() => {
              pulse();
              close();
            }}
          >
            <ArrowLeft />
          </button>
          <h2>{page}</h2>
        </header>
        {message && <p role="status">{message}</p>}
        {page === "币种与汇率" ? (
          <ExchangeSettings
            key={data.settings.baseCurrency}
            base={data.settings.baseCurrency}
            cache={data.cache}
            drafts={drafts}
            tell={tell}
          />
        ) : data.settings.investmentsEnabled ? (
          <Assets {...assets} tell={tell} data={data} today={today} />
        ) : (
          <div className="stack">
            <p>启用后可管理持仓，在统计中查看净资产。关闭后保留本机数据。</p>
            {failed && <em role="alert">未能启用，请重试</em>}
            <button className="primary" onClick={enable}>
              启用投资
            </button>
            <button onClick={close}>取消</button>
          </div>
        )}
      </div>
    </Layer>
  );
}
