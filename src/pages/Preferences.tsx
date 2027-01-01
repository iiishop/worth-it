import "./preferences.css";
import { version } from "../../package.json";
import { loadVisionConfig } from "../services/vision/config";
import { VisionSettings } from "./Vision";
import { SessionFile, useWorkspacePaused } from "../components/PrivateSurface";
import { UpdateSettings } from "./Updates";
import { Owners } from "./Owners";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Reorder, useDragControls, motion } from "motion/react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Download,
  GripVertical,
  Plus,
  Upload,
  Vibrate,
  ShieldCheck,
  ChevronLeft,
  ChevronRight,
  Database,
  ScanLine,
  Tags,
  Smartphone,
  type LucideIcon,
  Pencil,
  Trash2,
} from "lucide-react";
import { library } from "../data/library";
import type { AppSettings, CategoryRecord } from "../domain/model";
import { icons, Mark, categoryStyle, Choice } from "../components/Parts";
import { Layer, useBack } from "../components/Layer";
import { describeFile, photoCount, saveFile } from "../services/backup";
import { pulse, setHaptics } from "../services/haptics";
import { controlSpring, useQuiet } from "../theme/motion";
import type { Snapshot } from "./Home";

const destinations = {
  手感与卡面: Smartphone,
  归属与分类: Tags,
  本地备份: Database,
  视觉服务: ScanLine,
  "关于、隐私与更新": ShieldCheck,
} satisfies Record<string, LucideIcon>;
type Destination = keyof typeof destinations;

type Props = {
  openUpdate: () => void;
  prefs: ReturnType<typeof import("../theme/preferences").usePreferences>;
  ownerRemoved: (id: string) => void;
  data: Snapshot;
  manage: (on: boolean) => void;
  removed: (id: string) => void;
  restoredCount?: number;
  restored: (count: number) => void;
  drafts: number;
  undo: boolean;
  view: () => void;
};
type Preview = ReturnType<typeof describeFile>;
type CategoryAction = { kind: "edit" | "delete"; category: CategoryRecord };
class StaleCategory extends Error {}
type Panel =
  | { kind: "edit"; category: CategoryRecord }
  | { kind: "delete"; category: CategoryRecord; itemIds: string[] }
  | { kind: "preview"; file: Preview }
  | { kind: "reading" };
const palette = [...icons.keys()];
const names = ["耳机", "衣服", "台灯", "键盘", "喷瓶", "唱片", "收纳盒"];
const colors = ["海蓝", "莓粉", "冰蓝", "紫藤", "雾蓝", "浅紫", "岩灰"];

