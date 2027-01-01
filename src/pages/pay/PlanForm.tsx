import { AccountPicker, usePayment } from "../../components/AccountPicker";
import { Finance } from "./Today";
import { usePresence } from "motion/react";
import {
  useContext,
  useLayoutEffect,
  useMemo,
  useEffectEvent,
  useState,
} from "react";
import { ArrowLeft } from "lucide-react";
import { Layer } from "../../components/Layer";
import { Money } from "../../components/Parts";
import { chargeSchema, dueDate } from "../../domain/recurring";
import { currencies, formatCurrency } from "../../domain/currency";
import { normalizeTags } from "../../domain/model";
import { parseAmount } from "../../services/shareText";
import { nominalIndex } from "../../domain/chargeDates";
import { plusDays } from "../../domain/civil";
import {
  nextPeriod,
  quote,
  backfillRule,
  priceDates,
  pricePeriod,
  reprice,
  type Rule,
  type Charge,
} from "./tickets";
import type { Snapshot } from "../Home";
const units = {
  week: "每周",
  month: "每月",
  double: "每两月",
  quarter: "每季",
  halfYear: "每半年",
  year: "每年",
  days: "自定义天数",
};
export function PlanForm({
  data,
  today,
  initial,
  history,
  seed,
  managed = false,
  save,
  onDelete,
  close,
  busy,
  error,
}: {
  data: Snapshot;
  today: string;
  initial?: Rule;
  history: Charge[];
  seed: string;
  managed?: boolean;
  save: (r: Rule, from?: string) => Promise<void>;
  onDelete?: () => void;
  close: () => void;
  busy: boolean;
  error: string;
}) {
  const finance = useContext(Finance);
  const [id] = useState(() => initial?.id ?? crypto.randomUUID());
  // The menu exits after a successful write, before the live snapshot
  // necessarily contains the new ticket. Keep the draft underneath until
  // that exact ID can be displayed. Failed writes leave the menu mounted.
  const [present, remove] = usePresence();
  const [viewAfterSave, setViewAfterSave] = useState(false);
  const handoff = !present && viewAfterSave && !error;
  const ready = handoff && finance?.data.charges.some((r) => r.id === id);
  const openSaved = useEffectEvent(() => finance?.open(id));
  const finishExit = useEffectEvent(() => remove?.());
  useLayoutEffect(() => {
    if (present) return;
    if (!handoff) {
      finishExit();
      return;
    }
    // A concurrent deletion must not leave an inert form over Home.
    if (!ready) {
      const fallback = window.setTimeout(finishExit, 3000);
      return () => window.clearTimeout(fallback);
    }
    openSaved();
    // Cover the incoming Layer's 280ms slide even on a slow refresh.
    const cover = window.setTimeout(finishExit, 280);
    return () => window.clearTimeout(cover);
  }, [present, handoff, ready]);
  const [name, setName] = useState(initial?.name ?? seed);
  const [currency, setCurrency] = useState(
    initial?.currency ?? data.settings.baseCurrency,
  );
  const [slot, setSlot] = useState<string | null | undefined>(
    initial ? (initial.potBalanceId ?? null) : undefined,
  );
  const potBalanceId = usePayment(currency, slot);
  const [draftPrice, amount] = useState<string>();

  const [picked, pick] = useState<string[]>([]);
  const [page, showPage] = useState(0);
  const [percent, setPercent] = useState(
    String((initial?.shareBps ?? 10000) / 100),
  );
  const [unit, cycle] = useState<keyof typeof units>(
    initial?.unit === "month" && initial.step === 2
      ? "double"
      : (initial?.unit ?? "month"),
  );
  const [days, setDays] = useState(String(initial?.step ?? 30));
  const [first, date] = useState(initial?.firstDue ?? "");
  const [end, until] = useState(initial?.endInclusive ?? "");
  const [remind, setRemind] = useState(initial ? (initial.remindDays ?? 0) : 2);
  const [auto, enable] = useState(initial?.autoPost ?? false);
  const [owner, assign] = useState(initial?.ownerId ?? "self");
  const [category, choose] = useState(initial?.categoryId ?? "");
  const [tags, tag] = useState(initial?.tags?.join(" ") ?? "");
  const [submitted, validate] = useState(false);
  const [discard, confirm] = useState(false);
  const [dirty, touch] = useState(false);
  function back() {
    if (!busy) {
      if (discard) confirm(false);
      else if (dirty) confirm(true);
      else close();
    }
  }
  const datesForPrice = useMemo(
    () => (initial ? priceDates(initial, history, today) : []),
    [initial, history, today],
  );
  const [from, setEffective] = useState(
    () => datesForPrice.find((d) => d >= today) ?? datesForPrice[0] ?? "",
  );
  const originalPrice =
    initial?.prices?.filter((p) => p.from <= from).at(-1)?.amountMinor ??
    initial?.amountMinor;
  const value =
    draftPrice ??
    (originalPrice !== undefined
      ? formatCurrency(originalPrice, currency)
      : "");
  const minor = parseAmount(value, currency);
  const changed = !!initial && !!minor && minor !== originalPrice;
  const result = chargeSchema.safeParse({
    ...initial,
    id,
    name: name.trim(),
    currency,
    potBalanceId,
    ownerId: owner,
    categoryId: category || undefined,
    tags: normalizeTags(tags.split(/\s+/)),
    amountMinor: initial?.amountMinor ?? minor,
    firstDue: first,
    endInclusive: end || undefined,
    unit: unit === "double" ? "month" : unit,
    step:
      unit === "days" ? Number(days) : unit === "double" ? 2 : initial?.step,
    autoPost: auto,
    shareBps: parseAmount(percent, "CNY"),
    active: initial?.active ?? true,
    skip: initial?.skip ?? [],
    remindDays: remind || undefined,
  });
  let rule = result.data;
  let past = 0;
  const staleHistory = picked.some((d) => d >= today);
  if (rule && !initial && first < today) {
    const through = end && end < today ? end : plusDays(today, -1);
    past = (nominalIndex(rule, through) ?? -1) + 1;
    rule = backfillRule(rule, today, staleHistory ? [] : picked);
  }
  const selectedPeriod =
    rule && minor ? pricePeriod(rule, from, minor, history) : undefined;
  if (changed && rule && selectedPeriod)
    rule = reprice(rule, from, selectedPeriod.amountMinor);
  const start = Math.max(0, past - 12 * (page + 1));
  const pastDates = rule
    ? Array.from({ length: Math.max(0, past - 12 * page - start) }, (_, i) =>
        dueDate(rule!, start + i),
      ).reverse()
    : [];
  function resetHistory() {
    pick([]);
    showPage(0);
  }
  const next = rule && nextPeriod(rule, today, history);
  const preview = initial && datesForPrice.length ? selectedPeriod : next;
  const converted = rule && preview && quote(data, rule, preview);
  const remindFrom =
    next && remind > 0 && next.date > today
      ? plusDays(next.date, -remind)
      : undefined;
  const dates: string[] = [];
  if (rule)
    try {
      for (let i = 0; i < 3; i++) {
        const d = dueDate(rule, i);
        if (rule.endInclusive && d > rule.endInclusive) break;
        dates.push(d);
      }
    } catch {
      dates.length = 0;
    }
  const invalid = staleHistory
    ? "日期已变，请重新选择首扣日"
    : !name.trim()
      ? "请填写名称"
      : changed && !selectedPeriod
        ? "请选择未结的名义扣费日"
        : !minor
          ? "请填写正金额，日元只记整数"
          : !first
            ? "请选择首扣日"
            : end && end < first
              ? "结束日不能早于首扣日"
              : (parseAmount(percent, "CNY") ?? Infinity) > 10000
                ? "承担比例须为 0 至 100"
                : !rule || !dates.length
                  ? "请检查周期与日期范围"
                  : !initial && !next
                    ? "没有可记录的期次，请调整日期"
                    : "";
  return (
    <Layer label="编辑扣费计划" detail slide blocked={busy} close={back}>
      <form
        className="payPage chargeForm"
        data-handoff={handoff || undefined}
        onChange={() => touch(true)}
        onSubmit={(e) => {
          e.preventDefault();
          validate(true);
          if (!rule || invalid || busy) return;
          const view =
            (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") ===
            "view";
          setViewAfterSave(view);
          void save(rule, changed ? from : undefined);
        }}
      >
        <header>
          <button type="button" aria-label="返回" onClick={back}>
            <ArrowLeft />
          </button>
          <h2>{initial ? "编辑计划" : "新增计划"}</h2>
        </header>
        <label>
          计划名称
          <input
            value={name}
            placeholder="例如 房租"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <div className="amountPair">
          <label>
            原币金额
            <input
              inputMode="decimal"
              placeholder="0.00"
              disabled={!!initial && !datesForPrice.length}
              value={value}
              onChange={(e) => amount(e.target.value)}
            />
          </label>
          <label>
            币种
            <select
              value={currency}
              disabled={!!initial}
              onChange={(e) => {
                setSlot(undefined);
                setCurrency(e.target.value as Rule["currency"]);
              }}
            >
              {currencies.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
        </div>
        <label>
          本人承担（%）
          <input
            inputMode="decimal"
            value={percent}
            onChange={(e) => setPercent(e.target.value)}
          />
        </label>
        {converted && (
          <div className="planShare">
            {initial && preview && preview.date + " 起，"}我付{" "}
            <Money value={converted.mine} /> · 约{" "}
            <Money value={converted.daily} daily />
          </div>
        )}
        {initial && datesForPrice.length > 0 && (
          <>
            <label>
              改价生效期
              <select
                aria-label="改价生效期"
                value={datesForPrice.includes(from) ? from : "custom"}
                onChange={(e) =>
                  setEffective(
                    e.target.value === "custom" ? "" : e.target.value,
                  )
                }
              >
                {datesForPrice.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
                <option value="custom">其他扣费日</option>
              </select>
            </label>
            {!datesForPrice.includes(from) && (
              <label>
                指定扣费日
                <input
                  type="date"
                  value={from}
                  onChange={(e) => setEffective(e.target.value)}
                />
              </label>
            )}
            <small>
              新价格从所选期起替代后续价格，之前的待核金额与已入账锁汇不变。
            </small>
          </>
        )}
        <label>
          周期
          <select
            disabled={!!initial}
            value={unit}
            onChange={(e) => (
              resetHistory(),
              cycle(e.target.value as keyof typeof units)
            )}
          >
            {Object.entries(units).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {unit === "days" && (
          <label>
            间隔天数
            <input
              disabled={!!initial}
              inputMode="numeric"
              value={days}
              onChange={(e) => (resetHistory(), setDays(e.target.value))}
            />
          </label>
        )}
        <label>
          首扣日
          <input
            disabled={!!initial}
            type="date"
            value={first}
            onChange={(e) => (resetHistory(), date(e.target.value))}
          />
        </label>
        <label>
          结束日（含当天，可选）
          <input
            type="date"
            value={end}
            onChange={(e) => (resetHistory(), until(e.target.value))}
          />
        </label>
        {dates.length > 0 && (
          <small>
            {dates.join(" → ")}{" "}
            {unit !== "days" && unit !== "week" && "短月取月末。"}
          </small>
        )}
        {past > 0 && (
          <fieldset>
            <legend>
              历史未记 {past} 期 · 已选 {picked.length} 期
            </legend>
            <small>
              默认不补记。保存时仅补记勾选的历史期次，缺汇率的留待确认。
            </small>
            {pastDates.map((d) => (
              <label key={d} className="payLine">
                补记 {d}
                <input
                  type="checkbox"
                  checked={picked.includes(d)}
                  onChange={(e) =>
                    pick(
                      e.target.checked
                        ? [...picked, d]
                        : picked.filter((v) => v !== d),
                    )
                  }
                />
              </label>
            ))}
            {start > 0 && (
              <button
                type="button"
                className="soft"
                onClick={() => showPage(page + 1)}
              >
                更早
              </button>
            )}
            {page > 0 && (
              <button
                type="button"
                className="soft"
                onClick={() => showPage(page - 1)}
              >
                更近
              </button>
            )}
          </fieldset>
        )}
        <label>
          归属
          <select
            disabled={!!initial}
            value={owner}
            onChange={(e) => assign(e.target.value)}
          >
            {data.owners.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          分类
          <select value={category} onChange={(e) => choose(e.target.value)}>
            <option value="">未分类</option>
            {data.categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          标签
          <input
            placeholder="空格分隔"
            value={tags}
            onChange={(e) => tag(e.target.value)}
          />
        </label>
        <label>
          提前提醒
          <select
            value={remind}
            onChange={(e) => setRemind(Number(e.target.value))}
          >
            {[0, 1, 2, 3].map((d) => (
              <option key={d} value={d}>
                {d ? d + " 天" : "关闭"}
              </option>
            ))}
          </select>
        </label>
        {remindFrom && (
          <small>
            账本提醒 · {remindFrom <= today ? "今天" : remindFrom}起
          </small>
        )}
        <label className="payLine">
          到期自动记账
          <input
            type="checkbox"
            checked={auto}
            onChange={(e) => enable(e.target.checked)}
          />
        </label>
        <AccountPicker
          currency={currency}
          value={potBalanceId}
          select={(id) => {
            touch(true);
            setSlot(id ?? null);
          }}
        />
        <section className="paySection">
          {preview && (
            <>
              {preview.date} · {auto ? "自动记账" : "手动确认"}
              {!converted
                ? " · 缺汇率，届时需手动确认"
                : currency !== data.settings.baseCurrency && (
                    <small>{converted.source}</small>
                  )}
            </>
          )}
          <small>
            {changed && selectedPeriod && (
              <>
                从 {from} 起每期 <Money currency={currency} value={minor} />。
                <br />
              </>
            )}
            仅记录，不会向商家付款。
            {initial ? "分摊和自动记账设置适用于所有未结期。" : ""}
          </small>
        </section>
        {((submitted && invalid) || error) && (
          <em role="alert">{invalid || error}</em>
        )}
        <button type="submit" className="primary" disabled={busy}>
          {busy ? "保存中…" : "保存计划"}
        </button>
        {!managed && finance && (
          <button type="submit" className="soft" value="view" disabled={busy}>
            保存并查看计划
          </button>
        )}
        {initial && onDelete && (
          <button
            type="button"
            className="danger planFormDelete"
            disabled={busy}
            onClick={onDelete}
          >
            删除此计划
          </button>
        )}
      </form>
      {discard && (
        <Layer label="放弃更改" close={() => confirm(false)}>
          <div className="stack">
            <h2>放弃本次填写？</h2>
            <button className="primary" onClick={() => confirm(false)}>
              继续填写
            </button>
            <button className="soft" onClick={close}>
              放弃更改
            </button>
          </div>
        </Layer>
      )}
    </Layer>
  );
}
