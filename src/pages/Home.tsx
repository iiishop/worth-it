import { recordPrice } from "../services/priceTracker";
import { Updates } from "./Updates";
import { SaveGuard } from "../components/SaveGuard";
import { recoverPreferences, usePreferences } from "../theme/preferences";
import {
  listenForScreenshots,
  type SharedScreenshot,
} from "../services/nativeScreenshot";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { liveQuery } from "dexie";
import { AnimatePresence, MotionConfig } from "motion/react";
import { ChartPie, LayoutGrid, Plus, Settings } from "lucide-react";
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
import { Grid, matches } from "./Grid";
import { Detail } from "./Detail";
import { Editor } from "./Editor";
import { commit, Conflict, startDraft, type Draft } from "./workflow";

export type Snapshot = {
  items: ItemRecord[];
  owners: import("../domain/model").OwnerRecord[];
  categories: CategoryRecord[];
  settings: import("../domain/model").AppSettings;
};
function useLibrary() {
  const [data, set] = useState<Snapshot>(),
    [failed, fail] = useState(false),
    [attempt, retry] = useState(0);
  useEffect(() => {
    let alive = true;
    const query = liveQuery(() =>
      library.transaction("r", library.tables, async () => ({
        owners: await library.listOwners(),
        items: await library.items.toArray(),
        categories: await library.categories.orderBy("order").toArray(),
        settings: await library.preferences(),
      })),
    );
    const error = () => {
      if (alive) {
        fail(true);
        setHaptics(false);
      }
    };
    let subscription: ReturnType<typeof query.subscribe> | undefined;
    library
      .initialize()
      .then(recoverPreferences)
      .then(() => {
        if (alive)
          subscription = query.subscribe({
            next: (value) => {
              if (!alive) return;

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
  }, [attempt]);
  return {
    data,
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
  const { data: stored, failed, reload } = useLibrary();
  const prefs = usePreferences(stored?.settings);
  const data = stored && { ...stored, settings: prefs.settings! };
  const [tab, switchTo] = useState("物品"),
    [filter, update] = useState({
      category: "",
      status: "",
      sort: "new",
      owner: "",
      tag: "",
    });
  const [session, newSession] = useState(0);
  const [id, select] = useState<string>(),
    [draft, show] = useState<Draft>(),
    drafts = useRef(new Map<string, Draft>());
  const [busy, setBusy] = useState(false),
    [error, report] = useState(""),
    lock = useRef(false);
  const [receipts, queue] = useState<Receipt[]>([]),
    serial = useRef(0);
  const [origin, source] = useState("");
  const [slice, drill] = useState<Slice>();

  const [visited, visit] = useState(false);
  const [managing, manage] = useState(false);
  const anchors = useRef(new Map<string, number>());
  function navigate(value: string) {
    if (value === tab) return;
    if (!slice) anchors.current.set(tab, window.scrollY);
    report("");
    if (value !== "物品") drill(undefined);
    if (value === "统计") visit(true);
    switchTo(value);
  }
  useLayoutEffect(() => {
    window.scrollTo(0, slice ? 0 : (anchors.current.get(tab) ?? 0));
  }, [tab]);
  const today = useDay(),
    quiet = useQuiet();
  const item = data?.items.find((i) => i.id === id);
  const [restored, focusRestored] = useState<string>();
  useBack(() => navigate("统计"), !!slice && !id && !draft);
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
  const [updating, updates] = useState(false),
    [guard, protect] = useState<DOMRect>();
  const clear = useCallback(() => protect(undefined), []);
  const [gain, celebrate] = useState<{ id: string; stamp: number }>();
  // Opening the editor consumes the celebration, even if the user
  // returns to the same item before the notice has timed out.
  useEffect(() => {
    celebrate(undefined);
  }, [id, session]);
  const modal = !!draft || !!item || updating;
  useLayoutEffect(() => {
    if (!modal) return;
    const saved = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = saved;
    };
  }, [modal]);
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
      const undo = old.filter((t) => t.removed);
      const normal = old.filter(
        (t) =>
          !t.removed &&
          t.message !== r.message &&
          (!r.removed || t.view !== r.removed.id),
      );
      if (r.removed) undo.push(r);
      else normal.unshift(r);
      return [...undo, ...normal.slice(0, Math.max(0, 3 - undo.length))];
    });
  }
  const remove = useCallback(
    (r: Receipt) => queue((old) => old.filter((t) => t !== r)),
    [],
  );
  async function transact(
    action: () => Promise<unknown>,
    success: () => void,
    deleting = false,
  ) {
    if (lock.current) return false;
    lock.current = true;
    setBusy(true);
    report("");
    try {
      await action();
      success();
      pulse(deleting ? "Warning" : "Success");
      return true;
    } catch (e) {
      report(
        e instanceof Conflict
          ? "记录已改变，请放弃旧草稿并重新打开"
          : "未保存，内容已保留，请重试",
      );
      pulse("Warning");
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function open(id: string, layout = id) {
    source(layout);
    select(id);
    report("");
    pulse("Medium");
  }
  function editor(base?: ItemRecord) {
    const key = base?.id ?? "";
    if (drafts.current.has(key))
      queue((old) => old.filter((r) => r.draftKey !== key));
    newSession((n) => n + 1);
    show(
      drafts.current.get(key) ??
        startDraft(today, base, filter.category || "other"),
    );
    report("");
    pulse("Medium");
  }
  function dismiss(saved?: Draft) {
    const key = draft?.base?.id ?? "";
    if (saved) {
      drafts.current.set(key, saved);
      notify({ message: "草稿仅本次保留，刷新后失效", draftKey: key });
    } else drafts.current.delete(key);
    begin(undefined);
    show(undefined);
    report("");
  }
  function save(row: ItemRecord, rect: DOMRect) {
    return transact(
      () => commit(library, draft?.base, row),
      () => {
        protect(rect);
        dismiss();
        notify({
          message: matches(row, filter)
            ? "已保存"
            : "已保存到「" +
              data?.owners.find((o) => o.id === row.ownerId)?.name +
              "」，不在当前筛选中",
          view: row.id,
        });
      },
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
        } else await commit(library, before, after);
      },
      () => {
        if (
          after &&
          after.purchasePrice > 0 &&
          after.currentPrice !== undefined &&
          after.currentPrice >= after.purchasePrice &&
          (before.currentPrice === undefined ||
            before.currentPrice < before.purchasePrice)
        ) {
          celebrate({ id: after.id, stamp: after.updatedAt });
        } else if (after)
          notify({
            message: matches(after, filter)
              ? "已更新"
              : "状态已更新，不在当前筛选中",
            view: after.id,
          });
        else {
          select(undefined);
          drafts.current.delete(before.id);
          notify({ message: "已删除「" + before.name + "」", removed: before });
        }
      },
      !after,
    );
  }
  const [{ images, shareError }, enqueue] = useState<{
      images: SharedScreenshot[];
      shareError: boolean;
    }>({ images: [], shareError: false }),
    [initial, begin] = useState<SharedScreenshot>(),
    [deferred, defer] = useState(false);
  function setShareError(shareError: boolean) {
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
        () => setShareError(true),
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
      images.length &&
      !draft &&
      !busy &&
      !updating &&
      !managing &&
      !deferred &&
      !drafts.current.has("")
    )
      useImage();
  }, [data, images, draft, busy, updating, managing, deferred]);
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
  const tabs = [
    ["物品", LayoutGrid],
    ["统计", ChartPie],
    ["设置", Settings],
  ] as const;
  return (
    <Display.Provider
      value={{
        owners: data.owners,
        currencySymbol: data.settings.currencySymbol,
        categories: data.categories,
      }}
    >
      <MotionConfig reducedMotion={quiet ? "always" : "never"}>
        <main
          inert={modal}
          data-rose={
            data.owners.find((o) => o.id === filter.owner)?.colorToken ===
            "rose"
          }
        >
          {receipts[0] && (
            <Receipts
              key={receipts[0].key}
              queue={receipts}
              remove={remove}
              paused={modal || busy || tab === "设置"}
              view={open}
              undo={(row) => {
                const missing = !data.categories.some(
                  (c) => c.id === row.categoryId,
                );
                const lost = !data.owners.some((o) => o.id === row.ownerId);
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
              部分图片未接收，请处理待办后逐张重选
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
                {drafts.current.has("") ? "用于当前草稿" : "用收到的图片记一物"}
              </button>
              <button onClick={() => take()}>忽略</button>
            </div>
          )}
          <section hidden={tab !== "物品"}>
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
            ) : (
              <>
                <Grid
                  theme={() =>
                    void prefs.save({
                      themeMode:
                        document.documentElement.dataset.theme === "light"
                          ? "dark"
                          : "light",
                    })
                  }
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
                owner={filter.owner}
                selectOwner={(owner) => update((f) => ({ ...f, owner }))}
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
                notify({ message: "归属已删除，相关物品和草稿已转入我的" });
              }}
              data={data}
              manage={manage}
              drafts={drafts.current.size}
              undo={receipts.some((r) => r.removed)}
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
              restored={() => {
                broadcast();
                drafts.current.clear();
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
          <div className="dock" inert={managing || busy}>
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
            {tab === "物品" && !slice && (
              <button
                className="primary add"
                aria-label={drafts.current.has("") ? "继续填写" : "记一物"}
                onClick={() => editor()}
              >
                <Plus size={28} />
              </button>
            )}
          </div>
        </main>
        {item && gain?.id === item.id && !draft && (
          <GainReceipt key={gain.stamp} />
        )}
        <div inert={!!draft}>
          <AnimatePresence>
            {item && (
              <Detail
                key={item.id}
                origin={origin}
                item={item}
                category={
                  data.categories.find((c) => c.id === item.categoryId)?.name ??
                  "其他"
                }
                today={today}
                close={() => {
                  select(undefined);
                  report("");
                }}
                openEditor={() => editor(item)}
                write={write}
                busy={busy}
                error={error}
                hasDraft={!!draft || drafts.current.has(item.id)}
              />
            )}
          </AnimatePresence>
        </div>
        <AnimatePresence>
          {draft && (
            <Editor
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
              save={save}
              busy={busy}
              error={error}
            />
          )}
        </AnimatePresence>
        <Updates
          show={updating}
          open={() => updates(true)}
          close={() => updates(false)}
          drafts={!!drafts.current.size}
          idle={
            !modal && !busy && !managing && !receipts.length && tab !== "设置"
          }
        />
        {guard && <SaveGuard rect={guard} clear={clear} />}
      </MotionConfig>
    </Display.Provider>
  );
}
