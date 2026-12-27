import { useState } from "react";
import { ArrowLeft } from "lucide-react";
import { Layer } from "../../components/Layer";
import { Money } from "../../components/Parts";
import { chargeSchema, dueDate } from "../../domain/recurring";
import { currencies, formatCurrency } from "../../domain/currency";
import { normalizeTags } from "../../domain/model";
import { parseAmount } from "../../services/shareText";
import { nextPeriod, quote, type Rule, type Charge } from "./tickets";
import type { Snapshot } from "../Home";
import { EyeButton } from "./Privacy";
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
  save,
  close,
  busy,
  error,
}: {
  data: Snapshot;
  today: string;
  initial?: Rule;
  history: Charge[];
  seed: string;
  save: (r: Rule) => void;
  close: () => void;
  busy: boolean;
  error: string;
}) {
  const [id] = useState(() => initial?.id ?? crypto.randomUUID());
  const [name, setName] = useState(initial?.name ?? seed);
  const [currency, setCurrency] = useState(
    initial?.currency ?? data.settings.baseCurrency,
  );
  const [value, amount] = useState(
    initial ? formatCurrency(initial.amountMinor, currency) : "",
  );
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
  const result = chargeSchema.safeParse({
    ...initial,
    id,
    name: name.trim(),
    currency,
    ownerId: owner,
    categoryId: category || undefined,
    tags: normalizeTags(tags.split(/\s+/)),
    amountMinor: parseAmount(value, currency),
    firstDue: first,
    endInclusive: end || undefined,
    unit: unit === "double" ? "month" : unit,
    step:
      unit === "days" ? Number(days) : unit === "double" ? 2 : initial?.step,
    autoPost: auto,
    shareBps: parseAmount(percent, "CNY"),
    active: initial?.active ?? true,
    skip: initial?.skip ?? [],
    pauses: initial
      ? initial.pauses
      : first && first < today
        ? [{ from: first, until: today }]
        : undefined,
    remindDays: remind || undefined,
  });
  const rule = result.data;
  const next = rule && nextPeriod(rule, today, history);
  const converted = rule && next && quote(data, rule, next);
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
  const invalid = !name.trim()
    ? "请填写名称"
    : !parseAmount(value, currency)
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
        onChange={() => touch(true)}
        onSubmit={(e) => {
          e.preventDefault();
          validate(true);
          if (rule && !invalid) save(rule);
        }}
      >
        <header>
          <button type="button" aria-label="返回" onClick={back}>
            <ArrowLeft />
          </button>
          <h2>{initial ? "编辑计划" : "新增计划"}</h2>
          <EyeButton />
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
              disabled={!!initial?.prices?.length}
              value={value}
              onChange={(e) => amount(e.target.value)}
            />
          </label>
          <label>
            币种
            <select
              value={currency}
              disabled={!!initial}
              onChange={(e) => setCurrency(e.target.value as Rule["currency"])}
            >
              {currencies.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
        </div>
        <label>
          周期
          <select
            disabled={!!initial}
            value={unit}
            onChange={(e) => cycle(e.target.value as keyof typeof units)}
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
              onChange={(e) => setDays(e.target.value)}
            />
          </label>
        )}
        <label>
          首扣日
          <input
            disabled={!!initial}
            type="date"
            value={first}
            onChange={(e) => date(e.target.value)}
          />
        </label>
        <label>
          结束日（含当天，可选）
          <input
            type="date"
            value={end}
            onChange={(e) => until(e.target.value)}
          />
        </label>
        {dates.length > 0 && (
          <small>
            {dates.join(" → ")}
            <br />
            短月取月末。
            {!initial && first < today ? "今天以前的期次不补记。" : ""}
          </small>
        )}
        <label>
          本人承担（%）
          <input
            inputMode="decimal"
            value={percent}
            onChange={(e) => setPercent(e.target.value)}
          />
        </label>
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
        <label className="payLine">
          到期自动记账
          <input
            type="checkbox"
            checked={auto}
            onChange={(e) => enable(e.target.checked)}
          />
        </label>
        <section className="paySection">
          {next && (
            <>
              {next.date} · {auto ? "自动记账" : "手动确认"}
              <br />
              {converted ? (
                <>
                  我付 <Money value={converted.mine} /> · 约{" "}
                  <Money value={converted.daily} daily />
                  <small>{converted.source}</small>
                </>
              ) : (
                "缺汇率，届时需手动确认"
              )}
            </>
          )}
          <small>
            仅记录，不会向商家付款。
            {initial
              ? "更改适用于所有未结期，含逾期待核。已入账金额不变。"
              : ""}
          </small>
        </section>
        {((submitted && invalid) || error) && (
          <em role="alert">{invalid || error}</em>
        )}
        <button type="submit" className="primary" disabled={busy}>
          {busy ? "保存中…" : "保存计划"}
        </button>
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
