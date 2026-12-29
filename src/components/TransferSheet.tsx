import {
  type Ref,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ArrowUpDown, Check } from "lucide-react";
import { motion } from "motion/react";
import { library } from "../data/library";
import { AccountPicker } from "./AccountPicker";
import { useMovement } from "./BalanceCalibrationSheet";
import { Layer } from "./Layer";
import { quoteTransfer, referenceAmount } from "../domain/accounts";
import type {
  Currency,
  PotBalanceRecord,
  AccountRecord,
} from "../domain/accountModel";
import { formatCurrency as display } from "../domain/currency";
import { parseAmount } from "../services/shareText";
import { pulse } from "../services/haptics";
import { useQuiet } from "../theme/motion";
import "./transfer.css";

type Endpoint = Pick<PotBalanceRecord, "id" | "currency" | "balanceCents"> & {
  path: string;
  account: Pick<AccountRecord, "type" | "archived">;
};
type Reference = { rate: string; source: string; date: string };
type Props = {
  from: Endpoint;
  to: Endpoint;
  reference?: Reference;
  reverseReference?: Reference;
  select?: (side: "from" | "to", id: string) => void;
  close: () => void;
};
type Fee = { mode: "inside" | "outside"; value: string };
const emptyFee: Fee = { mode: "inside", value: "" };

// Keep unfinished edits as text. Never round a pasted amount to fit the currency.
function minor(text: string, currency: Currency, label: string) {
  const value = parseAmount(text, currency);
  if (value === undefined || (currency === "JPY" && text.includes("."))) {
    if (
      /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(text) &&
      !(currency === "JPY" && text.includes("."))
    )
      throw Error(label + "超出范围");
    throw Error(
      label + "请填写" + (currency === "JPY" ? "整数" : "最多两位小数的金额"),
    );
  }
  return value;
}

function preview(
  from: Endpoint,
  to: Endpoint,
  amountText: string,
  manual: string | undefined,
  fee: Fee,
  rate?: string,
) {
  let receivedText = manual ?? "";
  try {
    if (from.id === to.id) throw Error("请选择不同的余额槽");
    if (from.account.archived || to.account.archived) throw Error("账户已归档");
    if (!amountText) throw Error("请填写实际转出");
    const amount = minor(amountText, from.currency, "转出额");
    if (!amount) throw Error("转出额须大于零");
    const terms = {
      amount,
      rate,
      mode: fee.mode,
      fee:
        fee.value === ""
          ? undefined
          : minor(fee.value, from.currency, "手续费"),
    };
    if (manual === undefined) {
      const suggested = referenceAmount(from.currency, to.currency, terms);
      if (suggested !== null) receivedText = display(suggested, to.currency);
    }
    if (!receivedText) throw Error("请填写实际到账");
    const received = minor(receivedText, to.currency, "到账额");
    if (!received) throw Error("到账额须大于零");
    const quote = quoteTransfer(from.currency, to.currency, {
      ...terms,
      received,
    });
    const left = from.balanceCents - quote.debit,
      right = to.balanceCents + quote.received;
    if (!Number.isSafeInteger(left) || !Number.isSafeInteger(right))
      throw Error("余额超出范围");
    const error =
      left < 0 && from.account.type !== "credit"
        ? "余额不足，请修改转出额或更换账户"
        : undefined;
    return { receivedText, quote, left, right, error, terms };
  } catch (e) {
    return {
      receivedText,
      error:
        e instanceof Error && e.name === "Error"
          ? e.message
          : "金额或参考价超出范围，请核对",
    };
  }
}

// Mount only while amounts are visible. A new pair starts a fresh editing session.
export function TransferSheet(props: Props) {
  const [reverse, setReverse] = useState(false);
  // A new pair resets the editor, while the sheet keeps its position and back registration.
  const editorClose = useRef<() => void>(null);
  return (
    <Layer close={() => editorClose.current?.()} label="账户互转">
      <Editor
        ref={editorClose}
        reverse={reverse}
        setReverse={setReverse}
        key={JSON.stringify([
          props.from.id,
          props.from.currency,
          props.to.id,
          props.to.currency,
        ])}
        {...props}
      />
    </Layer>
  );
}

