import { useRef, useState } from "react";
import { ArrowLeft, Plus } from "lucide-react";
import { Layer } from "../components/Layer";
import { AccountPicker } from "../components/AccountPicker";
import { Rate, Unit, useQuote } from "../components/Exchange";
import {
  appendEvent,
  BurnPoolPreview,
  money,
  newest,
  type PoolEvent,
} from "../components/BurnPoolCard";
import { library } from "../data/library";
import { UnavailableBalance } from "../data/wallet";
import { burnPoolSchema, type BurnPool } from "../domain/burnPool";
import { pulse } from "../services/haptics";
import type { Snapshot } from "./Home";
import {
  clearPoolDrafts,
  draftKey,
  poolInput,
  proposedEvent,
  startPoolDraft,
  withoutEvent,
  type PoolDraft,
  type Action,
} from "./poolDraft";
import "./pool.css";

type Edit = { pool: BurnPool; action: Action; row?: PoolEvent };
type Props = {
  data: Snapshot;
  today: string;
  id: string | null;
  owner: string;
  category: string;
  drafts: Map<string, PoolDraft>;
  close: () => void;
  created: (id: string) => void;
  ordinary: () => void;
};
function initial({ data, today, owner, category }: Props): Edit {
  const currency = data.settings.baseCurrency;
  return {
    action: "create",
    pool: {
      id: crypto.randomUUID(),
      name: "",
      ownerId: owner || "self",
      categoryId: category || "other",
      startDate: today,
      status: "active",
      currency,
      baseCurrency: currency,
      topUps: [],
      checkpoints: [],
    },
  };
}
function emptyPool(pool: BurnPool) {
  return !pool.topUps.length && !pool.checkpoints.length;
}
function rowLabel(row: PoolEvent, pool: BurnPool, data: Snapshot) {
  if (!("amount" in row)) return "盘点 " + money(row.balance, pool.currency);
  const slot = data.slots?.find(
    (s) => s.potId === row.potId && s.currency === row.currency,
  );
  return (
    "充值 " +
    money(row.amount, row.currency) +
    " · " +
    (slot?.path ?? (row.potId ? "原付款账户" : "未关联账户"))
  );
}

export function PoolLayer(props: Props) {
  const { data, id, today, close, created, drafts } = props;
  const pool = data.pools?.find((p) => p.id === id);
  const [edit, setEdit] = useState<Edit | undefined>(() =>
    id === null ? initial(props) : undefined,
  );
  const [undo, remember] = useState<{ before: BurnPool; after: BurnPool }>();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, report] = useState("");
  function change(next?: Edit) {
    if (lock.current) return;
    report("");
    setEdit(next);
    pulse();
  }
  function back() {
    if (lock.current) return;
    if (edit && id !== null) change();
    else close();
  }
  async function write(
    next: BurnPool | undefined,
    expected?: BurnPool,
    reversing = false,
  ) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    report("");
    try {
      if (!next) {
        if (!expected || !emptyPool(expected)) throw Error("额度池已变化");
        await library.removePool(expected);
        clearPoolDrafts(drafts, expected.id);
        close();
      } else {
        const saved = await library.savePool(next, expected);
        if (!saved) throw Error();
        if (edit) drafts.delete(draftKey(edit));
        remember(
          expected && !reversing
            ? { before: expected, after: saved }
            : undefined,
        );
        setEdit(undefined);
        if (!expected) created(saved.id);
      }
      pulse("Success");
    } catch (e) {
      report(
        e instanceof UnavailableBalance
          ? "账户余额不足或不可用，请重新选择"
          : e instanceof Error && e.message.includes("已变化")
            ? "记录已变化，未保存。请返回后重新核对"
            : "未保存，请核对金额和账户后重试",
      );
      pulse("Warning");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  if (edit)
    return (
      <PoolForm
        key={draftKey(edit)}
        {...{ edit, data, today, busy, error, back, drafts, write }}
        clearError={() => report("")}
        ordinary={props.ordinary}
      />
    );
  return (
    <Layer label="额度池详情" detail slide close={back} blocked={busy}>
      <div className="poolPage stack">
        <header>
          <button aria-label="返回" onClick={back}>
            <ArrowLeft />
          </button>
          <h2>{pool?.name ?? "额度池已移除"}</h2>
          {pool && (
            <button
              disabled={busy}
              onClick={() => change({ pool, action: "edit" })}
            >
              编辑
            </button>
          )}
        </header>
        {pool && (
          <>
            <small>
              {data.categories.find((c) => c.id === pool.categoryId)?.name} ·{" "}
              {data.owners.find((o) => o.id === pool.ownerId)?.name} ·{" "}
              {pool.currency}
            </small>
            <BurnPoolPreview pool={pool} today={today} />
            <div className="poolActions">
              <button
                className="primary"
                disabled={busy}
                onClick={() => change({ pool, action: "top" })}
              >
                <Plus size={18} />
                记一笔充值
              </button>
              <button
                className="soft"
                disabled={busy}
                onClick={() => change({ pool, action: "check" })}
              >
                校准当前余额
              </button>
            </div>
            {undo && (
              <div className="between" role="status">
                已保存
                <button
                  disabled={busy}
                  onClick={() => write(undo.before, undo.after, true)}
                >
                  撤销
                </button>
              </div>
            )}
            {error && <em role="alert">{error}</em>}
            <small>
              充值记录现金支出，校准只更新余额。预计天数优先按近期日均计算。
            </small>
            <h3>充值与盘点</h3>
            {[...pool.topUps, ...pool.checkpoints].sort(newest).map((row) => (
              <button
                key={row.id}
                disabled={busy}
                className="poolRow"
                onClick={() =>
                  change({
                    pool,
                    action: "amount" in row ? "top" : "check",
                    row,
                  })
                }
              >
                <small>{row.date}</small>
                {rowLabel(row, pool, data)}
              </button>
            ))}
            <small>
              {pool.startDate} · 期初{" "}
              {money(pool.opening?.balance ?? 0, pool.currency)}
            </small>
          </>
        )}
      </div>
    </Layer>
  );
}

