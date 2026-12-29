import { type Ref, useImperativeHandle, useRef, useState } from "react";
import { AccountPicker, type Slot } from "./AccountPicker";
import { Layer } from "./Layer";
import { library } from "../data/library";
import { formatCurrency } from "../domain/currency";
import { parseAmount } from "../services/shareText";
import { pulse } from "../services/haptics";
import "./transfer.css";

type Receipt = {
  id: string;
  message: string;
  reversed?: boolean;
  legs: { id: string; label: string; before: string; after: string }[];
};
function reverseReceipt(receipt: Receipt) {
  return library.transaction(
    "rw",
    [
      ...library.balanceTables,
      library.transfers,
      library.adjustments,
      library.cashFlows,
    ],
    async () => {
      const keys = receipt.legs.map((l) => l.id);
      const before = await library.potBalances.bulkGet(keys);
      await library.reverseMovement(receipt.id);
      const after = await library.potBalances.bulkGet(keys);
      const money = (s: NonNullable<(typeof before)[number]>) =>
        formatCurrency(s.balanceCents, s.currency) + " " + s.currency;
      return {
        ...receipt,
        reversed: true,
        legs: receipt.legs.map((leg, i) => ({
          ...leg,
          before: money(before[i]!),
          after: money(after[i]!),
        })),
      };
    },
  );
}

export function useMovement(close: () => void) {
  const lock = useRef(false);
  const [busy, wait] = useState(false);
  const [receipt, set] = useState<Receipt>();
  const [error, report] = useState("");
  async function run(write: () => Promise<Receipt>) {
    if (lock.current) return;
    lock.current = true;
    wait(true);
    report("");
    try {
      const result = await write();
      set(result);
      pulse("Success");
    } catch (e) {
      report(
        e instanceof Error && e.name === "Error"
          ? e.message
          : "未完成，请核对余额后重试",
      );
      pulse("Warning");
    } finally {
      lock.current = false;
      wait(false);
    }
  }
  const done = () => {
    if (!lock.current) close();
  };
  const summary = receipt && (
    <div className="body transfer">
      <h2 role="status">{receipt.reversed ? "已撤销" : receipt.message}</h2>
      {receipt.legs.map((leg) => (
        <p key={leg.id}>
          {leg.label}
          <br />
          <b>
            {leg.before} → {leg.after}
          </b>
        </p>
      ))}
      {!receipt.reversed && (
        <button
          disabled={busy}
          onClick={() => run(() => reverseReceipt(receipt))}
        >
          撤销
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      <button disabled={busy} className="primary" onClick={done}>
        完成
      </button>
    </div>
  );
  return { run, busy, error, summary, done };
}

type Props = { slot: Slot; select?: (id: string) => void; close: () => void };
export function BalanceCalibrationSheet(props: Props) {
  const editorClose = useRef<() => void>(null);
  return (
    <Layer label="校准余额" close={() => editorClose.current?.()}>
      <Calibration ref={editorClose} key={props.slot.id} {...props} />
    </Layer>
  );
}
function Calibration({
  slot,
  select,
  close,
  ref,
}: Props & { ref: Ref<() => void> }) {
  const { currency, balanceCents: current } = slot;
  const movement = useMovement(close);
  useImperativeHandle(ref, () => movement.done);
  const [expected, review] = useState(current);
  const [value, edit] = useState("");
  const [note, write] = useState("");
  const negative = value.startsWith("-");
  const raw = parseAmount(negative ? value.slice(1) : value, currency);
  const actual =
    raw === undefined || (currency === "JPY" && value.includes("."))
      ? undefined
      : negative
        ? -raw
        : raw;
  const delta = actual === undefined ? undefined : actual - current;
  const changed = expected !== current;
  const valid =
    actual !== undefined &&
    (actual >= 0 || slot.account.type === "credit") &&
    Number.isSafeInteger(delta);
  const money = (n: number) => formatCurrency(n, currency) + " " + currency;
  function submit() {
    if (!valid || !delta || movement.busy) return;
    if (changed) {
      review(current);
      return;
    }
    void movement.run(async () => {
      const row = await library.reconcileBalance(
        slot.id,
        actual,
        note,
        expected,
      );
      if (!row) throw Error("余额已一致");
      return {
        id: row.id,
        message: "已校准 · " + money(row.delta),
        legs: [
          {
            id: slot.id,
            label: slot.path,
            before: money(current),
            after: money(actual),
          },
        ],
      };
    });
  }
  return (
    <>
      <div className="handle" />
      {movement.summary ?? (
        <fieldset disabled={movement.busy} className="body transfer">
          <header>
            <h2>校准余额</h2>
            <button onClick={movement.done}>取消</button>
          </header>
          {select ? (
            <AccountPicker
              required
              label="校准账户"
              value={slot.id}
              select={(id) => id && select(id)}
            />
          ) : (
            <p>{slot.path}</p>
          )}
          <p>账面余额 {money(current)}</p>
          <label>
            银行实际余额 · {currency}
            <input
              inputMode="decimal"
              value={value}
              onChange={(e) => edit(e.target.value)}
              placeholder="按银行余额填写"
            />
          </label>
          {slot.account.type === "credit" && (
            <button
              onClick={() => edit(negative ? value.slice(1) : "-" + value)}
            >
              切换正负
            </button>
          )}
          <label>
            备注（选填）
            <input
              value={note}
              maxLength={256}
              onChange={(e) => write(e.target.value)}
            />
          </label>
          <p role="status">
            {!valid
              ? value
                ? "请核对金额、正负和币种精度"
                : "请输入实际余额"
              : delta
                ? "对账差额 " + (delta > 0 ? "+" : "") + money(delta)
                : "余额一致，无需校准"}
          </p>
          <small>只记对账差额，不计入消费或每日开机成本。</small>
          {changed && (
            <p role="alert">
              余额已从 {money(expected)} 变为 {money(current)}，请重新核对。
            </p>
          )}
          {movement.error && <p role="alert">{movement.error}</p>}
          <button
            className="primary"
            disabled={!valid || !delta}
            onClick={submit}
          >
            {changed ? "重新核对" : "确认校准"}
          </button>
        </fieldset>
      )}
    </>
  );
}
