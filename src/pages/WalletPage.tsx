import { AnimatePresence } from "motion/react";
import { AccountPortal, useSlots } from "../components/AccountPicker";
import { TransferSheet } from "../components/TransferSheet";
import { BalanceCalibrationSheet } from "../components/BalanceCalibrationSheet";
import { Finance } from "./pay/Today";
import { ZodError } from "zod";
import { useMaterial } from "../graphics/useMaterial";
import { applyCardArt, changeCard } from "../data/walletManage";
import { createContext, useContext, useLayoutEffect, useState } from "react";
import { liveQuery } from "dexie";
import { ChevronRight, WalletCards } from "lucide-react";
import { Wallet } from "../components/wallet/Wallet";
import { WalletPanel, type Panel } from "../components/wallet/WalletPanel";
import { library as db } from "../data/library";
import { computeDailyPassiveInterest, walletValue } from "../domain/accounts";
import { encodeCardArt, readableArt } from "../services/cardArt";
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

async function snapshot(base: Currency, rates: Rates) {
  const data = await db.transaction(
    "r",
    [...db.balanceTables, db.cardArt],
    async () => {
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
        art: await db.cardArt.toArray(),
        accounts,
        pots,
        balances,
        base,
        rates,
        value: summary(walletValue),
        interest: summary(computeDailyPassiveInterest),
      };
    },
  );
  const live = new Set(
    data.accounts.filter((a) => !a.archived).map((a) => a.id),
  );
  const art = await Promise.all(
    data.art
      .filter((a) => live.has(a.accountId))
      .map(async (a) => ((await readableArt(a.image)) ? [a] : [])),
  );
  return { ...data, art: art.flat() };
}
export type WalletData = Awaited<ReturnType<typeof snapshot>>;

export function WalletPage({
  close,
  adding = false,
  materialEnabled = true,
}: {
  close: () => void;
  adding?: boolean;
  materialEnabled?: boolean;
}) {
  const { baseCurrency, rates } = useContext(Display);
  const paused = useWorkspacePaused();
  const [data, update] = useState<WalletData>();
  const [failed, fail] = useState(false);
  const [panel, show] = useState<Panel | undefined>(
    adding ? { kind: "添加账户" } : undefined,
  );
  const finance = useContext(Finance);
  const slots = useSlots();
  const [movement, move] = useState<{ from: string; to?: string }>();
  const from = slots.find((s) => s.id === movement?.from);
  const to = slots.find((s) => s.id === movement?.to);
  useLayoutEffect(() => {
    if (paused || (movement && (!from || (movement.to && !to))))
      move(undefined);
  }, [paused, movement, from, to]);
  function reference(a: Currency, b: Currency) {
    const row = finance?.data.cache.find(
      (r) =>
        r.currency === a && r.baseCurrency === b && r.date <= finance.today,
    );
    return row && { rate: row.rateToBase, date: row.date, source: "本机缓存" };
  }
  const [selection, select] = useState<string>();
  const [created, focus] = useState<string>();

  useLayoutEffect(() => {
    if (paused) {
      show(undefined);
      update((old) => old && { ...old, art: [] });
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
    if (created && data?.accounts.some((a) => a.id === created)) {
      select(created);
      focus(undefined);
    }
  }, [created, data]);
  const card = data?.accounts.find((c) => !c.archived && c.id === selection);
  const local = slots.filter((s) => s.account.id === card?.id);
  const primary = local.filter((s) => s.pot.isPrimary);
  const source =
    primary.find((s) => s.currency === baseCurrency) ?? primary[0] ?? local[0];
  const others = slots.filter((s) => s.id !== source?.id);
  const target =
    others.find(
      (s) =>
        s.account.id !== card?.id &&
        s.currency === source?.currency &&
        s.pot.isPrimary,
    ) ??
    others.find((s) => s.currency === source?.currency) ??
    others[0];
  const image = data?.art.find((a) => a.accountId === selection)?.image;
  const material = useMaterial(
    materialEnabled && !!card,
    image,
    card?.themeToken,
    card?.cardFinish,
    async (cardFinish) => {
      if (!card) return false;
      await db.transaction(
        "rw",
        [...db.balanceTables, db.cardArt, db.charges, db.profiles, db.payRuns],
        async () => {
          if ((await db.cardArt.get(card.id))?.image !== image)
            throw Error("卡面已更新");
          await changeCard(db, card, { cardFinish });
        },
      );
      return true;
    },
  );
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
        material={() => material.canvas}
        finishControls={material.controls}
        close={close}
        selection={{ id: selection, select }}
        encodeCardArt={encodeCardArt}
        setCardArt={(id, source, valid) => applyCardArt(db, id, source, valid)}
        source={source}
        transfer={
          source && target
            ? () => {
                pulse();
                move({ from: source.id, to: target.id });
              }
            : undefined
        }
        calibrate={
          source
            ? () => {
                pulse();
                move({ from: source.id });
              }
            : undefined
        }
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
      <AnimatePresence>
        {!paused && movement && from && (!movement.to || to) && (
          <AccountPortal key="movement">
            {to ? (
              <TransferSheet
                from={from}
                to={to}
                reference={reference(from.currency, to.currency)}
                reverseReference={reference(to.currency, from.currency)}
                select={(side, id) => move({ ...movement, [side]: id })}
                close={() => move(undefined)}
              />
            ) : (
              <BalanceCalibrationSheet
                slot={from}
                select={(id) => move({ from: id })}
                close={() => move(undefined)}
              />
            )}
          </AccountPortal>
        )}
      </AnimatePresence>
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