type FormProps = Pick<Props, "today" | "data" | "drafts" | "ordinary"> & {
  edit: Edit;
  busy: boolean;
  error: string;
  clearError: () => void;
  back: () => void;
  write: (next: BurnPool | undefined, expected?: BurnPool) => Promise<void>;
};
function PoolForm({
  edit,
  busy,
  error,
  clearError,
  today,
  data,
  back,
  drafts,
  write,
  ordinary,
}: FormProps) {
  const { action, pool, row } = edit;
  const key = draftKey(edit);
  const [resumed, setResumed] = useState(() => drafts.has(key));
  const [d, set] = useState(
    () => drafts.get(key) ?? startPoolDraft(pool, today, row),
  );
  const [confirm, ask] = useState(false);
  const creating = action === "create",
    meta = creating || action === "edit",
    top = action === "top";
  const label = creating
    ? "新建储值额度池"
    : meta
      ? "编辑额度池"
      : row
        ? top
          ? "编辑充值"
          : "编辑盘点"
        : top
          ? "记一笔充值"
          : "校准当前余额";
  function update(patch: Partial<PoolDraft>) {
    const next = { ...d, ...patch };
    set(next);
    drafts.set(key, next);
  }
  const base = pool.baseCurrency;
  const locked = row?.date === d.date ? row.lockedRate : undefined;
  const reference = useQuote(
    d.currency,
    base,
    d.date,
    action !== "edit" && !locked,
  );
  const rate =
    d.currency === base ? "1" : (d.manual ?? locked ?? reference?.rate);
  const input = poolInput(d, base, rate);
  const slot = data.slots?.find(
    (s) => s.currency === d.currency && s.potId === d.potId,
  );
  const original = row && "amount" in row ? row : undefined;
  const refund =
    original?.potId && original.potId === slot?.potId ? original.amount : 0;
  const after =
    slot && input ? slot.balanceCents + refund - input.balance : undefined;
  const invalidPayment =
    top &&
    !!d.potId &&
    (!slot ||
      after === undefined ||
      !Number.isSafeInteger(after) ||
      (slot.account.type !== "credit" && after < 0));
  const before = row ? withoutEvent(pool, row.id) : pool;
  const candidate =
    !meta && input
      ? proposedEvent(pool, action, d, input, row, slot?.account.id)
      : undefined;
  const identity = {
    name: d.name.trim(),
    ownerId: d.ownerId,
    categoryId: d.categoryId,
  };
  const next = meta
    ? {
        ...pool,
        ...identity,
        ...(creating
          ? { currency: d.currency, startDate: d.date, opening: input }
          : {}),
      }
    : candidate && appendEvent(before, candidate);
  const valid =
    next &&
    (!creating || !d.value || input) &&
    (action === "edit" || d.date <= today) &&
    data.owners.some((o) => o.id === next.ownerId) &&
    data.categories.some((c) => c.id === next.categoryId) &&
    !invalidPayment &&
    burnPoolSchema.safeParse(next).success;
  function cancel() {
    if (busy) return;
    clearError();
    if (confirm) ask(false);
    else back();
  }
  if (confirm) {
    const target = original ? "充值" : row ? "盘点" : "额度池";
    const operation = row ? "撤销" + target : "删除额度池";
    const source =
      original &&
      data.slots?.find(
        (s) => s.potId === original.potId && s.currency === original.currency,
      );
    return (
      <Layer label={operation} close={cancel} blocked={busy}>
        <div className="handle" />
        <div className="stack poolConfirm">
          <h2>{operation}？</h2>
          <strong>{pool.name}</strong>
          {row ? (
            <>
              <small>
                {row.date} ·{" "}
                {money(
                  "amount" in row ? row.amount : row.balance,
                  pool.currency,
                )}
              </small>
              {original ? (
                <p>
                  保留额度池，撤销这笔支出并重算池余额。
                  {original.potId
                    ? `退回原付款口袋「${source?.path ?? "名称不可用"}」，余额增加 ${money(original.amount, original.currency)}。`
                    : "未关联账户，钱包余额不变。"}
                </p>
              ) : (
                <p>保留额度池，仅重算余额与预测，不影响现金流水和钱包余额。</p>
              )}
            </>
          ) : (
            <p>
              这个池没有充值或盘点记录。删除后将清除本池及其草稿，不影响其他池和现金流水。
            </p>
          )}
          {error && <em role="alert">{error}</em>}
          <div className="poolActions">
            <button className="soft" disabled={busy} onClick={cancel}>
              保留{target}
            </button>
            <button
              className="danger"
              disabled={busy}
              onClick={() => write(row ? before : undefined, pool)}
            >
              {operation}
            </button>
          </div>
        </div>
      </Layer>
    );
  }
  return (
    <Layer label={label} close={cancel} blocked={busy}>
      <div className="handle" />
      <header>
        <h2>{label}</h2>
        <button disabled={busy} onClick={cancel}>
          返回
        </button>
      </header>
      <fieldset disabled={busy} className="body stack poolForm">
        {resumed && <small>已续填上次未保存的草稿</small>}
        {creating && (
          <button className="soft" onClick={ordinary}>
            消耗品
          </button>
        )}
        {meta && (
          <>
            <label>
              额度池名称
              <input
                value={d.name}
                placeholder="地铁卡、API 额度、话费"
                onChange={(e) => update({ name: e.target.value })}
              />
            </label>
            {creating && (
              <Unit
                label="池币种"
                currency={d.currency}
                full
                select={(currency) => update({ currency, manual: undefined })}
              />
            )}
            <div className="poolActions">
              <label>
                分类
                <select
                  value={d.categoryId}
                  onChange={(e) => update({ categoryId: e.target.value })}
                >
                  {data.categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                归属
                <select
                  value={d.ownerId}
                  onChange={(e) => update({ ownerId: e.target.value })}
                >
                  {data.owners.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </>
        )}
        {action !== "edit" && (
          <>
            <label>
              {creating ? "期初日期" : top ? "充值日期" : "盘点日期"}
              <input
                type="date"
                max={today}
                min={creating ? undefined : pool.startDate}
                value={d.date}
                onChange={(e) =>
                  update({ date: e.target.value, manual: undefined })
                }
              />
            </label>
            <label>
              {creating ? "期初余额" : top ? "充值金额" : "当前余额"} ·{" "}
              {d.currency}
              <input
                inputMode="decimal"
                placeholder="0"
                value={d.value}
                onChange={(e) => update({ value: e.target.value })}
              />
            </label>
            {creating && (
              <small>期初余额不扣账户。要记录首笔扣款，请建池后再充值。</small>
            )}
            <Rate
              currency={d.currency}
              base={base}
              amount={input?.balance}
              reference={reference}
              manual={d.manual}
              locked={locked}
              apply={(manual) => update({ manual })}
            />
            {!creating && d.date < pool.startDate && (
              <em>日期不能早于期初 {pool.startDate}</em>
            )}
            {top && (
              <>
                <AccountPicker
                  pot
                  currency={d.currency}
                  value={d.potId}
                  select={(potId) => update({ potId })}
                />
                {original?.potId && (
                  <small>先冲回原记录 · {rowLabel(original, pool, data)}</small>
                )}
                {invalidPayment && input ? (
                  <em role="alert">余额不足或账户不可用，请重选或取消关联</em>
                ) : (
                  <small>
                    {after === undefined
                      ? "不扣账户余额"
                      : "扣后余额 " + money(after, d.currency)}{" "}
                    · 仅本地记账
                  </small>
                )}
              </>
            )}
            {candidate && (
              <BurnPoolPreview pool={before} draft={candidate} today={today} />
            )}
          </>
        )}
        {error && <em role="alert">{error}</em>}
        <button
          className="primary"
          disabled={!valid}
          onClick={() => write(next, creating ? undefined : pool)}
        >
          {creating
            ? "创建额度池"
            : meta
              ? "保存修改"
              : top
                ? "保存充值"
                : "保存盘点"}
        </button>
        {drafts.has(key) && (
          <button
            onClick={() => {
              clearError();
              setResumed(false);
              drafts.delete(key);
              set(startPoolDraft(pool, today, row));
            }}
          >
            清空草稿
          </button>
        )}
        {action === "edit" && !emptyPool(pool) && (
          <small>
            有充值或盘点记录，无法删除额度池。返回详情，在「充值与盘点」中逐笔撤销。
          </small>
        )}
        {(row || (action === "edit" && emptyPool(pool))) && (
          <button
            className="poolRemove"
            onClick={() => {
              clearError();
              ask(true);
            }}
          >
            {row ? "撤销这笔记录" : "删除空池"}
          </button>
        )}
      </fieldset>
    </Layer>
  );
}
