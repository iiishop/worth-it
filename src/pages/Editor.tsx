import { FlowChoice } from "./FlowChoice";
import { actionLabel, makeFlow, flowNames } from "./flowDraft";
import { parseAmount } from "../services/shareText";
import { day } from "../domain/model";
import type { CashFlowRecord } from "../domain/cashflow";
import { Scenes, presets } from "./Quick";
import { Actions } from "../components/Actions";
import { OwnerChoice, Tags, useRecommendations } from "./Labels";
import { Scanner, type Inbox } from "./Scanner";
import { useContext, useLayoutEffect, useRef, useState } from "react";
import { Clipboard } from "@capacitor/clipboard";
import { Capacitor } from "@capacitor/core";
import {
  Check,
  ClipboardPaste,
  ImagePlus,
  Store,
  ChevronLeft,
} from "lucide-react";
import { motion } from "motion/react";
import { type CategoryRecord, type ItemRecord } from "../domain/model";
import { formatCurrency, currencyPrefix } from "../domain/currency";
import { cost } from "../domain/cost";
import { parseLink, extractShare } from "../services/linkParser";
import { pulse } from "../services/haptics";
import { compress } from "../services/photo";
import { useQuiet } from "../theme/motion";
import {
  Display,
  Choice,
  Cover,
  Mark,
  Money,
  ItemDaily,
  Original,
} from "../components/Parts";
import { Layer } from "../components/Layer";
import {
  adoptSource,
  previewShare,
  changesSource,
  needsSourceChoice,
  edit,
  recognize,
  statuses,
  validate,
  type Draft,
} from "./workflow";

