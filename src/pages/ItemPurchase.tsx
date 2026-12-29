import { useContext, useRef, useState } from "react";
import { Money } from "../components/Parts";
import { StartupAmount, Evidence } from "../components/StartupCard";
import { formatCurrency } from "../domain/currency";
import { itemRefunds, type RefundInput } from "../domain/itemRefund";
import { itemContribution } from "../domain/startupSummary";
import type { ItemRecord } from "../domain/model";
import { parseAmount } from "../services/shareText";
import { pulse } from "../services/haptics";

import { Finance } from "./pay/Today";

export type RefundAction = (
  item: ItemRecord,
  action: RefundInput | { undo: string },
) => Promise<boolean>;

export function ItemPurchase({
  item,
  sourceOwner,
  busy,
  refund,
}: {
  item: ItemRecord;
  sourceOwner?: string;
  busy: boolean;
  refund: RefundAction;
}) {
  const { data, today, startup } = useContext(Finance)!;
  const { refunds, remainingCents, error } = itemRefunds(item, data.flows);
  const [draft, set] = useState<{
    base: ItemRecord;
    date: string;
    amount: string;
  }>();
  const submitting = useRef(false);
  const retry = useRef<RefundInput | null>(null);
  const [failure, fail] = useState("");
  const amountCents = parseAmount(draft?.amount, item.currency);
  const valid =
    draft &&
    draft.date >= item.purchaseDate &&
    draft.date <= today &&
    amountCents !== undefined &&
    amountCents > 0 &&
    amountCents <= remainingCents;
  async function submit() {
    if (!valid || !draft || !amountCents || busy || submitting.current) return;
    const { date, base } = draft;
    if (
      !retry.current ||
      retry.current.date !== date ||
      retry.current.amountCents !== amountCents
    )
      retry.current = { id: crypto.randomUUID(), date, amountCents };
    submitting.current = true;
    try {
      if (await refund(base, retry.current)) {
        set(undefined);
        retry.current = null;
        fail("");
      } else fail("未入账，请核对原单、锁定汇率和可退余额后重试");
    } finally {
      submitting.current = false;
    }
  }
  let contribution;
  try {
    contribution = itemContribution(
      startup(sourceOwner === "" ? "" : item.ownerId),
      item,
    );
  } catch {
    contribution = null;
  }
  return (
    <section className="stack purchase-record">
      <h2>今日开机贡献 · 估算</h2>
      <small>
        {today} · {sourceOwner === "" && "全部归属中 · "}
        {data.owners.find((o) => o.id === item.ownerId)?.name}
      </small>
      {contribution ? (
        <details>
          <summary>
            <StartupAmount
              value={contribution}
              currency={data.settings.baseCurrency}
              signed
            />{" "}
            · 查看依据
          </summary>
          {contribution.sources.map((row) => (
            <p key={row.id}>
              <StartupAmount
                value={row}
                currency={data.settings.baseCurrency}
                signed
              />{" "}
              · <Evidence row={row} currency={data.settings.baseCurrency} />
            </p>
          ))}
        </details>
      ) : (
        <small>
          {contribution === null ? "金额超出范围" : "今日没有可估来源"}
        </small>
      )}
      {item.status === "sold" && !item.soldDate && (
        <small>缺出售日，回血尚未抵减</small>
      )}
      {item.status === "sold" && item.resalePrice === undefined && (
        <small>缺回血价，回血尚未抵减</small>
      )}
      <h2>
        购入实付 <Money value={item.purchasePrice} currency={item.currency} />
      </h2>
      <small>
        {item.purchaseDate} · {item.channel}
      </small>
      {refunds.map((f) => (
        <div className="between" key={f.id}>
          <span>
            退款到账 {f.date}{" "}
            <Money value={f.amountCents} currency={f.currency} />
          </span>
          <button
            className="soft"
            disabled={busy}
            onClick={async () => {
              fail(
                (await refund(item, { undo: f.id }))
                  ? ""
                  : "未撤销，请核对账户余额与原单",
              );
            }}
          >
            撤销退款
          </button>
        </div>
      ))}
      {refunds.length > 0 && (
        <small>更正退款或删除原单前，请先撤销相应退款。</small>
      )}
      {error ? (
        <small>{error}</small>
      ) : (
        <>
          {refunds.length > 0 && (
            <small>
              退款后实付{" "}
              <Money value={remainingCents} currency={item.currency} />
            </small>
          )}
          <small>
            剩余可退 <Money value={remainingCents} currency={item.currency} /> ·
            与二手回血分开记录
          </small>
          {draft ? (
            <div className="stack">
              <label>
                退款金额 · {item.currency}
                <input
                  inputMode="decimal"
                  disabled={busy}
                  value={draft.amount}
                  onChange={(e) => set({ ...draft, amount: e.target.value })}
                />
              </label>
              <button
                className="soft"
                disabled={busy}
                onClick={() =>
                  set({
                    ...draft,
                    amount: formatCurrency(remainingCents, item.currency),
                  })
                }
              >
                全额退剩余
              </button>
              <label>
                实际到账日
                <input
                  type="date"
                  min={item.purchaseDate}
                  max={today}
                  disabled={busy}
                  value={draft.date}
                  onChange={(e) => set({ ...draft, date: e.target.value })}
                />
              </label>
              {!valid && draft.amount && (
                <small>请核对金额和到账日，退款不能超过剩余可退金额</small>
              )}
              <div className="between">
                <button
                  disabled={busy}
                  onClick={() => {
                    set(undefined);
                    fail("");
                    retry.current = null;
                  }}
                >
                  取消
                </button>
                <button
                  className="primary"
                  disabled={busy || !valid}
                  onClick={submit}
                >
                  确认退款到账
                </button>
              </div>
            </div>
          ) : (
            remainingCents > 0 && (
              <button
                className="soft"
                disabled={busy || item.purchaseDate > today}
                onClick={() => {
                  pulse();
                  fail("");
                  set({ base: item, amount: "", date: today });
                }}
              >
                记录退款
              </button>
            )
          )}
        </>
      )}
      {failure && <em role="alert">{failure}</em>}
    </section>
  );
}