function Editor(
  props: Props & {
    ref: Ref<() => void>;
    reverse: boolean;
    setReverse: (value: boolean) => void;
  },
) {
  const movement = useMovement(props.close);
  const submission = useRef<{ key: string; id: string } | undefined>(undefined);
  const { reverse, setReverse } = props;
  const [amount, setAmount] = useState("");
  const [manual, setManual] = useState<string>();
  const [saved, setSaved] = useState<string>();
  const [fees, setFees] = useState([emptyFee, emptyFee]);
  const [page, setPage] = useState<"main" | "fee" | "discard">("main");
  const [confirmed, setConfirmed] = useState<string>();
  const trigger = useRef<HTMLElement | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const scroll = useRef(0);
  function navigate(next: "fee" | "discard") {
    trigger.current = document.activeElement as HTMLElement | null;
    scroll.current = body.current?.scrollTop ?? 0;
    setPage(next);
  }
  const back = useRef<HTMLButtonElement>(null);
  const quiet = useQuiet();
  const { from, to } = reverse ? { from: props.to, to: props.from } : props;
  const fx = from.currency !== to.currency;
  const ref = fx
    ? reverse
      ? props.reverseReference
      : props.reference
    : undefined;
  const fee = fees[Number(reverse)];
  const result = preview(from, to, amount, manual, fee, ref?.rate);
  const { quote: q, receivedText, error } = result;
  const fingerprint = JSON.stringify([
    reverse,
    amount,
    receivedText,
    fee,
    ref,
    from.balanceCents,
    to.balanceCents,
  ]);
  function submit() {
    if (!checked || !q || !result.terms || movement.busy) return;
    const request = {
      ...result.terms,
      fromId: from.id,
      toId: to.id,
      received: q.received,
      rateDate: ref?.date,
    };
    const key = JSON.stringify(request);
    if (submission.current?.key !== key)
      submission.current = { key, id: crypto.randomUUID() };
    const { id } = submission.current;
    void movement.run(async () => {
      const row = await library.transaction(
        "rw",
        [
          ...library.balanceTables,
          library.transfers,
          library.adjustments,
          library.settings,
          library.cashFlows,
          library.fxCache,
        ],
        async () => {
          if (!(await library.transfers.get(id))) {
            const [a, b] = await library.potBalances.bulkGet([from.id, to.id]);
            if (
              a?.balanceCents !== from.balanceCents ||
              b?.balanceCents !== to.balanceCents ||
              a.currency !== from.currency ||
              b.currency !== to.currency
            )
              throw Error("余额已改变，请重新核对");
          }
          return library.transfer({ ...request, id });
        },
      );
      return {
        id: row.id,
        message:
          "互转已记录 · " + out(row.debit) + " → " + incoming(row.received),
        legs: [
          {
            id: from.id,
            label: "转出 · " + from.path,
            before: out(from.balanceCents),
            after: out(from.balanceCents - row.debit),
          },
          {
            id: to.id,
            label: "转入 · " + to.path,
            before: incoming(to.balanceCents),
            after: incoming(to.balanceCents + row.received),
          },
        ],
        reversed: "reversedAt" in row && row.reversedAt !== undefined,
      };
    });
  }
  const checked = !error && confirmed === fingerprint;
  useLayoutEffect(() => {
    if (confirmed !== undefined && !checked) setConfirmed(undefined);
  }, [confirmed, checked]);
  const dirty =
    amount !== "" ||
    manual !== undefined ||
    saved !== undefined ||
    fees.some((f) => f.value !== "");
  function changeFee(change: Partial<Fee>) {
    setFees(
      fees.map((f, i) => (i === Number(reverse) ? { ...f, ...change } : f)),
    );
    setConfirmed(undefined);
  }
  function close() {
    if (movement.busy) return;
    if (movement.summary) return movement.done();
    if (page !== "main") setPage("main");
    else if (dirty) navigate("discard");
    else props.close();
  }
  useImperativeHandle(props.ref, () => close);
  function swap() {
    pulse();
    setReverse(!reverse);
    setAmount(receivedText);
    setManual(amount || undefined);
    setSaved(undefined);
    setConfirmed(undefined);
  }
  const previous = useRef(page);
  useLayoutEffect(() => {
    if (previous.current === page) return;
    if (body.current)
      body.current.scrollTop = page === "main" ? scroll.current : 0;
    (page === "main" ? trigger : back).current?.focus({ preventScroll: true });
    previous.current = page;
  }, [page]);
  function field(
    label: string,
    currency: Currency,
    value: string,
    edit: (text: string) => void,
  ) {
    return (
      <label>
        {label} · {currency}
        <input
          aria-label={label}
          inputMode={currency === "JPY" ? "numeric" : "decimal"}
          autoComplete="off"
          placeholder={currency === "JPY" ? "0" : "0.00"}
          value={value}
          onChange={(e) => {
            edit(e.target.value);
            setConfirmed(undefined);
          }}
        />
      </label>
    );
  }
  function path(direction: string, end: Endpoint) {
    return (
      <div className="transferPath">
        {props.select ? (
          <AccountPicker
            required
            label={direction + "账户"}
            value={end.id}
            exclude={end === from ? to.id : from.id}
            select={(id) =>
              id && props.select?.(end === props.from ? "from" : "to", id)
            }
          />
        ) : (
          <>
            {direction} · {end.path}
            <br />
          </>
        )}
        <small>
          余额 {display(end.balanceCents, end.currency)} {end.currency}
        </small>
      </div>
    );
  }
  function line(label: string, value: string) {
    return (
      <div className="transferLine">
        <span>{label} </span>
        <b>{value}</b>
      </div>
    );
  }
  const out = (n: number) => display(n, from.currency) + " " + from.currency;
  const incoming = (n: number) => display(n, to.currency) + " " + to.currency;
  return (
    <>
      <div className="handle" />
      {movement.summary ?? (
        <div ref={body} className="body transfer" inert={movement.busy}>
          <section hidden={page !== "main"}>
            <header>
              <h2>账户互转</h2>
              <button onClick={close}>取消</button>
            </header>
            <small>仅记录已完成的转账，不会转出资金</small>
            <div className="transferPair">
              {path("转出", from)}
              {path("转入", to)}
              <button className="swap" onClick={swap}>
                <motion.span
                  animate={{ rotate: reverse ? 180 : 0 }}
                  transition={{ duration: quiet ? 0 : 0.18 }}
                >
                  <ArrowUpDown size={18} />
                </motion.span>
                对调账户
              </button>
            </div>
            <div className="transferFields">
              {field("实际转出", from.currency, amount, setAmount)}
              {field(
                manual === undefined && !checked && receivedText
                  ? "参考到账 · 待核对"
                  : "实际到账",
                to.currency,
                receivedText,
                setManual,
              )}
            </div>
            {fee.mode === "outside" && <small>转出额不含另付手续费</small>}
            {fx && (
              <small>
                {ref
                  ? `参考 1 ${from.currency} = ${ref.rate} ${to.currency} · ${ref.source} · ${ref.date}`
                  : "无参考价，请按回单填写"}
              </small>
            )}
            {(!fx || ref) && manual !== undefined && (
              <button
                onClick={() => {
                  setSaved(manual);
                  setManual(undefined);
                  setConfirmed(undefined);
                }}
              >
                恢复参考
              </button>
            )}
            {saved !== undefined && manual === undefined && (
              <button
                onClick={() => {
                  setManual(saved);
                  setConfirmed(undefined);
                }}
              >
                恢复手填
              </button>
            )}
            <button
              className="feeLink"
              onClick={() => {
                pulse();
                navigate("fee");
              }}
            >
              显式手续费 · {fee.mode === "inside" ? "内扣" : "外扣"}{" "}
              {fee.value || "未填"} {from.currency} ›
            </button>
            {fees[Number(!reverse)].value && (
              <small>原方向费用已保留，请重新核对手续费</small>
            )}
            <div role="status">
              {q && (
                <>
                  {fx && (
                    <>
                      {line(
                        "成交 1 " + from.currency + " =",
                        q.rateActual + " " + to.currency,
                      )}
                      {q.difference === null ? (
                        <small>汇差未知</small>
                      ) : (
                        line(
                          q.difference === 0
                            ? "与参考持平"
                            : q.difference < 0
                              ? "较参考多"
                              : "较参考少",
                          incoming(Math.abs(q.difference)),
                        )
                      )}
                    </>
                  )}
                  {q.fee > 0 && (
                    <>
                      {line(
                        fee.value ? "明确费用" : "识别到内扣手续费",
                        out(q.fee),
                      )}
                      {fx && q.feeBase !== null && q.residual !== null && (
                        <>
                          {line("折合", incoming(q.feeBase))}
                          {line("扣除费用后差额", incoming(q.residual))}
                        </>
                      )}
                    </>
                  )}
                  <div className="transferAmounts">
                    {line("实扣", out(q.debit))}
                    {line("转出余", out(result.left))}
                    {line("实增", incoming(q.received))}
                    {line("转入余", incoming(result.right))}
                  </div>
                </>
              )}
              <p>
                {error ??
                  (checked
                    ? "已确认到账额"
                    : manual === undefined
                      ? "请核对到账额"
                      : "请按回单核对实际到账")}
              </p>
            </div>
            {movement.error && <p role="alert">{movement.error}</p>}
            {checked ? (
              <button className="primary" onClick={submit}>
                记录互转
              </button>
            ) : (
              <button
                className="primary"
                disabled={!!error}
                onClick={() => {
                  pulse();
                  setConfirmed(fingerprint);
                }}
              >
                确认到账额
              </button>
            )}
          </section>
          {page !== "main" && (
            <motion.section
              initial={quiet ? false : { x: 16, opacity: 0 }}
              animate={{ x: 0, opacity: 1 }}
              transition={{ duration: 0.28 }}
            >
              <header>
                <h2>{page === "fee" ? "显式手续费" : "放弃互转？"}</h2>
                <button ref={back} onClick={close}>
                  {page === "fee" ? "返回" : "继续编辑"}
                </button>
              </header>
              {page === "fee" ? (
                <>
                  <small>
                    手续费按转出币 {from.currency}{" "}
                    填写。转入行已扣费时，直接填写扣费后的实际到账。
                  </small>
                  {field("手续费", from.currency, fee.value, (value) =>
                    changeFee({ value }),
                  )}
                  {(["inside", "outside"] as const).map((mode) => (
                    <button
                      key={mode}
                      className="feeLink"
                      aria-pressed={fee.mode === mode}
                      onClick={() => {
                        pulse();
                        changeFee({ mode });
                      }}
                    >
                      {fee.mode === mode && <Check size={18} />}
                      {mode === "inside"
                        ? "内扣 · 已含在转出额内"
                        : "外扣 · 转出账户另付"}
                    </button>
                  ))}
                  {fee.value && error && <p role="status">{error}</p>}
                </>
              ) : (
                <>
                  <p>本次填写的金额与两个方向的手续费都会丢失。</p>
                  <button onClick={props.close}>放弃填写</button>
                </>
              )}
            </motion.section>
          )}
        </div>
      )}
    </>
  );
}
