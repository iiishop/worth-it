import { landGoods } from "./goodsLanding";
import { FinancePanel, FinanceDetail, type Destination } from "./FinancePanel";
import { startupReader } from "./startup";
import { suggestFinish } from "../graphics/materialImage";
import { WalletPage, WalletRoute } from "./WalletPage";
import { UnavailableBalance } from "../data/wallet";
import { paymentSlots, type Slot } from "../components/AccountPicker";
import { PrivateSurface } from "../components/PrivateSurface";
import { Privacy, usePrivacyState } from "./pay/Privacy";
import { Salary } from "./pay/Salary";
import { useInvestments } from "./useInvestments";
import { currencies, type FxRecord } from "../domain/currency";
import { refreshRate } from "../services/fxRates";
import { type CashFlowRecord } from "../domain/cashflow";
import { flowNames } from "./flowDraft";
import { FlowDetail } from "./Ledger";
import { Add, Quick, quickDraft, type QuickDraft, type Kind } from "./Quick";
import type { BatchAction } from "./Journal";
import { sameItem } from "../domain/model";
import { currencyPrefix, formatCurrency } from "../domain/currency";
import { naturalCost } from "../domain/cost";

import { scanFailure } from "../services/photo";
import { recordPrice } from "../services/priceTracker";
import { Updates } from "./Updates";
import { SaveGuard, useSaveGuard } from "../components/SaveGuard";
import { recoverPreferences, usePreferences } from "../theme/preferences";
import {
  listenForScreenshots,
  type SharedScreenshot,
} from "../services/nativeScreenshot";
import {
  useCallback,
  useMemo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { liveQuery } from "dexie";
import { AnimatePresence, MotionConfig } from "motion/react";
import { WalletCards, ChartPie, LayoutGrid, Settings } from "lucide-react";
import { Finance, Today } from "./pay/Today";
import { Tickets } from "./pay/Tickets";
import { writePlan } from "./pay/tickets";
import {
  periodKey,
  type RecurringChargeRecord,
} from "../domain/recurring";
import {
  AlreadySettledError,
  linkItemToChargePeriod,
  reverseCharge,
  scanDue,
  settleChargePeriod,
  unlinkItemFromChargePeriod,
  type SettleChargeInput,
} from "../data/posting";
import { shanghaiDate } from "../domain/civil";
import { library } from "../data/library";
import { localDay } from "../domain/cost";
import type { CategoryRecord, ItemRecord } from "../domain/model";
import { pulse, setHaptics } from "../services/haptics";
import { useQuiet } from "../theme/motion";
import { Insights, type Slice } from "./Insights";
import { Preferences } from "./Preferences";
import { useBack } from "../components/Layer";
import { Choice, Display } from "../components/Parts";
import { GainReceipt, Receipts, type Receipt } from "../components/Receipts";
import {
  rememberPosition,
  restorePosition,
  type ScrollPosition,
} from "./Gallery";
import { Grid, HomeTabs, matches, matchesKeyword } from "./Grid";
import { Detail } from "./Detail";
import { PoolLayer } from "./PoolLayer";
import { newPoolDraftKey, type PoolDraft } from "./poolDraft";
import { CreateMenu } from "./CreateMenu";
import { editDraftKey, newDraftKey, type DraftKey } from "./createEntries";
import { Editor } from "./Editor";
import { commit, Conflict, startDraft, type Draft } from "./workflow";

export type Snapshot = {
  slots?: Slot[];
  hasArchivedAccounts?: boolean;
  profile?: import("../domain/payroll").PayrollProfile;
  holdings: import("../domain/holdings").HoldingRecord[];
  cache: FxRecord[];
  charges: import("../domain/recurring").RecurringChargeRecord[];
  pools?: import("../domain/burnPool").BurnPool[];
  postings: import("../domain/recurring").Posting[];
  flows: CashFlowRecord[];
  items: ItemRecord[];
  owners: import("../domain/model").OwnerRecord[];
  categories: CategoryRecord[];
  settings: import("../domain/model").AppSettings;
};
function useLibrary(posted: (keys: string[]) => void) {
  const revision = useRef(0);
  function applyEdit(row: ItemRecord) {
    // Only called after the outer write transaction has committed.
    revision.current++;
    set(
      (current) =>
        current && {
          ...current,
          items: current.items.some((item) => item.id === row.id)
            ? current.items.map((item) => (item.id === row.id ? row : item))
            : [...current.items, row],
        },
    );
  }
  const [data, set] = useState<Snapshot>(),
    [failed, fail] = useState(false),
    [attempt, retry] = useState(0);
  useEffect(() => {
    let alive = true;
    const query = liveQuery(() =>
      library.transaction("r", library.tables, async () => {
        const accounts = await library.accounts.toArray();
        return {
          hasArchivedAccounts: accounts.some((a) => a.archived),
          profile: await library.profiles.toCollection().first(),
          owners: await library.listOwners(),
          holdings: (await library.preferences()).investmentsEnabled
            ? await library.holdings.toArray()
            : [],
          cache: await library.fxCache.toArray(),
          charges: await library.charges.toArray(),
          pools: await library.pools.toArray(),
          postings: await library.postings
            .filter((p) => p.kind === "charge")
            .toArray(),
          slots: paymentSlots(
            accounts,
            await library.pots.toArray(),
            await library.potBalances.toArray(),
          ),
          flows: await library.cashFlows.toArray(),
          items: await library.items.toArray(),
          // Sample inside the read transaction, while item writes are excluded.
          readRevision: revision.current,
          categories: await library.categories.orderBy("order").toArray(),
          settings: await library.preferences(),
        };
      }),
    );
    const error = () => {
      if (alive) {
        fail(true);
        setHaptics(false);
      }
    };
    let subscription: ReturnType<typeof query.subscribe> | undefined;
    library
      .initializeWithReport()
      .then(({ chargeKeys }) => {
        if (alive) posted(chargeKeys);
      })
      .then(recoverPreferences)
      .then(() => {
        if (alive)
          subscription = query.subscribe({
            next: ({ readRevision, ...value }) => {
              if (!alive || readRevision !== revision.current) return;

              set(value);
              fail(false);
            },
            error,
          });
      }, error);
    return () => {
      alive = false;
      subscription?.unsubscribe();
      setHaptics(false);
    };
  }, [attempt, posted]);
  return {
    data,
    applyEdit,
    failed,
    reload: () => {
      fail(false);
      retry(attempt + 1);
    },
  };
}
function useDay() {
  const [today, set] = useState(() => localDay(new Date()));
  useEffect(() => {
    let timer: number;
    function update() {
      clearTimeout(timer);
      const now = new Date();
      set(localDay(now));
      timer = window.setTimeout(
        update,
        new Date(
          now.getFullYear(),
          now.getMonth(),
          now.getDate() + 1,
        ).getTime() -
          now.getTime() +
          20,
      );
    }
    update();
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
    };
  }, []);
  return today;
}
export function Home() {
  const [revision, invalidate] = useState(0);
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const bus = new BroadcastChannel("worthit-restore");
    channel.current = bus;
    bus.onmessage = () => invalidate((v) => v + 1);
    return () => {
      channel.current = null;
      bus.close();
    };
  }, []);
  return (
    <Workspace
      key={revision}
      broadcast={() => channel.current?.postMessage("restored")}
    />
  );
}
function Workspace({ broadcast }: { broadcast: () => void }) {
  const [wall, openWall] = useState<string>();
  const [earnings, showEarnings] = useState(false);
  const [keys, setKeys] = useState<string[]>([]);
  const posted = useCallback((added: string[]) => {
    if (added.length) setKeys((old) => [...new Set([...old, ...added])]);
  }, []);
  const { data: stored, applyEdit, failed, reload } = useLibrary(posted);
  const [dayShanghai, setShanghai] = useState(() => shanghaiDate(Date.now()));
  useEffect(() => {
    let timer: number;
    function tick() {
      clearTimeout(timer);
      const now = Date.now();
      setShanghai(shanghaiDate(now));
      timer = window.setTimeout(
        tick,
        86400000 - ((now + 28800000) % 86400000) + 10,
      );
    }
    tick();
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("focus", tick);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("focus", tick);
    };
  }, []);
  const privacy = usePrivacyState(stored?.profile);
  const [wallet, openWallet] = useState(false);
  const [addingAccount, setAddingAccount] = useState(false);
  const walletOrigin = useRef<HTMLElement | null>(null);
  const walletPosition = useRef<ScrollPosition | undefined>(undefined);
  useLayoutEffect(() => {
    if (wallet || !walletPosition.current) return;
    restorePosition(walletPosition.current);
    walletPosition.current = undefined;
    walletOrigin.current?.focus({ preventScroll: true });
  }, [wallet]);
  function showWallet() {
    walletPosition.current = rememberPosition();
    walletOrigin.current = document.activeElement as HTMLElement;
    pulse();
    openWallet(true);
  }
  function closeWallet() {
    openWallet(false);
    setAddingAccount(false);
  }
  const [restoredCount, setRestoredCount] = useState<number>();
  const prefs = usePreferences(stored?.settings);
  const data = useMemo(() => stored && { ...stored, settings: prefs.settings! }, [stored, prefs.settings]);
  const startup = useMemo(() => data && startupReader(data, dayShanghai), [data, dayShanghai]);
  const [tab, switchTo] = useState("物品"),
    [filter, update] = useState<import("./Grid").Filter>({
      category: "",
      status: "",
      sort: "new",
      owner: "",
      tag: "",
    });
  const [section, choose] = useState<Kind | "finance">("durable");
  const finance = section === "finance";
  // Item drafts and shared images still need a real item kind.
  const kind = finance ? "durable" : section;
  const [destination, go] = useState<Destination>();
  const filters = useRef(new Map<Kind, import("./Grid").Filter>());
  const poolDrafts = useRef(new Map<string, PoolDraft>());
  const [poolId, selectPool] = useState<string | null>();
  // A closing layer may still be mounted when the next pool opens.
  const [poolSession, nextPoolSession] = useState(0);
  function openPool(id: string | null = null) {
    nextPoolSession((n) => n + 1);
    setCreating(false);
    selectPool(id);
    pulse("Medium");
  }
  const [creating, setCreating] = useState(false);
  const [quick, showQuick] = useState(false),
    [savedQuick, remember] = useState<QuickDraft>();
  function startQuick() {
    setShanghai(shanghaiDate(Date.now()));
    report("");
    remember(
      savedQuick ?? quickDraft(data!.items, data!.settings.baseCurrency),
    );
    showQuick(true);
    pulse("Medium");
  }
  function changeKind(next: Kind | "finance") {
    if (next === section) return;
    if (!finance) filters.current.set(kind, filter);
    anchors.current.set("grid-" + section, rememberPosition());
    choose(next);
    update({
      ...((next === "finance" ? undefined : filters.current.get(next)) ?? {
        category: "",
        tag: "",
        status: "",
        sort: "new",
      }),
      owner: filter.owner,
    });
  }
  useLayoutEffect(() => {
    restorePosition(anchors.current.get("grid-" + section));
  }, [section]);
  const [session, newSession] = useState(0);
  const [sourceOwner, setSourceOwner] = useState<string>();
  const [id, select] = useState<string>(),
    [draft, show] = useState<Draft>(),
    drafts = useRef(new Map<DraftKey, Draft>());
  const [busy, setBusy] = useState(false),
    [error, report] = useState(""),
    lock = useRef(false);
  const [receipts, queue] = useState<Receipt[]>([]),
    serial = useRef(0);
  const [slice, drill] = useState<Slice>();

  const [visited, visit] = useState(false);
  const [managing, manage] = useState(false);
  const anchors = useRef(new Map<string, ScrollPosition>());
  function navigate(value: string) {
    if (value === tab) return;
    setRestoredCount(undefined);
    if (!slice) anchors.current.set(tab, rememberPosition());
    report("");
    if (value !== "物品") drill(undefined);
    if (value === "统计") visit(true);
    switchTo(value);
  }
  useLayoutEffect(() => {
    restorePosition(slice ? undefined : anchors.current.get(tab));
  }, [tab]);
  const today = useDay(),
    quiet = useQuiet();
  const enabled = !!data?.settings.investmentsEnabled;
  useLayoutEffect(() => {
    if (!enabled || tab !== "统计")
      queue((old) => old.filter((r) => !r.investment));
  }, [enabled, tab]);
  const assets = useInvestments(enabled ? stored : undefined, today);
  const [assetLayer, setAssetLayer] = useState(false);
  const base = data?.settings.baseCurrency;
  useEffect(() => {
    if (!base) return;
    let active = true;
    function reconcile() {
      if (!active || document.hidden) return;
      // The new Shanghai day owns its scan. A retiring visibility listener
      // must not consume the only report before its replacement subscribes.
      const current = shanghaiDate(Date.now());
      if (current !== dayShanghai) {
        setShanghai(current);
        return;
      }
      void scanDue(library, current)
        .then(({ chargeKeys }) => {
          if (active) posted(chargeKeys);
        })
        .catch(() => {
          if (active) notify({ message: "自动记账失败，请重新打开重试" });
        });
    }
    document.addEventListener("visibilitychange", reconcile);
    // Listen only to inputs, never our own receipt or cash-flow writes.
    const input = liveQuery(() =>
      library.transaction(
        "r",
        library.fxCache,
        library.charges,
        library.payRuns,
        library.profiles,
        async () =>
          Promise.all([
            library.fxCache.toArray(),
            library.charges.toArray(),
            library.payRuns.toArray(),
            library.profiles.toCollection().first(),
          ]),
      ),
    ).subscribe({
      next: reconcile,
      error: () => notify({ message: "自动记账监听失败，请重新打开重试" }),
    });
    for (const currency of currencies)
      if (currency !== base)
        void refreshRate(library, { currency, baseCurrency: base }).catch(
          () => {},
        );
    return () => {
      active = false;
      input.unsubscribe();
      document.removeEventListener("visibilitychange", reconcile);
    };
  }, [base, dayShanghai, posted]);
  const cache = stored?.cache.filter((r) => r.baseCurrency === base) ?? [];
  const item = data?.items.find((i) => i.id === id);
  const [restored, focusRestored] = useState<string>();
  useBack(
    () => navigate("统计"),
    !privacy.workspacePaused && !!slice && !id && !draft,
  );
  useEffect(() => {
    if (
      data &&
      filter.category &&
      !data.categories.some((c) => c.id === filter.category)
    )
      update((f) => ({ ...f, category: "" }));
  }, [data, filter]);
  useEffect(() => {
    if (data && filter.owner && !data.owners.some((o) => o.id === filter.owner))
      update((f) => ({ ...f, owner: "" }));
  }, [data, filter.owner]);
  const [updating, updates] = useState(false);
  const { guard, protect, clear } = useSaveGuard(privacy.workspacePaused);
  const [gain, celebrate] = useState<{ id: string; stamp: number }>();
  // Opening the editor consumes the celebration, even if the user
  // returns to the same item before the notice has timed out.
  useEffect(() => {
    celebrate(undefined);
  }, [id, session]);
  const [flowId, selectFlow] = useState<string>();
  const flow = data?.flows.find((f) => f.id === flowId);
  useEffect(() => {
    if (flowId && !flow) selectFlow(undefined);
  }, [flowId, flow]);
  function openFlow(id: string) {
    const linked = data?.flows.find((row) => row.id === id);
    if (linked?.direction === "non_living_outflow" && linked.poolId)
      return openPool(linked.poolId);
    selectFlow(id);
    pulse("Medium");
  }
  const modal =
    !!destination ||
    poolId !== undefined ||
    creating ||
    wall !== undefined ||
    earnings ||
    assetLayer ||
    !!flow ||
    quick ||
    !!draft ||
    !!item ||
    updating;
  useLayoutEffect(() => {
    if (!modal || item || privacy.workspacePaused) return;
    const saved = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = saved;
    };
  }, [modal, item, privacy.workspacePaused]);
  useEffect(() => {
    if (id && !item && !busy && !draft) select(undefined);
  }, [id, item, busy, draft]);
  useLayoutEffect(() => {
    if (
      !restored ||
      modal ||
      busy ||
      !data?.items.some((row) => row.id === restored)
    )
      return;
    const card = document.querySelector<HTMLButtonElement>(
      '[data-item-id="' + CSS.escape(restored) + '"]',
    );
    const target = card ?? document.querySelector<HTMLElement>("main h1");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
    focusRestored(undefined);
  }, [restored, modal, busy, data]);
  function notify(receipt: Omit<Receipt, "key">) {
    const r = { ...receipt, key: ++serial.current };
    queue((old) => {
      // A later write supersedes only the receipt for that same item.
      const changedId = r.flow ? undefined : (r.removed?.id ?? r.view);
      const undo = old.filter(
        (t) =>
          t.flow ||
          (t.charge && t.charge.key !== r.charge?.key) ||
          ((t.removed || t.change) &&
            (!changedId ||
              (t.removed?.id ?? t.change?.after.id) !== changedId)),
      );
      const normal = old.filter(
        (t) =>
          !t.flow &&
          !t.charge &&
          !t.removed &&
          !t.change &&
          (!changedId || t.view !== changedId) &&
          t.message !== r.message &&
          (!r.removed || t.view !== r.removed.id),
      );
      if (r.flow || r.change || r.charge) undo.unshift(r);
      else if (r.removed) {
        // Keep deletes FIFO, ahead of unrelated creation receipts.
        const next = undo.findIndex((t) => t.change || t.flow);
        undo.splice(next < 0 ? undo.length : next, 0, r);
      } else normal.unshift(r);
      return [...undo, ...normal.slice(0, Math.max(0, 3 - undo.length))];
    });
  }
  useLayoutEffect(() => {
    if (!stored || !keys.length) return;
    const ready = new Set<string>();
    for (const p of stored.postings) {
      if (p.kind !== "charge" || !keys.includes(p.periodKey)) continue;
      ready.add(p.periodKey);
      if (p.reversed || p.skipped) continue;
      const name =
        stored.charges.find((c) => c.id === p.sourceId)?.name ?? "周期扣费";
      notify({
        message:
          "已记" +
          name +
          " · " +
          p.date +
          (p.paidDate && p.paidDate !== p.date
            ? "（实付 " + p.paidDate + "）"
            : ""),
        charge: {
          key: p.periodKey,
          restore: async () => {
            await reverseCharge(library, p.periodKey);
          },
        },
      });
    }
    if (ready.size) setKeys((old) => old.filter((k) => !ready.has(k)));
  }, [keys, stored]);
  // Drop obsolete cross-window actions when the live library changes.
  useLayoutEffect(() => {
    if (!stored) return;
    const rows = new Map(stored.items.map((row) => [row.id, row]));
    const flows = new Map(stored.flows.map((f) => [f.id, f]));
    queue((old) =>
      old.filter((r) =>
        r.charge
          ? r.charge.skip
            ? stored.charges.some((c) =>
                c.skip.some(
                  (date) => periodKey("charge", c.id, date) === r.charge?.key,
                ),
              )
            : stored.postings.some(
                (p) =>
                  p.kind === "charge" &&
                  p.periodKey === r.charge?.key &&
                  !p.reversed,
              )
          : r.flow
            ? sameFlow(flows.get(r.flow.id), r.flow)
            : r.change
              ? sameItem(rows.get(r.change.after.id), r.change.after)
              : !r.removed ||
                (r.removed.baseCurrency === stored.settings.baseCurrency &&
                  !rows.has(r.removed.id)),
      ),
    );
  }, [stored]);
  const remove = useCallback(
    (r: Receipt) => queue((old) => old.filter((t) => t !== r)),
    [],
  );
  async function transact<T>(
    action: () => Promise<T>,
    success: (result: T) => void,
    deleting = false,
    undoing = false,
  ) {
    if (lock.current) return false;
    lock.current = true;
    setBusy(true);
    report("");
    try {
      const result = await action();
      success(result);
      pulse(deleting ? "Warning" : "Success");
      return true;
    } catch (e) {
      report(
        e instanceof Conflict
          ? undoing
            ? "记录已更新，无法撤销，请查看"
            : "记录已改变，请放弃旧草稿并重新打开"
          : e instanceof AlreadySettledError
            ? e.message
            : e instanceof UnavailableBalance
              ? e.message + "，请重新选择账户"
              : "未保存，内容已保留，请重试",
      );
      pulse("Warning");
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function open(id: string) {
    setSourceOwner(undefined);
    select(id);
    report("");
    pulse("Medium");
  }
  function editor(base?: ItemRecord, entry = kind) {
    const key = base ? editDraftKey(base.id) : newDraftKey(entry);
    if (drafts.current.has(key))
      queue((old) => old.filter((r) => r.draftKey !== key));
    newSession((n) => n + 1);
    show(
      drafts.current.get(key) ??
        startDraft(
          today,
          base,
          entry === kind ? filter.category || "other" : "other",
          entry,
          data!.settings.baseCurrency,
        ),
    );
    report("");
    pulse("Medium");
  }
  function dismiss(saved?: Draft) {
    if (!draft) return;
    const key = draft.base
      ? editDraftKey(draft.base.id)
      : newDraftKey(draft.initialKind);
    if (saved) {
      drafts.current.set(key, saved);
      notify({ message: "草稿仅本次保留，刷新后失效", draftKey: key });
    } else drafts.current.delete(key);
    begin(undefined);
    show(undefined);
    report("");
  }
  const batch: BatchAction = async (row, changes, rect) => {
    let after: ItemRecord;
    const finish = row.status === "active";
    return transact(
      () =>
        library.transaction("rw", library.itemWriteTables, async () => {
          if (!sameItem(await library.items.get(row.id), row))
            throw new Conflict();
          if (
            !finish &&
            (await library.items.where("reorderedFrom").equals(row.id).first())
          )
            throw new Conflict();
          after = finish
            ? await library.markConsumableFinished(row.id, localDay(new Date()))
            : await library.reorderConsumable(
                row.id,
                changes && {
                  ...changes,
                  quantity: changes.quantity.trim() || undefined,
                },
              );
        }),
      () => {
        if (rect) protect(rect);
        select(undefined);
        notify({
          message:
            (finish ? row.name + "已用完 · " : "已复购" + row.name + " ") +
            currencyPrefix(
              finish ? data!.settings.baseCurrency : after.currency,
              data!.settings.currencySymbol,
            ) +
            formatCurrency(
              finish ? naturalCost(after, today).daily : after.purchasePrice,
              finish ? data!.settings.baseCurrency : after.currency,
            ) +
            (finish ? "/天" : ""),
          view: after.id,
          change: { before: finish ? row : undefined, after },
        });
      },
    );
  };
  function sameFlow(
    current: CashFlowRecord | undefined,
    expected: CashFlowRecord,
  ) {
    return !!current && JSON.stringify(current) === JSON.stringify(expected);
  }
  function saveFlow(row: CashFlowRecord, rect: DOMRect) {
    return transact(
      () =>
        library.transaction("rw", library.flowTables, async () => {
          if (
            row.baseCurrency !== (await library.preferences()).baseCurrency ||
            (await library.cashFlows.get(row.id)) ||
            (await library.items.get(row.id))
          )
            throw new Conflict();
          await library.saveCashFlow(row);
        }),
      () => {
        protect(rect);
        if (quick) {
          showQuick(false);
          remember(undefined);
        } else dismiss();
        notify({
          flow: row,
          view: row.id,
          message: "已记" + flowNames[row.category],
        });
      },
    );
  }
  function undoFlow(row: CashFlowRecord) {
    return transact(
      () =>
        library.transaction("rw", library.flowTables, async () => {
          if (!sameFlow(await library.cashFlows.get(row.id), row))
            throw new Conflict();
          await library.removeCashFlow(row.id);
        }),
      () => notify({ message: "已撤销" }),
      false,
      true,
    );
  }
  function saveLinkedCharge(
    input: Omit<SettleChargeInput, "today" | "baseCurrency">,
    rect: DOMRect,
  ) {
    return transact(
      () =>
        settleChargePeriod(library, {
          ...input,
          today: dayShanghai,
          baseCurrency: data!.settings.baseCurrency,
        }),
      (result) => {
        protect(rect);
        if (quick) {
          showQuick(false);
          remember(undefined);
        } else dismiss();
        notify({
          message:
            "已记" +
            input.rule.name +
            " · " +
            input.periodDate +
            " 期" +
            (input.paidDate !== input.periodDate
              ? "（实付 " + input.paidDate + "）"
              : ""),
          view: result.flow.id,
          charge: {
            key: result.periodKey,
            restore: async () => {
              await reverseCharge(library, result.periodKey);
            },
          },
        });
      },
    );
  }
  function linkExistingItem(
    targetItem: ItemRecord,
    rule: RecurringChargeRecord,
    periodDate: string,
    shareMode: "mine" | "bill",
  ) {
    return transact(
      () =>
        linkItemToChargePeriod(library, {
          item: targetItem,
          rule,
          periodDate,
          today: dayShanghai,
          shareMode,
        }),
      (result) => {
        select(undefined);
        drafts.current.delete(editDraftKey(targetItem.id));
        notify({
          message: `已关联至 ${rule.name} · ${periodDate} 期（未重复扣款）`,
          view: result.flow.id,
          charge: {
            key: result.periodKey,
            restore: async () => {
              await unlinkItemFromChargePeriod(
                library,
                result.replacedItem,
                result.posting,
                result.flow,
              );
            },
          },
        });
      },
    );
  }
  function saveQuick(row: ItemRecord, rect: DOMRect) {
    return transact(
      () => commit(library, undefined, row),
      () => {
        protect(rect);
        showQuick(false);
        remember(undefined);
        notify({
          message:
            "已记" +
            row.name +
            " " +
            currencyPrefix(row.currency, data!.settings.currencySymbol) +
            formatCurrency(row.purchasePrice, row.currency).replace(
              /\B(?=(\d{3})+\.)/g,
              ",",
            ) +
            " · " +
            data!.owners.find((o) => o.id === row.ownerId)?.name +
            ((filter.owner && filter.owner !== row.ownerId) ||
            (kind === "instant" && !matches(row, filter, today))
              ? " · 不在当前筛选中"
              : ""),
          view: row.id,
          change: { after: row },
        });
      },
    );
  }
  const landing = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const id = landing.current;
    if (!id) return;
    landing.current = undefined;
    if (privacy.workspacePaused || landGoods(id, quiet)) return;
    queue((old) =>
      old.map((r) =>
        r.view === id && r.message === "已保存"
          ? { ...r, message: "已保存到好物，当前列表未显示" }
          : r,
      ),
    );
  }, [stored, draft, quiet, privacy.workspacePaused]);
  function save(row: ItemRecord, rect: DOMRect) {
    return transact(
      async () => {
        const image = row.imageDataUrl;
        if (
          row.itemKind === "durable" &&
          image?.startsWith("data:") &&
          image !== draft?.base?.imageDataUrl
        ) {
          const cardFinish = await suggestFinish(image);
          return commit(library, draft?.base, { ...row, cardFinish });
        }
        return commit(library, draft?.base, row);
      },
      (saved) => {
        if (saved && (draft?.base || saved.itemKind === "durable" || saved.itemKind === "consumable"))
          applyEdit(saved);
        protect(rect);
        dismiss();
        const item = saved ?? row;
        const inRange = slice && item.itemKind === "durable"
          ? slice.matches(item) && item.purchaseDate <= today
          : matches(item, filter, today) &&
            (kind !== "durable" || matchesKeyword(item, filter.goodsKeyword));
        const createdGoods = !draft?.base && item.itemKind === "durable";
        if (createdGoods && inRange && kind === "durable" && tab === "物品")
          landing.current = item.id;
        notify({
          message:
            createdGoods && tab !== "物品" ? "已保存到好物" :
            slice && item.itemKind === "durable"
              ? inRange ? "已保存" : "已保存到好物，不在当前统计范围内"
              : row.itemKind !== kind
              ? "已保存到" +
                { instant: "账本", consumable: "消耗", durable: "好物" }[
                  row.itemKind
                ]
              : inRange
                ? "已保存"
                : "已保存到「" +
                  data?.owners.find((o) => o.id === row.ownerId)?.name +
                  "」，不在当前筛选中",
          change:
            !draft?.base && row.itemKind === "instant"
              ? { after: row }
              : undefined,
          view: row.id,
        });
      },
    );
  }
  function updateUsage(
    before: ItemRecord,
    periods: ItemRecord["infrequentPeriods"],
    undoing = false,
  ) {
    return transact(
      async () => {
        try {
          return await commit(library, before, {
            ...before,
            infrequentPeriods: periods,
            updatedAt: Math.max(Date.now(), before.updatedAt + 1),
          });
        } catch (error) {
          if (error instanceof Conflict) {
            const latest = await library.items.get(before.id);
            if (latest) applyEdit(latest);
            else select(undefined);
          }
          throw error;
        }
      },
      (saved) => {
        if (!saved) return;
        applyEdit(saved);
        notify({
          message: undoing ? "已撤销" : "已更新不常用时段",
          view: saved.id,
          change: undoing ? undefined : { before, after: saved, usage: true },
        });
      },
      false,
      undoing,
    );
  }
  function write(
    before: ItemRecord,
    after?: ItemRecord,
    source?: Parameters<typeof recordPrice>[2],
  ) {
    return transact(
      async () => {
        if (source && after?.currentPrice !== undefined) {
          const result = await recordPrice(
            before,
            after.currentPrice,
            source,
            after.currentPriceUpdatedAt,
          );
          if (result.status === "stale") throw new Conflict();
          return result.item;
        }
        return commit(library, before, after);
      },
      (saved) => {
        if (saved) applyEdit(saved);
        if (
          saved &&
          saved.purchasePrice > 0 &&
          saved.currentPrice !== undefined &&
          saved.currentPrice >= saved.purchasePrice &&
          (before.currentPrice === undefined ||
            before.currentPrice < before.purchasePrice)
        ) {
          celebrate({ id: saved.id, stamp: saved.updatedAt });
        } else if (saved)
          notify({
            message: matches(saved, filter, today)
              ? "已更新"
              : "状态已更新，不在当前筛选中",
            view: saved.id,
          });
        else {
          select(undefined);
          const key = editDraftKey(before.id);
          if (drafts.current.delete(key))
            queue((old) => old.filter((r) => r.draftKey !== key));
          notify({ message: "已删除「" + before.name + "」", removed: before });
        }
      },
      !after,
    );
  }
  const [{ images, shareError }, enqueue] = useState<{
      images: SharedScreenshot[];
      shareError: boolean | string;
    }>({ images: [], shareError: false }),
    [initial, begin] = useState<SharedScreenshot>(),
    [deferred, defer] = useState(false);
  function setShareError(shareError: boolean | string) {
    enqueue((q) => ({ ...q, shareError }));
  }
  useEffect(
    () =>
      listenForScreenshots(
        (img) =>
          enqueue((q) =>
            q.images.length >= 4
              ? { ...q, shareError: true }
              : { ...q, images: [...q.images, img] },
          ),
        (code) => setShareError(code ? scanFailure({ code }) : true),
      ),
    [],
  );
  function take(later = false) {
    if (later) {
      defer(true);
      return;
    }
    const id = images[0]?.id;
    enqueue((q) =>
      q.images[0]?.id === id ? { ...q, images: q.images.slice(1) } : q,
    );
    defer(false);
  }
  function useImage() {
    begin(images[0]);
    take();
    editor();
  }
  useEffect(() => {
    if (
      data &&
      !privacy.workspacePaused &&
      images.length &&
      !draft &&
      !flow &&
      !quick &&
      !id &&
      !busy &&
      !updating &&
      !managing &&
      !assetLayer &&
      !modal &&
      !deferred &&
      !drafts.current.has(newDraftKey(kind))
    )
      useImage();
  }, [
    data,
    images,
    kind,
    privacy.workspacePaused,
    draft,
    flow,
    quick,
    id,
    busy,
    updating,
    managing,
    assetLayer,
    modal,
    deferred,
  ]);
  useLayoutEffect(() => {
    const dock = document.querySelector<HTMLElement>(".dock");
    if (!dock) return;
    const observe = new ResizeObserver(() => {
      document.documentElement.style.setProperty(
        "--dock-height",
        dock.offsetHeight + "px",
      );
      dock
        .closest("main")
        ?.classList.toggle(
          "largeText",
          parseFloat(getComputedStyle(document.documentElement).fontSize) * 20 >
            innerWidth,
        );
    });
    observe.observe(dock);
    observe.observe(document.documentElement);
    return () => observe.disconnect();
  }, [!!data]);
  if (failed)
    return (
      <main>
        <p>读取失败</p>
        <button onClick={reload}>重新读取</button>
      </main>
    );
  if (!data)
    return (
      <main>
        <h1>记物</h1>
        <div className="paper metrics">
          {images.length ? "已收到图片，正在打开记一物" : "正在读取…"}
        </div>
      </main>
    );
  const notices = receipts.filter((r) => r.charge);
  const tabs = [
    ["物品", LayoutGrid],
    ["统计", ChartPie],
    ["设置", Settings],
  ] as const;
  return (
    <Finance.Provider
      value={{
        data,
        today: dayShanghai,
        startup: startup!,
        routes: {
          item: (id, scope) => {
            open(id);
            setSourceOwner(scope);
          },
          flow: openFlow,
          pool: openPool,
          charge: openWall,
        },
        open: (id = "") => {
          pulse();
          openWall(id);
        },
        earnings: () => {
          pulse();
          showEarnings(true);
        },
      }}
    >
      <Privacy.Provider value={privacy}>
        <Display.Provider
          value={{
            owners: data.owners,
            rates: Object.fromEntries(
              cache.map((r) => [r.currency, r.rateToBase]),
            ),
            dates: Object.fromEntries(cache.map((r) => [r.currency, r.date])),
            baseCurrency: data.settings.baseCurrency,
            currencySymbol: data.settings.currencySymbol,
            categories: data.categories,
          }}
        >
          <MotionConfig reducedMotion={quiet ? "always" : "never"}>
            <WalletRoute.Provider value={showWallet}>
            <main
              hidden={wallet}
              inert={wallet || privacy.salaryActive || modal}
              data-rose={
                data.owners.find((o) => o.id === filter.owner)?.colorToken ===
                "rose"
              }
            >
              <PrivateSurface key={privacy.generation}>
                {wall === undefined && receipts[0] && (
                  <Receipts
                    key={receipts[0].key}
                    queue={receipts}
                    remove={remove}
                    paused={
                        privacy.workspacePaused ||
                        modal ||
                        busy ||
                        tab === "设置"
                    }
                    view={receipts[0].flow || receipts[0].charge ? openFlow : open}
                    undoFlow={undoFlow}
                    undo={(row, change) => {
                      if (change?.usage)
                        return updateUsage(
                          change.after,
                          change.before?.infrequentPeriods,
                          true,
                        );
                      if (change)
                        return transact(
                          () => commit(library, change.after, change.before),
                          () => {
                            notify({ message: "已撤销" });
                          },
                          false,
                          true,
                        );

                      const missing = !data.categories.some(
                        (c) => c.id === row.categoryId,
                      );
                      const lost = !data.owners.some(
                        (o) => o.id === row.ownerId,
                      );
                      return transact(
                        () =>
                          commit(library, undefined, {
                            ...row,
                            categoryId: missing ? "other" : row.categoryId,
                            ownerId: lost ? "self" : row.ownerId,
                          }),
                        () => {
                          focusRestored(row.id);
                          notify({
                            message: lost
                              ? "原归属已删除，已恢复到我的"
                              : missing
                                ? "原分类已删除，已恢复到其他"
                                : "已恢复",
                            view: row.id,
                          });
                        },
                      );
                    }}
                  />
                )}
                {shareError && (
                  <div className="hint" role="alert">
                    部分图片未接收，
                    {typeof shareError === "string"
                      ? shareError
                      : "请处理待办后逐张重选"}
                    <button
                      onClick={() => {
                        setShareError(false);
                        editor();
                      }}
                    >
                      重选或手填
                    </button>
                    <button onClick={() => setShareError(false)}>忽略</button>
                  </div>
                )}
                {images.length > 0 && !draft && !managing && (
                  <div className="hint">
                    <button onClick={useImage}>
                      {drafts.current.has(newDraftKey(kind))
                        ? "用于当前草稿"
                        : "用收到的图片记一物"}
                    </button>
                    <button onClick={() => take()}>忽略</button>
                  </div>
                )}
                <section hidden={tab !== "物品"} className={!slice && !finance && kind === "durable" ? "goods" : undefined}>
                  {error && !modal && <em role="alert">{error}</em>}
                  {slice ? (
                    <>
                      <div className="between">
                        <span>{slice.label}</span>
                        <button
                          className="soft"
                          onClick={() => {
                            pulse();
                            navigate("统计");
                          }}
                        >
                          返回统计
                        </button>
                      </div>
                      <Grid
                        items={data.items.filter(
                          (i) => slice.matches(i) && i.purchaseDate <= today,
                        )}
                        categories={data.categories}
                        today={today}
                        open={open}
                        filter={{
                          owner: "",
                          tag: "",
                          category: "",
                          status: "",
                          sort: filter.sort,
                        }}
                        update={update}
                        temporary
                      />
                    </>
                  ) : finance ? (
                    <>
                      <header className="pageHead">
                        <h1 className="sr-only" tabIndex={-1}>财务</h1>
                        <HomeTabs value="finance" select={changeKind} />
                      </header>
                      <FinancePanel
                        active={tab === "物品" && !modal && !wallet && !privacy.workspacePaused}
                        wallet={(create) => {
                          setAddingAccount(create);
                          showWallet();
                        }}
                        go={(page) => {
                          pulse();
                          go(page);
                        }}
                      />
                    </>
                  ) : (
                    <>
                      <Grid
                        key={kind}
                          pools={data.pools}
                          openPool={openPool}
                        flows={data.flows}
                        openFlow={openFlow}
                        kind={kind}
                        changeKind={changeKind}
                        quick={startQuick}
                        startGoods={
                          kind === "durable" ? () => editor(undefined, "durable") : undefined
                        }
                        startConsumable={() => editor(undefined, "consumable")}
                        consumableDraft={drafts.current.has(newDraftKey("consumable"))}
                        goodsDraft={drafts.current.has(newDraftKey("durable"))}
                        continued={!!savedQuick}
                        action={batch}
                        busy={busy}
                        items={data.items}
                        categories={data.categories}
                        today={today}
                        open={open}
                        filter={filter}
                        update={update}
                      />
                    </>
                  )}
                </section>
                <section hidden={tab !== "统计"}>
                  {visited && (
                    <Insights
                      openFlow={openFlow}
                      active={tab === "统计"}
                      assets={assets}
                      layer={setAssetLayer}
                        tell={(message) =>
                          notify({ message, investment: true })
                        }
                      owner={filter.owner}
                        selectOwner={(owner) =>
                          update((f) => ({ ...f, owner }))
                        }
                      data={data}
                      today={today}
                      open={open}
                      add={() => {
                        navigate("物品");
                        editor();
                      }}
                      show={(v) => {
                        drill(v);
                        navigate("物品");
                        pulse();
                      }}
                    />
                  )}
                </section>
                {tab === "设置" && (
                  <Preferences
                    openUpdate={() => updates(true)}
                    prefs={prefs}
                    ownerRemoved={(id) => {
                      remember((q) =>
                        q?.ownerId === id ? { ...q, ownerId: "self" } : q,
                      );
                      for (const [key, d] of drafts.current) {
                        drafts.current.set(key, {
                          ...d,
                          base:
                            d.base?.ownerId === id
                              ? { ...d.base, ownerId: "self" }
                              : d.base,
                          ownerId: d.ownerId === id ? "self" : d.ownerId,
                        });
                      }
                      notify({
                        message: "归属已删除，相关物品和草稿已转入我的",
                      });
                    }}
                    data={data}
                    manage={manage}
                    drafts={drafts.current.size + poolDrafts.current.size + Number(!!savedQuick)}
                      undo={receipts.some(
                        (r) => r.flow || r.removed || r.change,
                      )}
                    removed={(id) => {
                      for (const [key, d] of drafts.current) {
                        const base =
                          d.base?.categoryId === id
                            ? { ...d.base, categoryId: "other" }
                            : d.base;
                        drafts.current.set(key, {
                          ...d,
                          base,
                          category: d.category === id ? "other" : d.category,
                        });
                      }
                    }}
                    restoredCount={restoredCount}
                    restored={(count) => {
                      setRestoredCount(count);
                      privacy.restored();
                      setKeys([]);
                      openWall(undefined);
                      showEarnings(false);
                      broadcast();
                        selectPool(undefined);
                        poolDrafts.current.clear();
                      drafts.current.clear();
                      remember(undefined);
                      filters.current.clear();
                      choose("durable");
                      queue([]);
                      select(undefined);
                      show(undefined);
                      focusRestored(undefined);
                      anchors.current.clear();
                      visit(false);

                      update({
                        category: "",
                        status: "",
                        sort: "new",
                        owner: "",
                        tag: "",
                      });
                      report("");
                    }}
                    view={() => navigate("物品")}
                  />
                )}
              </PrivateSurface>
              <div
                className="dock"
                inert={managing || busy}
              >
                <Choice
                  label="底部导航"
                  style="nav"
                  value={tab}
                  select={navigate}
                  options={tabs.map(([name, Icon]) => [
                    name,
                    <>
                      <Icon size={22} />
                      {name}
                    </>,
                  ])}
                />
                <AnimatePresence initial={false}>
                  {privacy.workspaceVisible && tab === "物品" && !slice && (
                    <Add
                      key="add"
                      label={
                        drafts.current.has(newDraftKey(kind))
                          ? "继续填写"
                          : "新增记录"
                      }
                      short={() => {
                        newSession((n) => n + 1);
                        if (kind === "consumable") return openPool();
                        pulse("Medium");
                        setCreating(true);
                      }}
                      long={startQuick}
                    />
                  )}
                </AnimatePresence>
              </div>
            </main>
            {destination && (
              <PrivateSurface key={"finance-" + privacy.generation}>
                <div hidden={wallet} inert={wallet || assetLayer}>
                  <FinanceDetail
                    page={destination}
                    close={() => go(undefined)}
                    drafts={drafts.current.size + poolDrafts.current.size + Number(!!savedQuick)}
                    enable={() => prefs.save({ investmentsEnabled: true })}
                    failed={!!prefs.failed?.investmentsEnabled}
                    active={!wallet && !privacy.workspacePaused}
                    assets={assets}
                    layer={setAssetLayer}
                  />
                </div>
              </PrivateSurface>
            )}
            {wallet && (
                <PrivateSurface key={"wallet-" + privacy.generation}>
                  <WalletPage
                    close={closeWallet}
                    adding={addingAccount}
                    materialEnabled={data.settings.cardMaterialEnabled}
                  />
                </PrivateSurface>
            )}
            </WalletRoute.Provider>
            <Salary key={privacy.generation} />
            <PrivateSurface key={"layers-" + privacy.generation}>
              <AnimatePresence>
                {poolId !== undefined && (
                  <PoolLayer
                    key={poolSession}
                    id={poolId}
                    data={data}
                    today={today}
                    owner={filter.owner}
                    category={kind === "consumable" ? filter.category : ""}
                    drafts={poolDrafts.current}
                    close={() => selectPool(undefined)}
                    created={(id) => {
                      changeKind("consumable");
                      selectPool(id);
                    }}
                    ordinary={() => {
                      selectPool(undefined);
                      editor(undefined, "consumable");
                    }}
                  />
                )}
              </AnimatePresence>
              {/* Hand off directly to Editor without stacking two bottom sheets. */}
              {!draft && (
                <AnimatePresence>
                  {creating && (
                    <CreateMenu
                      openPool={openPool}
                      quick={startQuick}
                      quickDraft={!!savedQuick}
                      poolDraft={poolDrafts.current.has(
                        newPoolDraftKey(data.settings.baseCurrency),
                      )}
                      extra={{
                        label: "添加账户",
                        icon: WalletCards,
                        open: () => {
                          setAddingAccount(true);
                          showWallet();
                        },
                      }}
                      key={session}
                      data={data}
                      today={dayShanghai}
                      refreshDay={() => setShanghai(shanghaiDate(Date.now()))}
                      posted={posted}
                      enable={() => prefs.save({ investmentsEnabled: true })}
                      hasDraft={(entry) =>
                        drafts.current.has(newDraftKey(entry))
                      }
                      edit={(entry) => {
                        setCreating(false);
                        editor(undefined, entry);
                      }}
                      close={(message) => {
                        setCreating(false);
                        if (message) notify({ message });
                      }}
                    />
                  )}
                </AnimatePresence>
              )}
              {earnings && (
                <div inert={wall !== undefined} hidden={!!item || !!draft || !!flow || poolId !== undefined}>
                  <Today
                    active={!privacy.workspacePaused && wall === undefined}
                    close={() => showEarnings(false)}
                  />
                </div>
              )}
              {wall !== undefined && (
                <Tickets
                  selected={wall}
                  close={() => openWall(undefined)}
                  posted={posted}
                  skipped={(rule, date) => {
                    const key = periodKey("charge", rule.id, date);
                    notify({
                      message: "已跳过 " + date,
                      charge: {
                        key,
                        skip: true,
                        restore: async () => {
                          await writePlan(
                            {
                              ...rule,
                              skip: rule.skip.filter((d) => d !== date),
                            },
                            rule,
                            dayShanghai,
                            date,
                          );
                        },
                      },
                    });
                  }}
                  islands={
                    notices[0] && (
                      <Receipts
                        key={notices[0].key}
                        queue={notices}
                        remove={remove}
                        paused={privacy.workspacePaused}
                        view={openFlow}
                        undoFlow={undoFlow}
                        undo={async () => false}
                      />
                    )
                  }
                />
              )}
              {item && gain?.id === item.id && !draft && (
                <GainReceipt key={gain.stamp} />
              )}
              <div inert={!!draft}>
                <AnimatePresence>
                  {item && (
                    <Detail
                      sourceOwner={sourceOwner}
                      refund={(row, action) =>
                        transact(
                          async () => {
                            if ("undo" in action)
                              await library.undoItemRefund(row.id, action.undo);
                            else await library.refundItem(row, action);
                          },
                          () => notify({ message: "undo" in action ? "已撤销退款" : "已记录退款" }),
                        )
                      }
                      materialEnabled={
                        !draft && data.settings.cardMaterialEnabled
                      }
                      source={
                        tab !== "物品"
                          ? "stats"
                          : slice
                            ? "slice"
                            : kind === "consumable"
                              ? "batches"
                              : "home"
                      }
                      key={item.id}
                      items={data.items}
                      action={batch}
                      item={item}
                      category={
                        data.categories.find((c) => c.id === item.categoryId)
                          ?.name ?? "其他"
                      }
                      today={today}
                      close={() => {
                        select(undefined);
                        report("");
                      }}
                      open={open}
                      openEditor={() => editor(item)}
                      linkCharge={linkExistingItem}
                      write={write}
                      updateUsage={updateUsage}
                      usageUndo={
                        receipts.find(
                          (r) => r.change?.usage && sameItem(item, r.change.after),
                        )?.change?.before
                      }
                      busy={busy}
                      error={error}
                      hasDraft={
                        !!draft || drafts.current.has(editDraftKey(item.id))
                      }
                    />
                  )}
                </AnimatePresence>
              </div>
              <AnimatePresence>
                {draft && (
                  <Editor
                    openPool={openPool}
                    key={session}
                    inbox={{
                      initial,
                      release: () => begin(undefined),
                      failed: shareError,
                      clearError: () => setShareError(false),
                      waiting: deferred ? undefined : images[0],
                      take,
                    }}
                    draft={draft}
                    categories={data.categories}
                    today={today}
                    close={dismiss}
                    saveFlow={saveFlow}
                    saveLinkedCharge={saveLinkedCharge}
                    save={save}
                    busy={busy}
                    error={error}
                  />
                )}
              </AnimatePresence>
              <AnimatePresence>
                {quick && savedQuick && (
                  <Quick
                    key={savedQuick.id}
                    initial={savedQuick}
                    today={dayShanghai}
                    refreshDay={setShanghai}
                    busy={busy}
                    error={error}
                    waiting={!!images.length}
                    close={(d) => {
                      showQuick(false);
                      remember(d);
                      report("");
                      if (images.length) defer(true);
                    }}
                    saveFlow={saveFlow}
                    saveLinkedCharge={saveLinkedCharge}
                    save={saveQuick}
                  />
                )}
              </AnimatePresence>
              <AnimatePresence>
                {flow && (
                  <FlowDetail
                    row={flow}
                    close={() => selectFlow(undefined)}
                    open={(id) => {
                      selectFlow(undefined);
                      open(id);
                    }}
                  />
                )}
              </AnimatePresence>
              <Updates
                show={updating}
                open={() => updates(true)}
                close={() => updates(false)}
                drafts={!!drafts.current.size || !!poolDrafts.current.size}
                idle={
                  !modal &&
                  !savedQuick &&
                  !busy &&
                  !managing &&
                  !receipts.length &&
                  tab !== "设置"
                }
              />
              {guard && <SaveGuard rect={guard} clear={clear} />}
            </PrivateSurface>
          </MotionConfig>
        </Display.Provider>
      </Privacy.Provider>
    </Finance.Provider>
  );
}