type Change = (patch: Partial<Draft>) => void;
type Fields = {
  d: Draft;
  change: Change;
  today: string;
  errors: Record<string, string>;
};
export function Settlement({ d, change, today, errors }: Fields) {
  const currency =
    (d.base?.status === "sold" ? d.base.resaleCurrency : undefined) ??
    d.base?.currency ??
    d.baseCurrency;
  const symbol = useContext(Display).currencySymbol;
  if (d.status === "active")
    return d.base && d.base.status !== "active" ? (
      <p className="hint">恢复服役将清除结算日期与回血价，重新按今天计算。</p>
    ) : null;
  return (
    <>
      {d.status === "sold" && (
        <>
          {!d.unknown && (
            <label>
              回血价
              <input
                name="refund"
                inputMode="decimal"
                value={d.refund}
                placeholder={
                  currencyPrefix(currency, symbol) +
                  " " +
                  formatCurrency(0, currency)
                }
                onChange={(e) => change({ refund: e.target.value })}
              />
              <em>{errors.refund}</em>
            </label>
          )}
          <label className="row">
            <input
              type="checkbox"
              checked={d.unknown}
              onChange={(e) => change({ unknown: e.target.checked })}
            />
            未记录回血价，暂按 0 计算
          </label>
        </>
      )}
      <label>
        {d.status === "sold"
          ? "售出日"
          : d.status === "finished"
            ? "用完日"
            : "退役日"}
        <input
          name="end"
          type="date"
          value={d.end}
          min={d.date}
          max={today}
          onChange={(e) => change({ end: e.target.value })}
        />
        <em>{errors.end}</em>
      </label>
    </>
  );
}
type Props = {
  inbox: Inbox;
  draft: Draft;
  categories: CategoryRecord[];
  today: string;
  close: (draft?: Draft) => void;
  saveFlow: (row: CashFlowRecord, rect: DOMRect) => void;
  save: (item: ItemRecord, rect: DOMRect) => Promise<boolean>;
  busy: boolean;
  error: string;
};
export function Editor({
  inbox,
  draft,
  categories,
  today,
  close,
  saveFlow,
  save,
  busy,
  error,
}: Props) {
  const [links, expand] = useState(false),
    [channelMenu, showChannels] = useState(false),
    [coverMenu, showCover] = useState(false);
  const [d, set] = useState(draft),
    [submitted, submit] = useState(false),
    [discard, confirm] = useState(false);
  const [photo, setPhoto] = useState(""),
    [pending, loading] = useState(false),
    [message, report] = useState(
      draft.share ? "已保留识别内容，可重新读取" : "",
    );
  const scanStop = useRef(() => {}),
    coverInput = useRef<HTMLInputElement>(null);
  const typing = useRef<number>(0);
  const link = useRef<AbortController | null>(null),
    sequence = useRef(draft.request),
    picture = useRef(0);
  const body = useRef<HTMLDivElement>(null);
  const shareBox = useRef<HTMLTextAreaElement>(null),
    quiet = useQuiet();
  const recommendations = useRecommendations(d);
  const matched = categories.find((c) => c.id === recommendations.category);
  const category = matched?.id ?? d.category;
  const {
    item,
    errors: all,
    preview,
  } = validate({ ...d, category, tags: recommendations.tags }, today);
  const { direction } = d.selection;
  const living = direction === "living";
  const amount = parseAmount(d.paid, d.baseCurrency);
  const flowErrors: Record<string, string> = {};
  if (!amount || amount < 0)
    flowErrors.paid =
      d.baseCurrency === "JPY"
        ? "请输入正整数日元"
        : "金额须大于零，最多两位小数";
  if (!day.safeParse(d.date).success || d.date > today)
    flowErrors.date = "请选择不晚于今天的日期";
  const problems = living ? all : flowErrors;
  const errors = submitted ? problems : {};
  const change: Change = (patch) => set((old) => edit(old, patch));
  function stop() {
    clearTimeout(typing.current);
    sequence.current++;
    link.current?.abort();
    link.current = null;
  }
  function cancel() {
    scanStop.current();
    stop();
    picture.current++;
  }
  useLayoutEffect(() => cancel, []);
  function leave() {
    if (busy) return;
    if (discard) {
      confirm(false);
      return;
    }
    cancel();
    close(d.manual.size || d.share || d.scan ? d : undefined);
  }
  const currency = d.base?.currency ?? d.baseCurrency;
  async function identify(text: string, typed = false) {
    stop();
    const n = sequence.current;
    const hints = extractShare(text);
    set((old) =>
      typed ? previewShare(old, n, text) : recognize(old, n, text),
    );
    report("");
    loading(!!hints.sourceUrl);
    if (typed) {
      loading(false);
      typing.current = window.setTimeout(() => identify(text), 350);
      return;
    }
    if (text.trim()) pulse("Light", "paste");
    if (!hints.sourceUrl) {
      if (text) report("未找到可打开的链接，可以继续填写");
      return;
    }
    const task = new AbortController();
    link.current = task;
    const result = await parseLink(text, task.signal, currency);
    if (task.signal.aborted || n !== sequence.current) return;
    set((old) => recognize(old, n, text, result));
    loading(false);
    if (result.status === "success") {
      report(result.imageUrl ? "已读取公开信息" : "已读取公开信息，没找到封面");
      pulse("Success", "parse");
    } else {
      report(
        {
          blocked: "平台需要登录或验证，已保留识别内容。",
          network: navigator.onLine
            ? "暂时无法读取页面，可手动填写"
            : "当前离线，可手动填写",
          timeout: "读取超时",
          no_metadata: "没找到封面和公开信息",
          no_url: "未找到可打开的链接",
          cancelled: "已停止读取",
        }[result.reason],
      );
      pulse("Warning", "parse");
    }
  }
  async function paste() {
    stop();
    loading(false);
    const ticket = sequence.current;
    try {
      const text = Capacitor.isNativePlatform()
        ? (await Clipboard.read()).value
        : await navigator.clipboard.readText();
      if (ticket === sequence.current && text) {
        expand(false);
        return identify(text);
      }
    } catch {
      /* Manual paste remains available. */
    }
    if (ticket === sequence.current) {
      report("请长按输入框粘贴");
      shareBox.current?.focus();
    }
  }
  async function pick(file: File) {
    const ticket = ++picture.current;
    setPhoto("正在压缩…");
    try {
      const image = await compress(file);
      if (ticket === picture.current) {
        change({ image });
        setPhoto("");
        pulse();
      }
    } catch {
      if (ticket === picture.current) setPhoto("选图失败，请重新选择");
    }
  }
  function persist(event: React.MouseEvent<HTMLButtonElement>) {
    if (busy) return;
    submit(true);
    const first = Object.keys(problems)[0];
    if (first) {
      const input = body.current?.querySelector<HTMLElement>(
        '[name="' + first + '"]',
      );
      input?.focus();
      input?.scrollIntoView({ block: "center" });
      return;
    }
    cancel();
    loading(false);
    setPhoto("");
    if (!living)
      return saveFlow(
        makeFlow(d, amount!, {
          baseCurrency: d.baseCurrency,
          currency,
          fxRateToBase: "1",
        }),
        event.currentTarget.getBoundingClientRect(),
      );
    void save(item, event.currentTarget.getBoundingClientRect());
  }
  const result = d.hints && "status" in d.hints ? d.hints : undefined;
  const suggestions = {
    name: d.hints?.title,
    channel: d.hints?.channel,
    image: result?.imageUrl,
    current:
      result?.currentPrice === undefined
        ? undefined
        : formatCurrency(result.currentPrice, currency),
  };
  const channels = [
    ...new Set([
      "淘宝",
      "京东",
      "拼多多",
      "闲鱼",
      "官网",
      "线下",
      "其他",
      d.channel,
    ]),
  ];
  useLayoutEffect(() => {
    const sheet = body.current?.closest<HTMLElement>(".sheet");
    if (!sheet) return;
    const ends = Array.from(
      sheet.querySelectorAll<HTMLElement>(":scope > header,:scope > footer"),
    );
    // Compact headers change their own height. Base the breakpoint on the
    // viewport and text scale so resizing the header cannot flip it back.
    const measure = () => {
      sheet.classList.toggle(
        "singleScroll",
        innerHeight <=
          Math.max(
            480,
            32 *
              parseFloat(getComputedStyle(document.documentElement).fontSize),
          ),
      );
      sheet.style.setProperty("--editor-header", ends[0].offsetHeight + "px");
    };
    const observer = new ResizeObserver(measure);
    ends.forEach((e) => observer.observe(e));
    window.addEventListener("resize", measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [discard]);
  const blocked = result?.status === "partial_blocked";
  const symbol = useContext(Display).currencySymbol;
  const fields = { d, change, today, errors };
  const dirty = d.manual.size > 0 || !!d.share || !!d.scan;
  const computed = preview ? cost(item, today) : undefined;
  return (
    <Layer label={d.base ? "编辑物品" : "记一物"} close={leave}>
      <div className="handle" />
      <header className="editorHeader">
        <button
          className="leaveDraft"
          aria-label="关闭"
          disabled={busy}
          onClick={leave}
        >
          <ChevronLeft size={18} />
          返回
        </button>
        <h2>{d.base ? "编辑物品" : "记一物"}</h2>
        {dirty && (
          <button
            aria-label="放弃草稿"
            className="discardDraft"
            disabled={busy}
            onClick={() => {
              scanStop.current();
              confirm(!discard);
            }}
          >
            清空草稿
          </button>
        )}
      </header>
      {discard ? (
        <section className="stack">
          <p>放弃会清空这份未保存的内容。</p>
          <button onClick={() => confirm(false)}>继续填写</button>
          <button
            className="danger"
            onClick={() => {
              cancel();
              close();
            }}
          >
            确认放弃
          </button>
        </section>
      ) : (
        <>
          <motion.div
            layoutScroll
            ref={body}
            onFocus={(e) => {
              if (e.target.matches("input,textarea")) pulse("Light", "field");
            }}
            data-filled={d.scan?.applied.join(",")}
            inert={busy}
            className="stack body"
          >
            {!d.base && (
              <FlowChoice
                value={d.selection}
                select={(selection) => {
                  cancel();
                  loading(false);
                  setPhoto("");
                  submit(false);
                  change({ selection });
                }}
              />
            )}
            {!living &&
              (d.name ||
                d.share ||
                d.scan ||
                d.image ||
                d.url ||
                d.current ||
                d.scene ||
                d.gift ||
                d.quantity ||
                d.status !== "active" ||
                d.manual.has("category") ||
                d.manual.has("channel")) && (
                <button
                  className="hint"
                  onClick={() => {
                    pulse();
                    change({
                      selection: { ...d.selection, direction: "living" },
                    });
                  }}
                >
                  保存流水将放弃本次物品内容 · 返回支出
                </button>
              )}
            {living && (
              <>
                {!d.base && (
                  <Choice
                    label="记录类型"
                    style="strip modes"
                    value={d.kind}
                    options={[
                      ["durable", "耐用品"],
                      ["consumable", "消耗品"],
                      ["instant", "即时消费"],
                    ]}
                    select={(kind) => change({ kind: kind as Draft["kind"] })}
                  />
                )}
                <Scanner
                  cover={
                    <button
                      type="button"
                      className="preview"
                      aria-label="封面操作"
                      onClick={() => {
                        pulse();
                        if (d.image) showCover(true);
                        else coverInput.current?.click();
                      }}
                    >
                      {d.image ? (
                        <Cover category={category} image={d.image} preview />
                      ) : (
                        <span>添加封面</span>
                      )}
                      <ImagePlus size={18} />
                    </button>
                  }
                  linkEntry={
                    <button
                      type="button"
                      className="soft linkEntry"
                      aria-expanded={links}
                      onClick={() => {
                        expand(!links);
                        pulse();
                      }}
                    >
                      <ClipboardPaste size={18} />
                      <span>粘贴商品链接</span>
                    </button>
                  }
                  d={d}
                  set={set}
                  inbox={inbox}
                  cancelRef={scanStop}
                  replace={() => coverInput.current?.click()}
                />
                {links && (
                  <Actions title="粘贴商品链接" close={() => expand(false)}>
                    <section className="paste">
                      <label className="pasteLabel" htmlFor={"share-" + d.id}>
                        粘贴链接或分享口令自动识别
                      </label>
                      <div className="row">
                        <textarea
                          ref={shareBox}
                          rows={2}
                          id={"share-" + d.id}
                          placeholder="粘贴链接或分享口令自动识别"
                          aria-label="粘贴链接或分享口令自动识别"
                          value={d.share}
                          onPaste={(e) => {
                            e.preventDefault();
                            expand(false);
                            void identify(
                              e.clipboardData.getData("text/plain"),
                            );
                          }}
                          onChange={(e) => void identify(e.target.value, true)}
                        />
                        <button className="soft" onClick={paste}>
                          <ClipboardPaste size={18} />
                          粘贴
                        </button>
                      </div>
                      {d.share && !quiet && message !== "已停止读取" && (
                        <i key={d.request} className="shine" />
                      )}
                    </section>
                    <small>粘贴后会读取商品公开信息</small>
                  </Actions>
                )}
                <section
                  hidden={!message && !d.share && !pending}
                  className={blocked ? "hint" : "progress"}
                  aria-live="polite"
                >
                  {!d.share && !message && (
                    <small>粘贴后会读取商品公开信息</small>
                  )}
                  {d.hints && (
                    <small>
                      已识别{d.hints.channel} {d.hints.title}
                    </small>
                  )}
                  {pending ? (
                    <div className="between">
                      正在读取公开信息
                      <button
                        onClick={() => {
                          stop();
                          loading(false);
                          report("已停止读取");
                        }}
                      >
                        停止
                      </button>
                    </div>
                  ) : (
                    message && (
                      <motion.div
                        key={message}
                        initial={quiet ? false : { opacity: 0, y: 4 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ duration: 0.16 }}
                      >
                        {result?.status === "success" && <Check size={16} />}
                        {message}
                      </motion.div>
                    )
                  )}
                  {d.hints?.sourceUrl && (
                    <div className="row wrap">
                      <Original label="打开原页" url={d.hints.sourceUrl} />
                      {!pending && (
                        <button onClick={() => identify(d.share)}>重试</button>
                      )}
                      <button
                        onClick={() =>
                          body.current
                            ?.querySelector<HTMLInputElement>(
                              "input[name=paid]",
                            )
                            ?.focus()
                        }
                      >
                        手动填价
                      </button>
                    </div>
                  )}
                  {needsSourceChoice(d) && d.hints?.sourceUrl ? (
                    <div>
                      <p>
                        {result &&
                        result.currentPrice === undefined &&
                        !result.imageUrl
                          ? "新链接未读取到价格和图片，采用后会移除旧来源的参考价和网络封面。手动填写的内容与本地照片保留。"
                          : "识别链接不同，采用后将更换来源并更新关联的参考价和网络封面。"}
                      </p>
                      <button
                        className="soft"
                        onClick={() => {
                          set(adoptSource);
                          pulse();
                        }}
                      >
                        采用新链接 · {d.hints.sourceUrl}
                      </button>
                    </div>
                  ) : (
                    Object.entries(suggestions).map(([k, v]) =>
                      v && v !== d[k as keyof Draft] ? (
                        <button
                          key={k}
                          onClick={() => {
                            if (k !== "current") return change({ [k]: v });
                            set((old) => {
                              const manual = new Set(old.manual);
                              manual.delete("current");
                              return {
                                ...old,
                                current: v,
                                stamp: Date.now(),
                                manual,
                              };
                            });
                          }}
                        >
                          采用识别值 · {k === "image" ? "封面" : v}
                        </button>
                      ) : null,
                    )
                  )}
                  {(
                    [
                      [
                        "文案价",
                        currency === "CNY" ? d.hints?.priceHint : undefined,
                      ],
                      ["参考现价", result?.currentPrice],
                    ] as const
                  ).map(
                    ([label, value]) =>
                      value !== undefined && (
                        <div className="between" key={label}>
                          <span>
                            {label} <Money currency={currency} value={value} />
                          </span>
                          <button
                            onClick={() => {
                              change({ paid: formatCurrency(value, currency) });
                              pulse();
                            }}
                          >
                            填入购入价
                          </button>
                        </div>
                      ),
                  )}
                </section>
                <div className="row identity">
                  <label className="grow">
                    物品名称
                    <input
                      name="name"
                      value={d.name}
                      placeholder="这件物品叫什么？"
                      onCompositionStart={() => change({ name: d.name })}
                      onChange={(e) => change({ name: e.target.value })}
                    />
                    <em>{errors.name}</em>
                  </label>
                </div>
                <input
                  hidden
                  ref={coverInput}
                  type="file"
                  accept="image/*"
                  aria-label="从相册选图"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (file) void pick(file);
                  }}
                />
                {coverMenu && (
                  <Actions title="封面操作" close={() => showCover(false)}>
                    <button
                      className="soft"
                      onClick={() => {
                        showCover(false);
                        coverInput.current?.click();
                      }}
                    >
                      <ImagePlus />
                      从相册换图
                    </button>
                    <button
                      className="danger"
                      onClick={() => {
                        showCover(false);
                        picture.current++;
                        change({ image: "" });
                        setPhoto("");
                      }}
                    >
                      移除封面
                    </button>
                  </Actions>
                )}
                {photo && (
                  <div className="row">
                    <small>{photo}</small>
                    {photo === "正在压缩…" && (
                      <button
                        onClick={() => {
                          picture.current++;
                          setPhoto("");
                        }}
                      >
                        取消选图
                      </button>
                    )}
                  </div>
                )}
                {d.kind === "instant" && (
                  <>
                    <Scenes
                      value={d.scene}
                      select={(scene) =>
                        change({
                          scene,
                          ...(!d.name ||
                          (d.scene && d.name === presets[d.scene])
                            ? { name: presets[scene] }
                            : {}),
                        })
                      }
                    />
                    <label>
                      时间（选填）
                      <input
                        type="time"
                        name="time"
                        value={d.time}
                        onChange={(e) => change({ time: e.target.value })}
                      />
                      <em>{errors.time}</em>
                    </label>
                  </>
                )}
                {d.kind === "consumable" && (
                  <label>
                    数量
                    <input
                      placeholder="如 3 盒"
                      value={d.quantity}
                      onChange={(e) => change({ quantity: e.target.value })}
                    />
                  </label>
                )}
                {d.kind === "durable" && (
                  <>
                    <button
                      className="soft"
                      role="switch"
                      aria-checked={d.gift}
                      onClick={() => {
                        pulse();
                        change({ gift: !d.gift });
                      }}
                    >
                      收到的礼物 <span className="toggle" />
                    </button>
                    {d.gift && (
                      <label>
                        谁送的
                        <input
                          placeholder="选填"
                          value={d.from}
                          onChange={(e) => change({ from: e.target.value })}
                        />
                      </label>
                    )}
                  </>
                )}
              </>
            )}
            <div className="pair">
              <label>
                {!living ? "金额" : d.kind === "instant" ? "实付" : "购入价格"}
                <input
                  name="paid"
                  inputMode="decimal"
                  placeholder={
                    currencyPrefix(currency, symbol) +
                    " " +
                    formatCurrency(0, currency)
                  }
                  disabled={living && d.kind === "durable" && d.gift}
                  value={
                    living && d.kind === "durable" && d.gift
                      ? formatCurrency(0, currency)
                      : d.paid
                  }
                  onChange={(e) => change({ paid: e.target.value })}
                />
                <em>{errors.paid}</em>
              </label>
              <label>
                {living ? "购买日期" : "交易日期"}
                <input
                  name="date"
                  type="date"
                  value={d.date}
                  onChange={(e) => change({ date: e.target.value })}
                />
                <em>{errors.date}</em>
              </label>
            </div>
            {living && (
              <div>
                <div className="between categoryChannel">
                  <span>分类</span>
                  <button
                    type="button"
                    aria-label={"购买渠道 · " + d.channel}
                    aria-haspopup="dialog"
                    className="soft"
                    onClick={() => {
                      pulse();
                      showChannels(true);
                    }}
                  >
                    <Store size={16} />
                    渠道 · {d.channel} ⌄
                  </button>
                </div>
                {channelMenu && (
                  <Actions title="购买渠道" close={() => showChannels(false)}>
                    <Choice
                      label="渠道"
                      options={channels.map((c) => [
                        c,
                        <>
                          <Store size={16} />
                          {c}
                        </>,
                      ])}
                      value={d.channel}
                      select={(channel) => {
                        change({ channel });
                        showChannels(false);
                      }}
                    />
                  </Actions>
                )}
                {matched && (
                  <small role="status">
                    已为你自动匹配分类 · {matched.name}
                  </small>
                )}
                <Choice
                  label="分类"
                  style="chips"
                  options={categories.map((c) => [
                    c.id,
                    <>
                      <Mark id={c.id} />
                      {c.name}
                    </>,
                  ])}
                  value={category}
                  select={(category) => change({ category })}
                />
              </div>
            )}
            <div>
              归属
              <OwnerChoice
                value={d.ownerId}
                select={(ownerId) => change({ ownerId })}
              />
            </div>
            <Tags
              {...(living ? recommendations : { tags: d.tags })}
              change={(tags) => change({ tags })}
            />
            {living && d.kind !== "instant" && (
              <>
                <div>
                  状态
                  <Choice
                    label="状态"
                    style="chips"
                    options={Object.entries({
                      ...statuses,
                      active: d.kind === "consumable" ? "在用" : "服役中",
                    }).filter(
                      ([key]) =>
                        key === "active" ||
                        (d.kind === "consumable"
                          ? key === "finished"
                          : key !== "finished"),
                    )}
                    value={d.status}
                    select={(status) =>
                      change({ status: status as Draft["status"] })
                    }
                  />
                </div>
                <Settlement {...fields} />
              </>
            )}
            {living && d.kind === "durable" && (
              <>
                <label>
                  参考现价
                  <input
                    name="current"
                    inputMode="decimal"
                    placeholder="可选"
                    value={d.current}
                    onChange={(e) =>
                      change({ current: e.target.value, stamp: undefined })
                    }
                  />
                  <em>{errors.current}</em>
                  {d.stamp !== undefined && (
                    <small>采集于 {new Date(d.stamp).toLocaleString()}</small>
                  )}
                </label>
                <label>
                  商品链接
                  <input
                    name="url"
                    type="url"
                    placeholder="https://"
                    value={d.url}
                    onChange={(e) => {
                      stop();
                      loading(false);
                      report("");
                      change({ url: e.target.value });
                    }}
                  />
                  <em>{errors.url}</em>
                  {changesSource(d) && (
                    <small>
                      保存后会移除旧来源的参考价和网络封面，保留本次手填内容和本地照片。
                    </small>
                  )}
                </label>
              </>
            )}
            <label>
              备注
              <textarea
                value={d.note}
                placeholder="可选"
                onChange={(e) => change({ note: e.target.value })}
              />
            </label>
          </motion.div>
          <footer>
            {error && <em role="alert">{error}</em>}
            <div className="between">
              <div>
                {direction !== "living" ? (
                  <>
                    <small>{flowNames[d.selection[direction]]}</small>
                    <div>
                      <Money value={amount} />
                    </div>
                  </>
                ) : d.kind === "instant" ? (
                  <>
                    <small>记入账本 · {item.tags.length} 个标签</small>
                    <Money
                      currency={currency}
                      value={preview ? item.purchasePrice : undefined}
                    />
                  </>
                ) : (
                  <>
                    <small>预计日均</small>
                    <div>
                      {computed?.days === 0 ? (
                        "待生效 · 0 天"
                      ) : computed ? (
                        <ItemDaily {...computed} />
                      ) : (
                        <>—</>
                      )}
                    </div>
                  </>
                )}
              </div>
              <button
                className="primary"
                disabled={busy || photo === "正在压缩…"}
                onClick={persist}
              >
                {busy
                  ? "保存中…"
                  : !living
                    ? actionLabel(d.selection)
                    : d.kind === "instant"
                      ? "记一笔"
                      : d.kind === "consumable"
                        ? "保存消耗品"
                        : "保存"}
              </button>
            </div>
          </footer>
        </>
      )}
    </Layer>
  );
}
