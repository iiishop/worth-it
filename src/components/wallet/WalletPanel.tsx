import { computeDailyPassiveInterest } from "../../domain/accounts";
import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type {
  AccountRecord,
  PotRecord,
  PotBalanceRecord,
} from "../../domain/accountModel";
import { currencies, currency, formatCurrency } from "../../domain/currency";
import { library as db } from "../../data/library";
import {
  checkedWalletWrite,
  changeCard,
  changePot,
  removePot,
  setRate,
} from "../../data/walletManage";
import type { WalletData } from "../../pages/WalletPage";
import { Sheet } from "../Exchange";
import { pulse } from "../../services/haptics";
import { kinds } from "./Wallet";

export type Panel =
  | { kind: "管理账户" | "添加账户" }
  | { kind: "编辑账户" | "归档账户"; card: AccountRecord }
  | { kind: "新增口袋"; accountId: string }
  | { kind: "管理口袋" | "删除口袋" | "添加币种"; pot: PotRecord }
  | { kind: "独立年化"; slot: PotBalanceRecord };

function units(raw: string, whole = false) {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(raw.trim());
  if (!match || (whole && match[3]))
    throw Error(whole ? "日元请填整数" : "请填写数字，最多两位小数");
  const n = Number(
    match[1] + match[2] + (whole ? "" : (match[3] ?? "").padEnd(2, "0")),
  );
  if (!Number.isSafeInteger(n)) throw Error("数额过大");
  return n;
}
function bps(raw: string) {
  const n = units(raw);
  if (n < 0) throw Error("年化不能为负");
  return n;
}
const modes = {
  none: "不计息",
  daily_compound: "每日复利",
  monthly_simple: "每月单利",
};
export function WalletPanel({
  panel,
  data,
  show,
  created,
}: {
  panel: Panel;
  data: WalletData;
  show: (next?: Panel) => void;
  created: (id: string) => void;
}) {
  const { kind } = panel;
  const pending = useRef(false);
  const live = useRef(false);
  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const [message, notify] = useState("");
  const card = "card" in panel ? panel.card : undefined;
  const pot = "pot" in panel ? panel.pot : undefined;
  const slot = "slot" in panel ? panel.slot : undefined;
  const parent = slot ? data.pots.find((p) => p.id === slot.potId) : pot;
  const [type, choose] = useState<AccountRecord["type"]>(card?.type ?? "debit");
  const [mode, modeChange] = useState<PotRecord["interestMode"]>(
    pot?.interestMode ?? "daily_compound",
  );
  const [rate, setInputRate] = useState(
    slot?.apyBpsOverride === undefined
      ? ""
      : formatCurrency(slot.apyBpsOverride, "CNY"),
  );
  function forecast() {
    if (!slot || !parent) return;
    try {
      const override = rate.trim() ? bps(rate) : undefined;
      const next = computeDailyPassiveInterest(
        data.accounts,
        data.pots,
        data.balances.map((b) =>
          b.id === slot.id ? { ...b, apyBpsOverride: override } : b,
        ),
        data.rates,
        data.base,
      );
      const sum = next.accounts.get(parent.accountId);
      if (!sum) return;
      return (
        <output>
          此卡今日预计利息 · {sum.total === null ? "缺汇率，已知 " : ""}
          {data.base} {formatCurrency(sum.known, data.base)}
        </output>
      );
    } catch {
      return <small>请核对年化数值</small>;
    }
  }
  const [name, rename] = useState(card?.name ?? pot?.name ?? "");
  const active = data.accounts.filter((a) => !a.archived);
  const options = currencies.filter(
    (c) =>
      kind !== "添加币种" ||
      !data.balances.some((b) => b.potId === pot?.id && b.currency === c),
  );
  const [iso, pick] = useState(
    options.includes(data.base) ? data.base : options[0],
  );
  const [initial, input] = useState("");
  const credit =
    kind === "添加账户"
      ? type === "credit"
      : data.accounts.find(
          (a) =>
            a.id ===
            (panel.kind === "新增口袋" ? panel.accountId : pot?.accountId),
        )?.type === "credit";
  function close() {
    if (!pending.current) show();
  }
  async function run(write: () => Promise<unknown>, stay = false) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    fail("");
    notify("");
    try {
      await write();
      if (!live.current) return;
      pulse("Success");
      if (stay) notify("已保存");
      else show();
    } catch (e) {
      fail(
        e instanceof Error && e.name === "Error"
          ? e.message
          : "未保存，请核对名称、尾号、余额或重复币种",
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    const field = (key: string) => String(f.get(key) ?? "").trim();
    const balance = () => {
      const n = units(initial, iso === "JPY");
      if (n < 0 && !credit) throw Error("仅信用卡可填写负余额");
      return n;
    };
    void run(async () => {
      switch (panel.kind) {
        case "添加账户":
        case "编辑账户": {
          const last4 = field("tail") || undefined;
          if (last4 !== card?.last4 && last4 && !/^\d{4}$/.test(last4))
            throw Error("这里只填最后 4 位");
          const fields = {
            name,
            type,
            last4,
            themeToken:
              card?.type === type
                ? card.themeToken
                : {
                    debit: "metal",
                    credit: "metal",
                    cash: "metal",
                    digital_bank: "alloy",
                    ewallet: "ice",
                  }[type],
          };
          if (card) return changeCard(db, card, fields);
          const id = crypto.randomUUID();
          await checkedWalletWrite(db, () =>
            db.createAccount(
              {
                ...fields,
                id,
                order: data.accounts.length,
                isDefault: !active.length,
                archived: false,
              },
              currency.parse(iso),
              balance(),
            ),
          );
          if (live.current) created(id);
          return;
        }
        case "归档账户":
          return changeCard(db, panel.card, { archived: true });
        case "新增口袋":
        case "管理口袋": {
          const fields = {
            name,
            defaultApyBps: bps(field("rate") || "0"),
            interestMode: mode,
          };
          if (panel.kind === "管理口袋")
            return changePot(db, panel.pot, fields, f.has("primary"));
          const accountId =
            "accountId" in panel ? panel.accountId : panel.pot.accountId;
          return checkedWalletWrite(db, () =>
            db.createPot(
              {
                ...fields,
                id: crypto.randomUUID(),
                accountId,
                order: data.pots.filter((p) => p.accountId === accountId)
                  .length,
                isPrimary: false,
              },
              currency.parse(iso),
              balance(),
            ),
          );
        }
        case "删除口袋":
          return removePot(db, panel.pot);
        case "添加币种":
          if (!options.includes(iso)) throw Error("该币种已添加，请重新选择");
          return checkedWalletWrite(db, () =>
            db.addCurrency(
              panel.pot.id,
              currency.parse(iso),
              balance(),
              field("override") ? bps(field("override")) : undefined,
            ),
          );
        case "独立年化":
          return setRate(
            db,
            panel.slot,
            field("override") ? bps(field("override")) : undefined,
          );
      }
    });
  }
  const adding =
    kind === "添加账户" || kind === "新增口袋" || kind === "添加币种";
  const account = kind === "添加账户" || kind === "编辑账户";
  const group = kind === "新增口袋" || kind === "管理口袋";
  return (
    <Sheet label={kind} close={close}>
      {kind === "管理账户" ? (
        <div className="wi-management" inert={busy}>
          {data.accounts.map((row, i) => {
            const sum = data.value.accounts.get(row.id);
            return (
              <section key={row.id} className="wi-pocket">
                <strong>
                  {row.name} {row.last4 && "·· " + row.last4}
                </strong>{" "}
                {row.isDefault && "默认"}{" "}
                {row.archived
                  ? "已归档"
                  : sum && (
                      <small>
                        {sum.total === null ? "已知 " : ""}
                        {data.base} {formatCurrency(sum.known, data.base)}
                      </small>
                    )}
                <div className="wi-tools">
                  <button
                    disabled={!i}
                    onClick={() => run(() => changeCard(db, row, "up"), true)}
                  >
                    上移
                  </button>
                  <button
                    disabled={i === data.accounts.length - 1}
                    onClick={() => run(() => changeCard(db, row, "down"), true)}
                  >
                    下移
                  </button>
                  {row.archived ? (
                    <button
                      onClick={() =>
                        run(
                          () => changeCard(db, row, { archived: false }),
                          true,
                        )
                      }
                    >
                      恢复账户
                    </button>
                  ) : (
                    <>
                      {!row.isDefault && (
                        <button
                          onClick={() =>
                            run(() => changeCard(db, row, "default"), true)
                          }
                        >
                          设为默认
                        </button>
                      )}
                      <button
                        onClick={() => show({ kind: "编辑账户", card: row })}
                      >
                        编辑
                      </button>
                      <button
                        onClick={() => show({ kind: "归档账户", card: row })}
                      >
                        归档
                      </button>
                    </>
                  )}
                </div>
              </section>
            );
          })}
          <button onClick={() => show({ kind: "添加账户" })}>＋添加账户</button>
        </div>
      ) : (
        <form className="stack wi-form" onSubmit={submit}>
          {account && (
            <label>
              账户类型
              <select
                value={type}
                onChange={(e) => choose(e.target.value as typeof type)}
              >
                {Object.entries(kinds).map(([key, [, label]]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {account && type === "ewallet" && (
            <div className="wi-tools">
              {["微信", "支付宝"].map((label) => (
                <button key={label} type="button" onClick={() => rename(label)}>
                  {label}
                </button>
              ))}
            </div>
          )}
          {(account || group) && (
            <label>
              {account ? "账户名称" : "口袋名称"}
              <input
                required
                value={name}
                onChange={(e) => rename(e.target.value)}
                autoComplete="off"
              />
            </label>
          )}
          {account &&
            data.accounts.some(
              (a) => a.id !== card?.id && a.name === name.trim(),
            ) && <small>已有同名账户，可用尾号区分。</small>}
          {account && (
            <label>
              尾号（选填）
              <input
                name="tail"
                inputMode="numeric"
                defaultValue={card?.last4}
                autoComplete="off"
                placeholder="最后 4 位"
              />
            </label>
          )}
          {adding &&
            (options.length ? (
              <>
                <label>
                  币种
                  <select
                    value={iso}
                    onChange={(e) => pick(currency.parse(e.target.value))}
                  >
                    {options.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </label>
                <label>
                  初始余额
                  <input
                    required
                    inputMode="decimal"
                    value={initial}
                    onChange={(e) => input(e.target.value)}
                    placeholder={credit ? "欠款填负数" : "零余额请填 0"}
                  />
                </label>
                {credit && (
                  <button
                    type="button"
                    onClick={() =>
                      input(
                        initial.startsWith("-")
                          ? initial.slice(1)
                          : "-" + initial,
                      )
                    }
                  >
                    切换正负
                  </button>
                )}
                <small>
                  初始余额不计收入。
                  {kind === "添加账户" &&
                    !active.length &&
                    "创建后现金构成改用卡包余额，累计流水保留。"}
                </small>
              </>
            ) : (
              <p>该口袋已包含全部币种</p>
            ))}
          {group && (
            <>
              <label>
                计息方式
                <select
                  value={mode}
                  onChange={(e) => modeChange(e.target.value as typeof mode)}
                >
                  {Object.entries(modes).map(([key, text]) => (
                    <option key={key} value={key}>
                      {text}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                默认年化（%）
                <input
                  name="rate"
                  inputMode="decimal"
                  defaultValue={
                    pot ? formatCurrency(pot.defaultApyBps, "CNY") : "0"
                  }
                />
              </label>
              {pot && !pot.isPrimary && (
                <>
                  <label>
                    <input type="checkbox" name="primary" />
                    设为主口袋
                  </label>
                  <button
                    type="button"
                    onClick={() => show({ kind: "删除口袋", pot })}
                  >
                    删除口袋
                  </button>
                </>
              )}
            </>
          )}
          {(slot || kind === "添加币种") && (
            <>
              <p>
                {parent?.name} · {slot?.currency ?? iso} ·{" "}
                {parent && modes[parent.interestMode]}
              </p>
              <label>
                独立年化（%）
                <input
                  name="override"
                  inputMode="decimal"
                  value={rate}
                  onChange={(e) => setInputRate(e.target.value)}
                  placeholder="留空跟随口袋"
                />
              </label>
              {forecast()}
              <small>
                留空跟随口袋 {formatCurrency(parent?.defaultApyBps ?? 0, "CNY")}
                %，填 0 单独停息。
                {parent?.interestMode === "none" &&
                  "当前口袋不计息，请在管理口袋中开启计息。"}
              </small>
            </>
          )}
          {kind === "归档账户" && (
            <p>
              归档「{card?.name}」后保留历史，可在管理中恢复。
              {active.length === 1 && "现金构成将改用累计流水。"}
              请先清零余额并解除未来计划关联。
            </p>
          )}
          {kind === "删除口袋" && (
            <p>永久删除「{pot?.name}」及其全部零余额币种？</p>
          )}
          <button
            className="primary"
            disabled={busy || (adding && !options.length)}
          >
            {busy
              ? "保存中"
              : kind === "删除口袋"
                ? "确认删除"
                : kind === "归档账户"
                  ? "确认归档"
                  : "保存"}
          </button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {message && <small role="status">{message}</small>}
    </Sheet>
  );
}