function CategoryForm({
  initial,
  categories,
  submit,
}: {
  initial: CategoryRecord;
  categories: CategoryRecord[];
  submit: (v: CategoryRecord) => void;
}) {
  const [row, set] = useState(initial),
    [dirty, touch] = useState(false);
  const name = row.name.trim(),
    duplicate = categories.some(
      (c) => c.id !== row.id && c.name.trim() === name,
    );
  const [Icon, color] = categoryStyle(row);
  return (
    <>
      <div className="row">
        <Icon size={28} color={color} />
        <h2>{name || "分类预览"}</h2>
      </div>
      <label>
        分类名称
        <input
          value={row.name}
          onChange={(e) => {
            touch(true);
            set({ ...row, name: e.target.value });
          }}
        />
      </label>
      {dirty && !name && <em>请填写分类名称</em>}
      {duplicate && <em>已有同名分类</em>}
      <small>图标</small>
      <Choice
        label="图标"
        value={row.icon}
        select={(icon) => set({ ...row, icon })}
        options={palette.map((id, n) => {
          const Shape = icons.get(id)![0];
          return [id, <Shape />, names[n]];
        })}
      />
      <small>配色</small>
      <Choice
        label="配色"
        value={row.color}
        select={(color) => set({ ...row, color })}
        options={palette.map((id, n) => [
          id,
          <span className="swatch" style={{ background: icons.get(id)![1] }}>
            {row.color === id && <Check size={16} />}
          </span>,
          colors[n],
        ])}
      />
      <button
        className="primary"
        disabled={!name || duplicate}
        onClick={() => submit({ ...row, name })}
      >
        保存分类
      </button>
    </>
  );
}
type RowProps = {
  row: CategoryRecord;
  index: number;
  last: boolean;
  move: (delta: number) => void;
  panel: (p: CategoryAction) => void;
  finish: (cancel: boolean) => void;
};
function CustomRow({ row, index, last, move, panel, finish }: RowProps) {
  const paused = useWorkspacePaused();
  const controls = useDragControls(),
    quiet = useQuiet();
  useLayoutEffect(() => {
    if (paused) controls.cancel();
  }, [controls, paused]);
  return (
    <Reorder.Item
      value={row.id}
      dragListener={false}
      dragControls={controls}
      dragMomentum={false}
      transition={controlSpring}
      whileDrag={quiet ? {} : { scale: 1.02 }}
      onDragEnd={(e) => finish(e.type === "pointercancel")}
    >
      <div className="between">
        <button
          className="categoryName"
          onClick={() => panel({ kind: "edit", category: row })}
        >
          <Mark id={row.id} />
          {row.name}
          <Pencil size={15} />
        </button>
        <div className="row">
          <button
            aria-label={"上移" + row.name}
            disabled={!index}
            onClick={() => move(-1)}
          >
            <ArrowUp size={18} />
          </button>
          <button
            aria-label={"下移" + row.name}
            disabled={last}
            onClick={() => move(1)}
          >
            <ArrowDown size={18} />
          </button>
          <button
            aria-label={"删除" + row.name}
            onClick={() => panel({ kind: "delete", category: row })}
          >
            <Trash2 size={18} />
          </button>
          <span
            className="grip"
            onPointerDown={(e) => {
              controls.start(e);
              pulse("Medium");
            }}
          >
            <GripVertical />
          </span>
        </div>
      </div>
    </Reorder.Item>
  );
}
function Inventory({
  items,
  categories,
  photos,
  settings,
}: {
  items: number;
  categories: number;
  photos: number;
  settings: AppSettings;
}) {
  return (
    <p>
      {items} 件物品 · {categories} 个分类 · {photos} 张本地照片
      <br />
      <small>
        触觉{settings.hapticsEnabled ? "开启" : "关闭"} · 主币种{" "}
        {settings.baseCurrency ?? "CNY"}
      </small>
    </p>
  );
}

