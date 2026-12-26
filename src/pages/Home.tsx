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
import { Receipts, type Receipt } from "../components/Receipts";
import { Grid, matches } from "./Grid";
import { Detail } from "./Detail";
import { Editor } from "./Editor";
import { commit, Conflict, startDraft, type Draft } from "./workflow";

export type Snapshot = {
  items: ItemRecord[];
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
    library.initialize().then(() => {
      if (alive)
        subscription = query.subscribe({
          next: (value) => {
            if (!alive) return;
            setHaptics(value.settings.hapticsEnabled);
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
  const { data, failed, reload } = useLibrary();
  const [tab, switchTo] = useState("物品"),
    [filter, update] = useState({ category: "", status: "", sort: "new" });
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
      update({ ...filter, category: "" });
  }, [data, filter]);
  const modal = !!draft || !!item;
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
      notify({ message: "草稿仅本次保留，刷新后失效" });
    } else drafts.current.delete(key);
    show(undefined);
    report("");
  }
  function save(row: ItemRecord) {
    return transact(
      () => commit(library, draft?.base, row),
      () => {
        dismiss();
        notify({
          message: matches(row, filter) ? "已保存" : "已保存，不在当前筛选中",
          view: row.id,
        });
      },
    );
  }
  function write(before: ItemRecord, after?: ItemRecord) {
    return transact(
      () => commit(library, before, after),
      () => {
        if (after)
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
        <div className="paper metrics">正在读取…</div>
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
        currencySymbol: data.settings.currencySymbol,
        categories: data.categories,
      }}
    >
      <MotionConfig reducedMotion={quiet ? "always" : "never"}>
        <main inert={modal}>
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
                  filter={{ category: "", status: "", sort: filter.sort }}
                  update={update}
                  temporary
                />
              </>
            ) : (
              <>
                <button className="primary add" onClick={() => editor()}>
                  <Plus size={20} />
                  {drafts.current.has("") ? "继续填写" : "记一物"}
                </button>
                <Grid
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

                update({ category: "", status: "", sort: "new" });
                report("");
              }}
              view={() => navigate("物品")}
            />
          )}
          <div inert={managing || busy}>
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
          </div>
        </main>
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
                hasDraft={drafts.current.has(item.id)}
              />
            )}
          </AnimatePresence>
        </div>
        <AnimatePresence>
          {draft && (
            <Editor
              key={session}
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
              return transact(
                () =>
                  commit(
                    library,
                    undefined,
                    missing ? { ...row, categoryId: "other" } : row,
                  ),
                () => {
                  focusRestored(row.id);
                  notify({
                    message: missing ? "原分类已删除，已恢复到其他" : "已恢复",
                    view: row.id,
                  });
                },
              );
            }}
          />
        )}
      </MotionConfig>
    </Display.Provider>
  );
}
