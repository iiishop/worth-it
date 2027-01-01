import "./Ledger.css";
import { liveQuery } from "dexie";
import { library } from "../data/library";
import { currencyPrefix } from "../domain/currency";
import { WalletLink } from "./WalletPage";
import { Finance, TodayLink, Reminder } from "./pay/Today";
import { Privacy } from "./pay/Privacy";
import { useContext, useState, useMemo, useEffect } from "react";
import { motion } from "motion/react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  ChevronDown,
  TrendingDown,
  CalendarDays,
  Banknote,
  ChevronRight,
} from "lucide-react";
import { controlSpring, useQuiet } from "../theme/motion";
import { pulse } from "../services/haptics";
import type { CashFlowRecord } from "../domain/cashflow";
import { flowAmount } from "../domain/cashflow";
import type { ItemRecord } from "../domain/model";
import { Actions } from "../components/Actions";
import { Layer } from "../components/Layer";
import { Money, groupedAmount, Choice, Display } from "../components/Parts";
import { daysBetween, plusDays } from "../domain/civil";
import { flowNames, incomeTypes, expenses } from "./flowDraft";
import {
  accountLabel,
  ledgerAccounts,
  entryInfo,
  itemTypes,
  ledgerMonth,
  todaySpending,
} from "./ledgerModel";
import type { Filter } from "./Grid";
const allTypes = { ...itemTypes, ...flowNames };
const types = {
  living: { ...itemTypes, recurring: flowNames.recurring },
  income: incomeTypes,
  non_living_outflow: expenses,
};
const labels = {
  living: "生活支出",
  income: "入账",
  non_living_outflow: "非消费",
};
function Net({ value }: { value: number }) {
  return (
    <span className={value < 0 ? "outgoing" : "incoming"}>
      <Money value={value} sign={value > 0 ? "+" : undefined} />
    </span>
  );
}
function useLedgerAccounts() {
  const [accounts, setAccounts] = useState<ReturnType<
    typeof ledgerAccounts
  > | null>();
  useEffect(() => {
    const { accounts, pots, potBalances } = library;
    const sub = liveQuery(() =>
      library.transaction("r", accounts, pots, potBalances, async () =>
        ledgerAccounts(
          await accounts.toArray(),
          await pots.toArray(),
          await potBalances.toArray(),
        ),
      ),
    ).subscribe({ next: setAccounts, error: () => setAccounts(null) });
    return () => sub.unsubscribe();
  }, []);
  return accounts;
}
export function FlowDetail({
  row,
  close,
  open,
}: {
  row: CashFlowRecord;
  close: () => void;
  open: (id: string) => void;
}) {
  const { owners } = useContext(Display);
  const finance = useContext(Finance);
  const account = accountLabel(row, useLedgerAccounts());
  const incoming =
    row.direction === "income" ||
    (row.direction === "living" && !!row.reversalOf);
  const postingKey = row.direction === "living" ? (row.reversalOf ?? row.periodKey) : undefined;
  const posting =
    postingKey && finance
      ? finance.data.postings.find(
          (p) => p.kind === "charge" && p.periodKey === postingKey,
        )
      : undefined;
  const plan =
    posting && finance
      ? finance.data.charges.find((c) => c.id === posting.sourceId)
      : undefined;
  const timing =
    posting && posting.kind === "charge"
      ? row.date < posting.date
        ? "提前付款"
        : row.date > posting.date
          ? "逾期补记"
          : "当期付款"
      : undefined;
  return (
    <Layer label="流水详情" close={close}>
      <div className="handle" />
      <div className="actions stack">
        <header>
          <h2>{plan ? plan.name : flowNames[row.category]}</h2>
          <button onClick={close}>完成</button>
        </header>
        <small>
          实付日 {row.date} · 归属 {owners.find((o) => o.id === row.ownerId)?.name} ·{" "}
          {labels[row.direction]}
        </small>
        <div className="display flowDetailAmount">
          <Net
            value={(row.direction === "income" ? 1 : -1) * flowAmount(row)}
          />
        </div>
        <div className="ledgerAccount">
          <small>{incoming ? "收款账户" : "付款账户"}</small>
          <strong>{account}</strong>
        </div>
        {posting && posting.kind === "charge" && (
          <div className="flowRecurringMeta">
            <dl>
              {plan && (
                <>
                  <dt>所属计划</dt>
                  <dd>{plan.name}</dd>
                </>
              )}
              <dt>实付日期</dt>
              <dd>{row.date}</dd>
              <dt>计划到期日</dt>
              <dd>
                {posting.date}
                {timing ? ` · ${timing}` : ""}
              </dd>
              <dt>服务区间</dt>
              <dd>
                {posting.date} 至 {plusDays(posting.end, -1)}（
                {daysBetween(posting.date, posting.end)} 天）
              </dd>
            </dl>
            {plan && finance && (
              <button
                className="soft"
                onClick={() => {
                  close();
                  finance.open(plan.id);
                }}
              >
                查看周期计划
              </button>
            )}
          </div>
        )}
        <p>
          原币 <Money value={row.amountCents} currency={row.currency} />
          {row.direction === "living" && (
            <span className="flowShare">本人承担 {row.shareBps / 100}%</span>
          )}
        </p>
        <small>
          已锁定 · 1 {row.currency} = {row.fxRateToBase} {row.baseCurrency}
        </small>
        {!!row.tags.length && <p>{row.tags.map((t) => "#" + t).join(" ")}</p>}
        {row.note && <p className="note">{row.note}</p>}
        {row.linkedItemId && (
          <button className="soft" onClick={() => open(row.linkedItemId!)}>
            查看关联物品
          </button>
        )}
      </div>
    </Layer>
  );
}
type Props = {
  items: ItemRecord[];
  flows: CashFlowRecord[];
  today: string;
  filter: Filter;
  update: (filter: Filter) => void;
  open: (id: string) => void;
  openFlow: (id: string) => void;
  quick?: () => void;
};
export function Ledger({
  items,
  flows,
  today: deviceDay,
  filter,
  update,
  open,
  openFlow,
  quick,
}: Props) {
  const accounts = useLedgerAccounts();
  const finance = useContext(Finance);
  const payroll = useContext(Privacy);
  const today = finance?.today ?? deviceDay;
  const { owners, baseCurrency, currencySymbol } = useContext(Display),
    quiet = useQuiet();
  const current = today.slice(0, 7);
  const [menu, show] = useState("");
  const { month: picked, direction, type } = filter.ledger ?? {};
  const keyword = filter.ledgerKeyword ?? "";
  const month = picked || current;
  const months = useMemo(
    () =>
      [
        ...new Set([
          current,
          ...items.map((i) => i.purchaseDate.slice(0, 7)),
          ...flows.map((f) => f.date.slice(0, 7)),
        ]),
      ]
        .filter((m) => m <= current)
        .sort()
        .reverse(),
    [items, flows, current],
  );
  const model = useMemo(() => {
    try {
      return ledgerMonth(items, flows, month, today, filter);
    } catch {
      return null;
    }
  }, [items, flows, month, today, filter.owner, filter.tag]);
  const spending = useMemo(() => {
    try {
      return todaySpending(items, flows, today, filter);
    } catch {
      return null;
    }
  }, [items, flows, today, filter.owner, filter.tag]);
  function select(v: string) {
    update({
      ...filter,
      scene: "",
      ledger: {
        month: picked,
        direction: (v || undefined) as typeof direction,
      },
    });
    show("");
  }
  function panel(v: string) {
    pulse();
    show(v);
  }
  function reset() {
    update({
      ...filter,
      ...(!active && { tag: "", owner: "" }),
      scene: "",
      ledgerKeyword: "",
      ledger: { month: picked },
    });
    pulse();
  }
  const active = direction || type || keyword || filter.scene;
  const available = direction ? types[direction] : allTypes;
  const total = model?.total;
  const detail = model?.days.find((d) => d.date === menu)?.total ?? total;
  const days = model?.days
    .map((g) => ({
      ...g,
      rows: g.rows.filter((row) => {
        const info = entryInfo(row);
        return (
          (!filter.scene ||
            ("itemKind" in row &&
              row.itemKind === "instant" &&
              (row.quickPreset ?? "other") === filter.scene)) &&
          (!direction || info.direction === direction) &&
          (!type || info.type === type) &&
          [
            info.title,
            row.note,
            ...row.tags,
            "channel" in row ? row.channel : labels[row.direction],
          ]
            .join(" ")
            .toLowerCase()
            .includes(keyword.trim().toLowerCase())
        );
      }),
    }))
    .filter((g) => g.rows.length);
  function renderEntry(row: ItemRecord | CashFlowRecord, trace = false) {
    const flow = "direction" in row;
    const info = entryInfo(row);
    const income = info.direction === "income" || info.base < 0;
    const Icon = income ? ArrowDownLeft : flow ? TrendingDown : ArrowUpRight;
    return (
      <motion.button
        layout={quiet ? false : "position"}
        transition={controlSpring}
        key={(flow ? "flow" : "item") + row.id}
        data-item-id={flow || trace ? undefined : row.id}
        className={"entry " + (income ? "incoming" : flow ? "outgoing" : "")}
        onClick={() => {
          show("");
          if (flow) openFlow(row.id);
          else open(row.id);
        }}
      >
        <span>
          <Icon size={18} />
        </span>
        <div>
          {flow && row.category === "recurring"
            ? (row.note ?? info.title)
            : info.title}
          <small>
            {owners.find((o) => o.id === row.ownerId)?.name} ·{" "}
            {flow
              ? labels[row.direction]
              : trace || row.potBalanceId
                ? accountLabel(row, accounts)
                : itemTypes[row.itemKind]}
            {!flow && row.occurredTime ? " · " + row.occurredTime : ""}
            {flow && row.linkedItemId ? " · 已关联" : ""}
            {row.tags.length ? " · " + row.tags.length + " 标签" : ""}
          </small>
        </div>
        <div className="entryAmount">
          <Money
            value={Math.abs(info.base)}
            sign={info.base ? (income ? "+" : "−") : undefined}
          />
          {row.currency !== baseCurrency && (
            <small>
              <Money value={info.original} currency={row.currency} />
            </small>
          )}
        </div>
      </motion.button>
    );
  }
  return (
    <div className="journal">
      <div className="paper flowSummary">
        <div className="between">
          <button aria-label="选择月份" onClick={() => panel("月份")}>
            {picked ? month : "本月"} <ChevronDown size={16} />
          </button>
          <small>
            {!picked && month + " · "}
            {baseCurrency}
          </small>
        </div>
        {total ? (
          <>
            <div className="flowTotals" aria-live="polite">
              <button className="balance" onClick={() => panel("净结余")}>
                <small>净结余</small>
                <Net value={total.netCents} />
              </button>
              <div>
                <small>总入账</small>
                <Money value={total.incomeCents} />
              </div>
              <div>
                <small>生活支出</small>
                <Money value={total.livingCents} />
              </div>
            </div>
            {total.nonLivingCents > 0 && (
              <button
                className="outgoing deduction"
                onClick={() => {
                  select("non_living_outflow");
                  pulse();
                }}
              >
                另扣非消费出账 <Money value={total.nonLivingCents} />{" "}
                <ArrowUpRight size={16} />
              </button>
            )}
          </>
        ) : (
          <em>金额合计超出范围，请调整筛选</em>
        )}
      </div>
      <div className="ledgerLinks">
        {finance && (
          <button aria-label="管理周期扣费" onClick={() => finance.open()}>
            <CalendarDays size={20} />
            周期扣费
          </button>
        )}
        <WalletLink />
        {payroll && (
          <button
            className="payLink"
            onClick={(e) => {
              e.currentTarget.focus({ preventScroll: true });
              payroll.openConfig();
            }}
          >
            <Banknote size={20} />
            {payroll.pending
              ? "继续填工资"
              : payroll.profile
                ? "工资拆解"
                : "设置工资"}
          </button>
        )}
        <TodayLink />
      </div>
      <Reminder />
      {spending ? (
        <button className="ledgerToday" onClick={() => panel("今天实际支出")}>
          今天实际支出
          <strong>
            {spending.amount < 0 ? "−" : ""}
            {currencyPrefix(baseCurrency, currencySymbol)}
            {groupedAmount(Math.abs(spending.amount), baseCurrency)}
          </strong>
          <ChevronRight size={18} />
        </button>
      ) : (
        <em>今天支出合计超出范围</em>
      )}
      <div className="between wrap ledgerTools">
        <small>仅筛明细</small>
        <button onClick={() => panel("类型")}>
          {type ? allTypes[type as keyof typeof allTypes] : "全部类型"}
          <ChevronDown size={16} />
        </button>
        {active && <button onClick={reset}>清除筛选</button>}
      </div>
      <Choice
        label="流水方向"
        style="strip modes flowFilter"
        options={[
          ["", "全部"],
          ["living", "支出"],
          ["income", "入账"],
          ["non_living_outflow", "非消费"],
        ]}
        value={direction ?? ""}
        select={select}
      />
      {days?.map((g) => (
        <section key={g.date}>
          <button className="between dayTotal" onClick={() => panel(g.date)}>
            <small>
              {g.date === today ? "今天" : g.date} · 周
              {"日一二三四五六"[new Date(g.date + "T12:00").getDay()]}
            </small>
            <small>
              当日结余 <Net value={g.total.netCents} />
            </small>
          </button>
          {g.rows.map((row) => renderEntry(row))}
        </section>
      ))}
      {days && !days.length && (
        <div className="empty">
          {active ? (
            "没有匹配的流水"
          ) : filter.owner || filter.tag ? (
            <button onClick={reset}>暂无流水 · 清除筛选</button>
          ) : (
            <button onClick={quick}>
              {picked ? month : "本月"}还没记账 · 记一笔
            </button>
          )}
        </div>
      )}
      {menu && (
        <Actions title={menu} close={() => show("")}>
          {menu === "今天实际支出" ? (
            <>
              <small>
                {today} ·{" "}
                {owners.find((o) => o.id === filter.owner)?.name ?? "全部归属"}
                {filter.tag && " · #" + filter.tag}
              </small>
              <div className="journal">
                {spending?.rows.map((row) => renderEntry(row, true))}
              </div>
              {!spending?.rows.length && <p>今天还没有生活支出</p>}
              <small>每日估算见「统计 → 总账」</small>
            </>
          ) : menu === "月份" ? (
            <Choice
              style="chips"
              label="账本月份"
              value={month}
              options={months.map((m) => [m, m])}
              select={(m) => {
                update({
                  ...filter,
                  ledger: {
                    ...filter.ledger,
                    month: m === current ? undefined : m,
                  },
                });
                show("");
              }}
            />
          ) : menu === "类型" ? (
            <Choice
              style="chips"
              label="明细类型"
              value={type ?? ""}
              options={[["", "全部类型"], ...Object.entries(available)]}
              select={(v) => {
                update({
                  ...filter,
                  scene: "",
                  ledger: { ...filter.ledger, type: v },
                });
                show("");
              }}
            />
          ) : (
            detail && (
              <>
                <p>每日估算见「统计 → 总账」</p>
                <p>净结余 = 入账 − 生活支出 − 非消费出账</p>
                <div className="between">
                  入账 <Money value={detail.incomeCents} />
                </div>
                <div className="between">
                  生活支出 <Money value={detail.livingCents} />
                </div>
                <div className="between">
                  非消费出账 <Money value={detail.nonLivingCents} />
                </div>
                <div className="between">
                  净结余 <Net value={detail.netCents} />
                </div>
              </>
            )
          )}
        </Actions>
      )}
    </div>
  );
}