export function Preferences({
  openUpdate,
  prefs,
  ownerRemoved,
  data,
  manage,
  drafts,
  undo,
  removed,
  restoredCount,
  restored,
  view,
}: Props) {
  const { categories, settings, items } = data;
  const [panel, set] = useState<Panel>(),
    [message, tell] = useState(""),
    [error, fail] = useState(""),
    [busy, progress] = useState(""),
    [count, done] = useState<number | undefined>(restoredCount);
  useEffect(() => {
    if (message) {
      const timer = setTimeout(() => tell(""), 2400);
      return () => clearTimeout(timer);
    }
  }, [message]);
  const lock = useRef(false),
    token = useRef(0),
    input = useRef<HTMLInputElement>(null);
  const [order, arrange] = useState<string[]>(),
    pending = useRef<string[] | undefined>(undefined);
  const builtins = categories.filter((c) => c.builtin),
    custom = categories.filter((c) => !c.builtin),
    ids = custom.map((c) => c.id);
  const list =
    order &&
    order.length === ids.length &&
    ids.every((id) => order.includes(id))
      ? order
      : ids;
  const external = items.filter(
    (i) => i.imageDataUrl && !i.imageDataUrl.startsWith("data:"),
  ).length;
  const deletion = panel?.kind === "delete" ? panel : undefined;
  const target = deletion?.category;
  const affected = deletion?.itemIds.length ?? 0;
  const active = !!panel,
    paused = useWorkspacePaused();
  useLayoutEffect(() => {
    if (paused) {
      pending.current = undefined;
      arrange(undefined);
    }
    manage(active || !!busy);
    if (!active || paused) return;
    const old = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = old;
    };
  }, [active, busy, manage, paused]);
  useEffect(
    () => () => {
      token.current++;
      manage(false);
    },
    [manage],
  );
  function close() {
    if (lock.current) return;
    token.current++;
    set(undefined);
    fail("");
    tell("");
  }
  function open({ kind, category }: CategoryAction) {
    set(
      kind === "edit"
        ? { kind, category }
        : {
            kind,
            category,
            itemIds: items
              .filter((i) => i.categoryId === category.id)
              .map((i) => i.id)
              .sort(),
          },
    );
    fail("");
    tell("");
    pulse();
  }
  async function run(
    label: string,
    work: () => Promise<string>,
    feedback: "Success" | "Light" | "Warning" = "Success",
  ) {
    if (lock.current) return;
    lock.current = true;
    progress(label);
    fail("");
    tell("");
    try {
      const text = await work();
      tell(text);
      if (text !== "已取消保存") pulse(feedback);
    } catch (cause) {
      if (cause instanceof StaleCategory) {
        set(undefined);
        tell("分类或归属已变化，请重新确认");
        pulse("Warning");
        return;
      }
      if (!panel && label !== "正在导出") {
        tell("未保存，请核对最新列表后重试");
        pulse("Warning");
        return;
      }
      fail(
        label === "正在恢复，请勿关闭"
          ? "无法恢复，本机数据未更改 · 请重选文件"
          : label === "正在导出"
            ? "未能保存备份，请重试"
            : "未保存，请核对最新列表后重试",
      );
      pulse("Warning");
    } finally {
      progress("");
      lock.current = false;
    }
  }
  const preference = prefs.save;
  function reorder(next?: string[]) {
    arrange(undefined);
    pending.current = undefined;
    if (!next || next.every((id, n) => ids[n] === id)) return;
    void run("正在排序", async () => {
      await library.reorderCategories(next);
      return "排序已保存";
    });
  }
  async function read(file: File) {
    const id = ++token.current;
    set({ kind: "reading" });
    fail("");
    tell("");
    done(undefined);
    try {
      const bytes = await file.arrayBuffer();
      if (id !== token.current) return;
      const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      const preview = describeFile(file.name, raw);
      // The schema checks the data URI. Decode each local photo before
      // offering to replace the library. Never fetch external covers here.
      if (preview.photos) {
        for (const item of JSON.parse(raw).items) {
          if (!item.imageDataUrl?.startsWith("data:")) continue;
          const image = new Image();
          image.src = item.imageDataUrl;
          await image.decode();
          if (id !== token.current) return;
        }
      }
      set({ kind: "preview", file: preview });
      pulse("Warning");
    } catch {
      if (id !== token.current) return;
      set(undefined);
      fail("无法恢复，本机数据未更改 · 重选文件");
      pulse("Warning");
    }
  }
  function restore(file: Preview) {
    void run("正在恢复，请勿关闭", async () => {
      await library.importBackup(file.json);
      setHaptics(file.settings.hapticsEnabled);
      restored(file.itemCount);
      set(undefined);
      done(file.itemCount);
      return "";
    });
  }
  const receipt = (
    <motion.div
      key={message}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.08 }}
      role="status"
      className={error ? "inlineError" : "feedback"}
    >
      {error ? <em>{error}</em> : busy || message}
    </motion.div>
  );
  const backup = () => run("正在导出", saveFile);
  const [page, navigate] = useState<Destination | undefined>(
    restoredCount === undefined ? undefined : "本地备份",
  );
  const origin = useRef<{ name: Destination; y: number } | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const quiet = useQuiet();
  function back() {
    if (lock.current || panel) return;
    fail("");
    tell("");
    navigate(undefined);
    pulse();
  }
  useBack(back, !!page);
  useLayoutEffect(() => {
    if (page) {
      window.scrollTo(0, 0);
      container.current?.querySelector("h1")?.focus({ preventScroll: true });
    } else if (origin.current) {
      const { name, y } = origin.current;
      window.scrollTo(0, y);
      container.current
        ?.querySelector<HTMLButtonElement>(`button[data-page="${name}"]`)
        ?.focus({ preventScroll: true });
      origin.current = null;
    }
  }, [page]);
  function link(name: Destination, hint?: string) {
    const Icon = destinations[name];
    return (
      <button
        className="preferenceLink"
        aria-label={name}
        data-page={name}
        onClick={() => {
          origin.current = { name, y: scrollY };
          pulse();
          navigate(name);
        }}
      >
        <Icon size={21} />
        <span>{name}</span>
        <small>{hint}</small>
        <ChevronRight size={18} />
      </button>
    );
  }
  return (
    <>
      <div ref={container} inert={active || !!busy}>
        <header>
          {page && (
            <button className="row preferenceBack" onClick={back}>
              <ChevronLeft size={20} />
              返回设置
            </button>
          )}
          <h1 tabIndex={-1}>{page ?? "设置"}</h1>
          {!page && <small className="versionSeal">记物 · {version}</small>}
        </header>
        {prefs.failed && (
          <em>
            未保存，已恢复原设置
            <button onClick={() => preference(prefs.failed!)}>重试</button>
          </em>
        )}

        <motion.div
          className="stack preferences"
          data-destination={page}
          key={page ?? "设置"}
          initial={quiet ? false : { opacity: 0.6, x: page ? 12 : -8 }}
          animate={{ opacity: 1, x: 0 }}
          transition={quiet ? { duration: 0 } : controlSpring}
        >
          {!page && (
            <>
              <section className="paper stack preferenceGroup">
                <h2>整理与显示</h2>
                <div className="between">
                  <b>外观</b>
                  {settings.themeMode === "system" && (
                    <small>
                      当前<span className="nightMode">暗色</span>
                      <span className="dayMode">浅色</span>
                    </small>
                  )}
                </div>
                <Choice
                  feedback={false}
                  label="外观"
                  style="sort appearance"
                  value={settings.themeMode}
                  options={[
                    [
                      "dark",
                      <>
                        {settings.themeMode === "dark" && <Check size={16} />}
                        暗色
                      </>,
                      "暗色",
                    ],
                    [
                      "light",
                      <>
                        {settings.themeMode === "light" && <Check size={16} />}
                        浅色
                      </>,
                      "浅色",
                    ],
                    [
                      "system",
                      <>
                        {settings.themeMode === "system" && <Check size={16} />}
                        跟随系统
                      </>,
                      "跟随系统",
                    ],
                  ]}
                  select={(v) => {
                    if (v !== settings.themeMode)
                      preference({ themeMode: v as AppSettings["themeMode"] });
                  }}
                />

                {link("手感与卡面", "触觉 · 货币符号")}
                {link(
                  "归属与分类",
                  data.owners.length +
                    " 个归属 · " +
                    categories.length +
                    " 个分类",
                )}
                <button
                  className="between feedbackToggle"
                  role="switch"
                  aria-checked={settings.investmentsEnabled}
                  onClick={() =>
                    preference({
                      investmentsEnabled: !settings.investmentsEnabled,
                    })
                  }
                >
                  启用投资持仓与净资产视图
                  <span className="preferenceSwitch">
                    <motion.span
                      initial={false}
                      transition={quiet ? { duration: 0 } : controlSpring}
                      animate={{ x: settings.investmentsEnabled ? 22 : 0 }}
                    />
                  </span>
                </button>
                <small>关闭后隐藏资产与持仓，保留本机数据</small>
              </section>
              <section className="paper stack preferenceGroup">
                <h2>数据与服务</h2>
                {link("本地备份", "导出 · 导入恢复")}
                {link("视觉服务", loadVisionConfig() ? "已配置" : "未配置")}
                {link("关于、隐私与更新")}
              </section>
            </>
          )}
          {page === "手感与卡面" && (
            <section className="paper stack">
              <button
                className="between feedbackToggle"
                role="switch"
                aria-label="触觉反馈"
                aria-checked={settings.hapticsEnabled}
                onClick={() =>
                  preference({ hapticsEnabled: !settings.hapticsEnabled })
                }
              >
                <span className="row">
                  <Vibrate size={20} />
                  触觉反馈
                </span>
                <span className="preferenceSwitch">
                  <motion.span
                    initial={false}
                    transition={quiet ? { duration: 0 } : controlSpring}
                    animate={{ x: settings.hapticsEnabled ? 22 : 0 }}
                  />
                </span>
              </button>
              <div className="between">
                <small>
                  {settings.hapticsEnabled
                    ? "在支持震动的 Android 设备上体验"
                    : "开启触觉反馈后可试震"}
                </small>
                <button
                  className="soft"
                  disabled={!settings.hapticsEnabled}
                  onClick={() => pulse("Medium")}
                >
                  试震一下
                </button>
              </div>
              <button
                className="between feedbackToggle"
                role="switch"
                aria-label="卡面工艺"
                aria-checked={settings.cardMaterialEnabled}
                onClick={() =>
                  preference({
                    cardMaterialEnabled: !settings.cardMaterialEnabled,
                  })
                }
              >
                卡面工艺
                <span className="preferenceSwitch">
                  <motion.span
                    initial={false}
                    transition={quiet ? { duration: 0 } : controlSpring}
                    animate={{ x: settings.cardMaterialEnabled ? 22 : 0 }}
                  />
                </span>
              </button>
              <small>
                关闭后，卡包与好物详情使用原始封面，保留每张卡的设置。
              </small>
              <b>货币符号</b>
              <small>
                仅自定义人民币 CNY 的显示符号 · {settings.currencySymbol}128.00
              </small>
              <Choice
                feedback={false}
                label="货币符号"
                style="sort"
                options={["¥", "$", "€", "£", "₩"].map((s) => [s, s])}
                value={settings.currencySymbol}
                select={(currencySymbol) => {
                  if (currencySymbol !== settings.currencySymbol)
                    preference({ currencySymbol });
                }}
              />
            </section>
          )}
          {page === "归属与分类" && (
            <>
              <Owners data={data} removed={ownerRemoved} />
              <section className="paper stack">
                <div className="between">
                  <h2>分类管理</h2>
                  <button
                    className="soft"
                    onClick={() =>
                      open({
                        kind: "edit",
                        category: {
                          id: crypto.randomUUID(),
                          builtin: false,
                          name: "",
                          icon: "digital",
                          color: "digital",
                          order:
                            categories.reduce(
                              (v, c) => Math.max(v, c.order),
                              6,
                            ) + 1,
                        },
                      })
                    }
                  >
                    <Plus size={18} />
                    新增分类
                  </button>
                </div>
                <div className="builtins">
                  {builtins.map((c) => (
                    <span className="row" key={c.id}>
                      <Mark id={c.id} />
                      {c.name}
                    </span>
                  ))}
                </div>
                <small>
                  内置分类固定 ·{" "}
                  {ids.length
                    ? "点名称编辑，拖动右侧手柄排序"
                    : "可添加自己的图标与配色"}
                </small>
                {!!list.length && (
                  <Reorder.Group
                    axis="y"
                    values={list}
                    onReorder={(next) => {
                      pending.current = next;
                      arrange(next);
                    }}
                  >
                    {list.map((id, n) => (
                      <CustomRow
                        key={id}
                        row={custom.find((c) => c.id === id)!}
                        index={n}
                        last={n === list.length - 1}
                        panel={open}
                        finish={(cancel) =>
                          reorder(cancel ? undefined : pending.current)
                        }
                        move={(step) => {
                          const next = [...ids];
                          next.splice(n, 1);
                          next.splice(n + step, 0, id);
                          reorder(next);
                        }}
                      />
                    ))}
                  </Reorder.Group>
                )}
              </section>
            </>
          )}
          {page === "本地备份" && (
            <section className="paper stack">
              <h2>备份这台设备</h2>
              <p>
                明文 JSON
                可含物品、分类、设置、照片、归属、标签、备注、账户、流水和本机推荐历史，请妥善保管。视觉服务凭据不随备份导出。
              </p>
              <small>{external} 张网络封面只保存地址，离线可能无法显示。</small>

              <button className="primary" onClick={backup}>
                <Download size={18} />
                导出 JSON
              </button>
              <h2>从备份恢复</h2>
              <small>选择文件后先核对内容，确认替换才会覆盖本机数据。</small>
              <button
                className="soft"
                onClick={() => {
                  pulse();
                  input.current?.click();
                }}
              >
                <Upload size={18} />
                导入恢复
              </button>
              <SessionFile
                hidden
                ref={input}
                type="file"
                accept="application/json,.json"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void read(f);
                }}
              />
              {!active && error && receipt}
              {count !== undefined && (
                <button className="soft" onClick={view}>
                  已恢复 {count} 件物品 · 查看物品库
                </button>
              )}
            </section>
          )}
          {page === "视觉服务" && <VisionSettings />}
          {page === "关于、隐私与更新" && (
            <section className="paper stack">
              <div className="updatePanel stack">
                <UpdateSettings
                  settings={settings}
                  change={preference}
                  open={openUpdate}
                />
              </div>
              <p>
                确认识图后图片会发往所配置的服务。Android 会联网检查 GitHub
                正式版本。普通封面、卡面和手工记录保存在本机。粘贴解析或手动刷新时读取公开商品信息。打开带链接的在役物品时会自动查价，间隔至少
                12
                小时。网络封面会向图片来源请求，原链接由浏览器打开。备份去向由你选择。
              </p>
              <small>
                未保存草稿和删除撤销仅本次会话有效，刷新或重启后失效。
              </small>
            </section>
          )}
        </motion.div>
      </div>
      {!active && !error && receipt}
      {panel && (
        <Layer label="管理本机数据" close={close}>
          <header>
            <h2>
              {panel.kind === "edit"
                ? ids.includes(panel.category.id)
                  ? "编辑分类"
                  : "新增分类"
                : target
                  ? "删除分类"
                  : "导入恢复"}
            </h2>
            <button disabled={!!busy} onClick={close}>
              取消
            </button>
          </header>
          <div className="stack body" inert={!!busy}>
            {panel.kind === "reading" && <p>正在校验备份…</p>}
            {panel.kind === "edit" && (
              <CategoryForm
                initial={panel.category}
                categories={categories}
                submit={(v) =>
                  run("正在保存", async () => {
                    await library.transaction(
                      "rw",
                      library.categories,
                      async () => {
                        const current = await library.categories.get(v.id);
                        if (
                          JSON.stringify(current) !==
                          JSON.stringify(
                            panel.category.name ? panel.category : undefined,
                          )
                        )
                          throw Error();
                        await library.saveCategory(v);
                      },
                    );
                    set(undefined);
                    return "分类已保存";
                  })
                }
              />
            )}
            {target && (
              <>
                <p>
                  删除「{target.name}」？其中 {affected}{" "}
                  件物品将移到「其他」，物品和照片都会保留。
                </p>
                <button
                  className="danger"
                  onClick={() =>
                    run(
                      "正在删除",
                      async () => {
                        await library.transaction(
                          "rw",
                          library.itemWriteTables,
                          async () => {
                            const current = await library.categories.get(
                              target.id,
                            );
                            const members = await library.items
                              .where("categoryId")
                              .equals(target.id)
                              .primaryKeys();
                            if (
                              JSON.stringify(current) !==
                                JSON.stringify(target) ||
                              JSON.stringify(members.sort()) !==
                                JSON.stringify(deletion.itemIds)
                            )
                              throw new StaleCategory();
                            if (affected)
                              await library.moveToOtherAndRemove(target.id);
                            else await library.removeCategory(target.id);
                          },
                        );
                        removed(target.id);
                        set(undefined);
                        return "分类已删除";
                      },
                      "Warning",
                    )
                  }
                >
                  {affected ? "移入其他并删除" : "删除分类"}
                </button>
              </>
            )}
            {panel.kind === "preview" && (
              <>
                <b>
                  {panel.file.name} · v{panel.file.version}
                </b>
                <small>{panel.file.time}</small>
                <h2>当前本机</h2>
                <Inventory
                  items={items.length}
                  categories={categories.length}
                  photos={photoCount(items)}
                  settings={settings}
                />
                <h2>备份内容</h2>
                <small>{panel.file.kinds}</small>
                <small>
                  {panel.file.ownerCount} 个归属 ·{" "}
                  {panel.file.version < 3
                    ? panel.file.itemCount + " 件将归入我的"
                    : "保留原归属"}
                </small>
                <Inventory
                  items={panel.file.itemCount}
                  categories={panel.file.categoryCount}
                  photos={panel.file.photos}
                  settings={panel.file.settings}
                />
                <p>
                  将覆盖本机物品、额度池、账户、流水、汇率、持仓、快照和设置。备份含明文个人数据，请妥善保管。
                </p>
                {(drafts > 0 || undo) && (
                  <em>
                    将清除 {drafts} 份未保存草稿及删除撤销记录，可取消返回处理。
                  </em>
                )}
                <button className="soft" onClick={backup}>
                  先备份
                </button>
                <button className="primary" onClick={() => restore(panel.file)}>
                  确认替换本机数据
                </button>
              </>
            )}
          </div>
          {receipt}
        </Layer>
      )}
    </>
  );
}
