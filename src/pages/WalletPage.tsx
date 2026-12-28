import { ZodError } from "zod";
import { applyCardArt } from "../data/walletManage";
import { createContext, useContext, useLayoutEffect, useState } from "react";
import { liveQuery } from "dexie";
import { ChevronRight, WalletCards } from "lucide-react";
import { Wallet } from "../components/wallet/Wallet";
import { WalletPanel, type Panel } from "../components/wallet/WalletPanel";
import { library as db } from "../data/library";
import { computeDailyPassiveInterest, walletValue } from "../domain/accounts";
import { encodeCardArt, type CardArt } from "../services/cardArt";
import { useWorkspacePaused } from "../components/PrivateSurface";
import { Display } from "../components/Parts";
import { pulse } from "../services/haptics";
import type { Currency, Rates } from "../domain/currency";

export const WalletRoute = createContext<(() => void) | undefined>(undefined);
export function WalletLink({ settings = false }: { settings?: boolean }) {
  const open = useContext(WalletRoute);
  return open ? (
    <button className="payLine wi-link" onClick={open}>
      <WalletCards size={19} />
      {settings ? "账户与卡包" : "卡包"}
      <ChevronRight size={16} />
    </button>
  ) : null;
}

function snapshot(base: Currency, rates: Rates) {
  return db.transaction("r", db.balanceTables, async () => {
    const accounts = await db.accounts.orderBy("order").toArray(),
      pots = await db.pots.toArray(),
      balances = await db.potBalances.toArray();
    // A legacy balance or a new exchange rate may exceed the display
    // range. Keep raw currency rows accessible without inventing a total.
    function summary(calculate: typeof walletValue) {
      try {
        return calculate(accounts, pots, balances, rates, base);
      } catch (error) {
        if (!(error instanceof ZodError)) throw error;
        return {
          known: null,
          total: null,
          accounts: new Map<string, never>(),
          pots: new Map<string, never>(),
          slots: new Map<string, never>(),
        };
      }
    }
    return {
      accounts,
      pots,
      balances,
      base,
      rates,
      value: summary(walletValue),
      interest: summary(computeDailyPassiveInterest),
    };
  });
}
export type WalletData = Awaited<ReturnType<typeof snapshot>>;

export function WalletPage({ close }: { close: () => void }) {
  const { baseCurrency, rates } = useContext(Display);
  const paused = useWorkspacePaused();
  const [data, update] = useState<WalletData>();
  const [failed, fail] = useState(false);
  const [panel, show] = useState<Panel>();
  const [selection, select] = useState<string>();
  const [created, focus] = useState<string>();
  const [art, paint] = useState<CardArt[]>([]);
  useLayoutEffect(() => {
    if (paused) {
      show(undefined);
      paint([]);
      return;
    }
    const sub = liveQuery(() => snapshot(baseCurrency, rates ?? {})).subscribe({
      next: (row) => {
        update(row);
        fail(false);
      },
      error: () => fail(true),
    });
    return () => sub.unsubscribe();
  }, [baseCurrency, rates, paused]);
  useLayoutEffect(() => {
    if (paused) return;
    const sub = liveQuery(async () => {
      const cards = await db.accounts.filter((a) => !a.archived).toArray();
      const faces = await Promise.all(
        cards.map(async (a) => {
          const face = await db.cardFace(a.id);
          return face.image ? [{ accountId: a.id, image: face.image }] : [];
        }),
      );
      return faces.flat();
    }).subscribe({ next: paint, error: () => paint([]) });
    return () => sub.unsubscribe();
  }, [paused]);
  useLayoutEffect(() => {
    if (created && data?.accounts.some((a) => a.id === created)) {
      select(created);
      focus(undefined);
    }
  }, [created, data]);
  if (failed || !data)
    return (
      <div className="wi-wallet">
        <button onClick={close}>返回</button>
        {failed ? "无法读取卡包，请重新打开" : "正在读取卡包…"}
      </div>
    );
  function open(next: Panel) {
    pulse();
    show(next);
  }
  return (
    <>
      <Wallet
        {...data}
        art={art}
        close={close}
        selection={{ id: selection, select }}
        encodeCardArt={encodeCardArt}
        setCardArt={(id, source, valid) => applyCardArt(db, id, source, valid)}
        onNew={() => open({ kind: "添加账户" })}
        onManage={() => open({ kind: "管理账户" })}
        onEdit={(id) =>
          open({
            kind: "编辑账户",
            card: data.accounts.find((c) => c.id === id)!,
          })
        }
        onNewPot={(id) => open({ kind: "新增口袋", accountId: id })}
        onPot={(id) =>
          open({ kind: "管理口袋", pot: data.pots.find((p) => p.id === id)! })
        }
        onCurrency={(id) =>
          open({ kind: "添加币种", pot: data.pots.find((p) => p.id === id)! })
        }
        onSlot={(id) =>
          open({
            kind: "独立年化",
            slot: data.balances.find((s) => s.id === id)!,
          })
        }
      />
      {panel && !paused && (
        <WalletPanel
          key={panel.kind}
          data={data}
          panel={panel}
          show={show}
          created={focus}
        />
      )}
    </>
  );
}
