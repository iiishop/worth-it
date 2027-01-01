import {
  AccountPicker,
  usePayment,
  useSlots,
} from "../components/AccountPicker";
import { SessionFile } from "../components/PrivateSurface";
import { Rate, Unit, useDraftQuotes } from "../components/Exchange";
import { locks } from "./workflow";
import { resaleLock } from "../domain/currency";
import { parseAmount } from "../services/shareText";
import { FlowChoice } from "./FlowChoice";
import { actionLabel, makeFlow, flowNames } from "./flowDraft";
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
  Gift,
  CalendarDays,
  Layers,
  Ellipsis,
  Pencil,
  ClipboardPaste,
  CreditCard,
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
import { controlSpring, useQuiet } from "../theme/motion";
import {
  Display,
  chineseDate,
  Choice,
  Cover,
  Mark,
  Money,
  ItemDaily,
  Original,
} from "../components/Parts";
import { Layer } from "../components/Layer";
import {
  hasItemContent,
  selectCurrency,
  adoptSource,
  previewShare,
  changesSource,
  needsSourceChoice,
  needsRefundRate,
  edit,
  recognize,
  statuses,
  validate,
  type Draft,
} from "./workflow";

import "./editor.css";
import { GoodsDock, type GoodsTool } from "./GoodsDock";
import {
  GoodsAmount,
  GoodsEstimate,
  GiftEstimate,
  GiftFields,
} from "./GoodsEntry";

const entryNames = {
  durable: "记好物",
  instant: "日常收支",
  consumable: "消耗品",
};
const kindNames = {
  durable: "好物",
  instant: "日常支出",
  consumable: "消耗品",
};

type Change = (patch: Partial<Draft>) => void;
type Fields = {
  sale?: import("../services/exchange").Quote;
  d: Draft;
  change: Change;
  today: string;
  errors: Record<string, string>;
};
export function Settlement({ d, change, today, errors, sale }: Fields) {
  const currency = d.resaleCurrency ?? d.currency;
  const old = locks(d).sale;
  const refund = parseAmount(d.refund, currency);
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
            <>
              <div className="fxInput">
                <Unit
                  label="回血币种"
                  currency={currency}
                  select={(resaleCurrency) => change({ resaleCurrency })}
                />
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
              </div>
              <AccountPicker
                currency={currency}
                pot
                label="回血账户"
                value={d.resalePotId}
                select={(resalePotId) => change({ resalePotId })}
              />
              {!needsRefundRate(d) && (
                <Rate
                  currency={currency}
                  base={d.baseCurrency}
                  sale
                  amount={refund}
                  reference={sale}
                  manual={d.manualSale}
                  locked={old && resaleLock(old)?.fxRateToBase}
                  apply={(manualSale) => change({ manualSale })}
                />
              )}
              <small>
                {currency === "JPY" && "日元不使用小数 · "}
                确认后同步记入闲置回血
              </small>
            </>
          )}
          {needsRefundRate(d) && (
            <label>
              售出汇率 · 1 {currency} 折合多少 {d.baseCurrency}
              <input
                name="refundRate"
                inputMode="decimal"
                value={d.refundRate}
                placeholder="填售出日汇率"
                onChange={(e) => change({ refundRate: e.target.value })}
              />
              <em>{errors.refundRate}</em>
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
        <span className="calendar">
          <span aria-hidden>{chineseDate(d.end)}</span>
          <input
            name="end"
            type="date"
            value={d.end}
            min={d.date}
            max={today}
            onChange={(e) => change({ end: e.target.value })}
          />
        </span>
        <em>{errors.end}</em>
      </label>
    </>
  );
}
type Props = {
  openPool: () => void;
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
  openPool,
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
  const [switching, setSwitching] = useState(false);
  const scanStop = useRef(() => {}),
    coverInput = useRef<HTMLInputElement>(null);
  const typing = useRef<number>(0);
  const link = useRef<AbortController | null>(null),
    sequence = useRef(draft.request),
    picture = useRef(0);
  const body = useRef<HTMLDivElement>(null);
  const paid = useRef<HTMLInputElement>(null);
  const { currency, baseCurrency } = d;
  const foreign = currency !== baseCurrency;
  const { direction } = d.selection;
  const living = direction === "living";
  const goods =
    living && d.kind === "durable" && (!d.base || !!d.base.isReceivedGift);
  const importButton = useRef<HTMLButtonElement>(null);
  const [importHost, setImportHost] = useState<HTMLDivElement | null>(null);
  const gift = living && d.kind === "durable" && d.gift;
  const [tool, setTool] = useState<GoodsTool>();
  const [original, setOriginal] = useState<string>();
  const compact = goods && !!tool;
  const [thumbnail, setThumbnail] = useState(false);
  const smallCover = compact || thumbnail;
  const coverLayout = smallCover ? "thumbnail" : d.image ? "full" : "empty";
  useLayoutEffect(() => {
    if (!thumbnail) return;
    // A system picker has no web coordinates. Paint the selected file in
    // the in-app thumbnail first, then expand that same element.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setThumbnail(false));
    });
    return () => cancelAnimationFrame(frame);
  }, [thumbnail, d.image]);
  function finishTool() {
    if (
      document.activeElement instanceof HTMLInputElement &&
      body.current?.contains(document.activeElement)
    )
      document.activeElement.blur();
    setTool(undefined);
  }
  function correctAmount() {
    setTool("paid");
    paid.current?.focus({ preventScroll: true });
    paid.current?.select();
  }
  useLayoutEffect(() => {
    if (!goods || discard || (tool === "review" && !original))
      setTool(undefined);
    if (compact && tool !== "text") body.current?.scrollTo(0, 0);
  }, [goods, compact, tool, original, discard]);
  const side = direction === "income" ? "收款账户" : "付款账户";
  const key = side + currency;
  const choice = d.paymentChoices[key];
  const candidates =
    !gift && direction !== "income" && d.scan && !d.scan.photo
      ? (d.scan.paymentCandidates ?? [])
      : undefined;
  const potBalanceId = usePayment(
    currency,
    gift
      ? null
      : choice !== undefined
        ? choice
        : d.base
          ? (d.potBalanceId ?? null)
          : undefined,
    candidates,
  );
  const slots = useSlots();
  const payment = slots.find(
    (s) => s.currency === currency && s.id === potBalanceId,
  );
  const unavailable = !!potBalanceId && !payment;
  const suggested = choice === undefined && !d.base ? candidates : undefined;
  const daily = living && d.kind === "instant";
  const title = !living
    ? direction === "income"
      ? "记入账"
      : "非消费出账"
    : d.base
      ? "编辑" + kindNames[d.kind]
      : daily
        ? "日常支出"
        : "记" + kindNames[d.kind];
  const action =
    !living || daily
      ? actionLabel(d.selection)
      : d.kind === "consumable"
        ? "保存消耗品"
        : "保存";
  const [target, setTarget] = useState<Pick<Draft, "kind" | "selection">>();
  const amount = gift ? formatCurrency(0, currency) : d.paid;
  useLayoutEffect(() => {
    const input = paid.current;
    if (!input || goods) return;
    function fit() {
      if (!input?.clientWidth) return;
      // Measure at the preferred size so deletion and wider screens can grow it back.
      input.style.removeProperty("font-size");
      const width = input.clientWidth;
      const natural = input.scrollWidth;
      if (natural > width) {
        const size = parseFloat(getComputedStyle(input).fontSize);
        input.style.fontSize =
          Math.max(16, (size * (width - 4)) / natural) + "px";
      }
    }
    const observer = new ResizeObserver(fit);
    observer.observe(input);
    fit();
    return () => observer.disconnect();
  }, [amount, discard, goods]);
  const shareBox = useRef<HTMLTextAreaElement>(null),
    quiet = useQuiet();
  const recommendations = useRecommendations(d);
  const matched = categories.find((c) => c.id === recommendations.category);
  const category = matched?.id ?? d.category;
  const { purchase, sale } = useDraftQuotes(d);
  const {
    item,
    errors: all,
    preview,
  } = validate(
    {
      ...d,
      potBalanceId,
      gift,
      category,
      tags: recommendations.tags,
    },
    today,
    { purchase: purchase?.rate, sale: sale?.rate },
  );
  const pendingRate =
    foreign && !locks(d).purchase && !d.manualRate && !purchase;

  const problems: Record<string, string> = living ? all : {};
  if (!living) {
    if (all.currency) problems.currency = all.currency;
    if (all.paid || !item.purchasePrice)
      problems.paid = all.paid || "金额必须大于零";
    if (all.date || d.date > today) problems.date = "请选择不晚于今天的日期";
  }
  if (daily && problems.name) problems.name = "请选择场景或填写支出名称";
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
        if (goods && !quiet) setThumbnail(true);
        if (goods && !body.current?.querySelector("input:focus"))
          setTool(undefined);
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
      const details = input?.closest("details");
      if (details) details.open = true;
      input?.focus();
      input?.scrollIntoView({ block: "center" });
      return;
    }
    cancel();
    loading(false);
    setPhoto("");
    if (!living)
      return saveFlow(
        makeFlow({ ...d, potBalanceId }, item.purchasePrice, item),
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
        !goods &&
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
  }, [discard, goods]);
  const blocked = result?.status === "partial_blocked";
  const symbol = useContext(Display).currencySymbol;
  const { owners } = useContext(Display);
  const [picker, pickField] = useState<"分类" | "归属">();
  const fields = { sale, d, change, today, errors };
  const dirty = d.manual.size > 0 || !!d.share || !!d.scan;
  const computed = preview ? cost(item, today) : undefined;
  const previewDays =
    goods && !all.date && !all.currency && !d.paid && d.status === "active"
      ? cost(item, today).days
      : undefined;
  const discardButton = (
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
  );
  const identity = (
    <div className="row identity">
      <label className="grow">
        <span className={goods ? "sr-only" : undefined}>
          {daily ? "这笔支出" : kindNames[d.kind] + "名称"}
        </span>
        <input
          name="name"
          value={d.name}
          placeholder={
            goods
              ? "好物名称"
              : daily
                ? "填名称或选场景"
                : d.kind === "durable"
                  ? "例如 无线耳机"
                  : "例如 洗衣液"
          }
          onCompositionStart={() => change({ name: d.name })}
          onChange={(e) => change({ name: e.target.value })}
        />
        {goods && d.image && <Pencil size={14} />}
        <em>{errors.name}</em>
      </label>
    </div>
  );
  const spec = (
    <label>
      <span className={goods ? "sr-only" : undefined}>商品规格</span>
      <input
        name="skuSpec"
        value={d.skuSpec}
        placeholder="颜色、尺码或型号（选填）"
        onCompositionStart={() => change({ skuSpec: d.skuSpec })}
        onChange={(e) => change({ skuSpec: e.target.value })}
      />
    </label>
  );
  const cover = (
    <motion.button
      layout={goods && !quiet}
      layoutDependency={coverLayout}
      transition={controlSpring}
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
        <span>{daily ? "临时预览" : "本地封面"}</span>
      )}
      {goods && d.image ? (
        <span className="swap">
          <ImagePlus size={15} /> 换图
        </span>
      ) : (
        <ImagePlus size={18} />
      )}
    </motion.button>
  );
  const categoryButton = (
    <button
      className="selectRow"
      onClick={() => {
        pulse();
        pickField("分类");
      }}
    >
      <span className={goods && d.image ? "sr-only" : undefined}>分类 </span>
      <span>
        <Mark id={category} /> {categories.find((c) => c.id === category)?.name}{" "}
        ›
      </span>
    </button>
  );
  const dateField = (
    <label>
      {goods && <CalendarDays size={17} />}
      {gift ? "收到日期" : living && !daily ? "购买日期" : "交易日期"}
      <span className="calendar">
        <span aria-hidden>{chineseDate(d.date)}</span>
        <input
          name="date"
          type="date"
          onClick={
            goods
              ? (e) => {
                  e.preventDefault();
                  e.currentTarget.blur();
                  setTool("date");
                }
              : undefined
          }
          value={d.date}
          onChange={(e) => change({ date: e.target.value })}
        />
      </span>
      <em>{errors.date}</em>
    </label>
  );
  const unit = d.base ? (
    currencyPrefix(currency, symbol)
  ) : (
    <Unit
      symbol={goods ? currencyPrefix(currency, symbol) : undefined}
      label={living ? "购入币种" : "流水币种"}
      currency={currency}
      select={(code) => {
        stop();
        scanStop.current();
        loading(false);
        report("");
        set((old) => selectCurrency(old, code));
      }}
    />
  );
  const rate = (
    <Rate
      currency={currency}
      base={d.baseCurrency}
      amount={
        living && d.gift && d.kind === "durable"
          ? 0
          : parseAmount(d.paid, currency)
      }
      manual={d.manualRate}
      reference={purchase}
      locked={locks(d).purchase?.fxRateToBase}
      apply={(manualRate) => change({ manualRate })}
    />
  );
  const typeButton = !d.base && (
    <button
      className="selectRow editorType"
      aria-label="更换类型"
      aria-haspopup="dialog"
      onClick={() => {
        pulse();
        setTarget({ kind: d.kind, selection: d.selection });
      }}
    >
      {goods ? (
        <Ellipsis size={20} />
      ) : (
        <>
          更换类型
          <span>
            {living
              ? daily
                ? "入账、投资损益与非消费"
                : kindNames[d.kind]
              : flowNames[d.selection[direction]]}{" "}
            ›
          </span>
        </>
      )}
    </button>
  );
  const currentField = (
    <label className={gift && goods ? "giftPrice" : undefined}>
      {gift && goods ? "参考现价" : "参考现价 · " + currency}
      <input
        name="current"
        inputMode="decimal"
        placeholder="可选"
        value={d.current}
        onChange={(e) => change({ current: e.target.value, stamp: undefined })}
      />
      <em>{errors.current}</em>
      {d.stamp !== undefined && (
        <small>
          采集于{" "}
          {new Date(d.stamp).toLocaleString("zh-CN", {
            dateStyle: "long",
            timeStyle: "short",
          })}
        </small>
      )}
    </label>
  );
  const extras = (
    <>
      {" "}
      <button
        className="selectRow"
        onClick={() => {
          pulse();
          pickField("归属");
        }}
      >
        归属 <span>{owners.find((o) => o.id === d.ownerId)?.name} ›</span>
      </button>
      {picker && (
        <Actions title={picker} close={() => pickField(undefined)}>
          {picker === "分类" ? (
            <Choice
              label="分类"
              options={categories.map((c) => [
                c.id,
                <>
                  <Mark id={c.id} />
                  {c.name}
                </>,
              ])}
              value={category}
              select={(category) => {
                change({ category });
                pickField(undefined);
              }}
            />
          ) : (
            <OwnerChoice
              value={d.ownerId}
              select={(ownerId) => {
                change({ ownerId });
                pickField(undefined);
              }}
            />
          )}
        </Actions>
      )}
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
              select={(status) => change({ status: status as Draft["status"] })}
            />
          </div>
          <Settlement {...fields} />
        </>
      )}
      {living && d.kind === "durable" && (
        <>
          {!(goods && gift) && currentField}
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
    </>
  );
  return (
    <Layer label={title} close={compact ? finishTool : leave}>
      {!goods && <div className="handle" />}
      <header className={goods ? "editorHeader goodsHeader" : "editorHeader"}>
        <button
          className="leaveDraft"
          aria-label="关闭"
          disabled={busy}
          onClick={leave}
        >
          <ChevronLeft size={18} />
          {!goods && "返回"}
        </button>
        <h2>{title}</h2>
        {goods && (
          <div className="goodsEntryTools" inert={busy}>
            {tool && tool !== "paid" && (
              <button className="soft" onClick={finishTool}>
                完成
              </button>
            )}
            <div ref={setImportHost} />
            {!discard && typeButton}
          </div>
        )}
        {dirty && !goods && discardButton}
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
              if (!e.target.matches("input,textarea")) return;
              pulse("Light", "field");
              if (!goods) return;
              if (e.target === paid.current) setTool("paid");
              else if (
                e.target.closest(".goodsTicket") &&
                !e.target.matches("[type=date]")
              )
                setTool("text");
              else if (!e.target.matches("[type=date]")) setTool(undefined);
            }}
            onKeyDown={(event) => {
              if (
                compact &&
                event.key === "Enter" &&
                !event.nativeEvent.isComposing &&
                event.target instanceof HTMLInputElement &&
                event.target.type !== "date"
              ) {
                event.preventDefault();
                finishTool();
              }
            }}
            data-filled={d.scan?.applied.join(",")}
            inert={busy}
            className="stack body editorFields"
            data-kind={living ? d.kind : "flow"}
          >
            {!goods && (
              <div className="amountInput">
                <div className="paidUnit">
                  <label htmlFor="paid">
                    {living
                      ? "实付金额"
                      : direction === "income"
                        ? "收款金额"
                        : "出账金额"}
                    {d.base || currency === "CNY"
                      ? " · " + currencyPrefix(currency, symbol)
                      : ""}
                  </label>
                  {!d.base && unit}
                </div>
                <input
                  id="paid"
                  name="paid"
                  inputMode="decimal"
                  placeholder={
                    currencyPrefix(currency, symbol) +
                    " " +
                    formatCurrency(0, currency)
                  }
                  disabled={living && d.kind === "durable" && d.gift}
                  ref={paid}
                  value={amount}
                  onChange={(e) => change({ paid: e.target.value })}
                />
                <em>{errors.paid}</em>
                {currency === "JPY" && (
                  <small>
                    日元不使用小数
                    {d.paid.includes(".") && " · 请改金额或换回原币"}
                  </small>
                )}
                {rate}
              </div>
            )}
            {!goods && typeButton}
            {target && (
              <Actions
                title="更换类型"
                dismissLabel="取消"
                close={() => setTarget(undefined)}
              >
                <div className="editorTypes">
                  <FlowChoice
                    value={target.selection}
                    select={(selection) => setTarget({ ...target, selection })}
                  />
                  {target.selection.direction === "living" && (
                    <Choice
                      label="记录类型"
                      style="chips"
                      value={target.kind}
                      options={[
                        ["durable", "好物", "耐用品"],
                        ["consumable", "消耗品"],
                        ["instant", "日常支出", "即时消费"],
                      ]}
                      select={(kind) =>
                        setTarget({ ...target, kind: kind as Draft["kind"] })
                      }
                    />
                  )}
                </div>
                <small role="status">
                  切换不入账，金额和日期保留，请核对账户。关闭后从「
                  {entryNames[d.initialKind]}」续填。
                  {target.selection.direction !== "living" && hasItemContent(d)
                    ? "保存流水将放弃名称、图片等支出内容，保存前切回可恢复。"
                    : target.kind !== d.kind &&
                      "保存时仅保留新类型适用的内容，保存前切回可恢复。"}
                  {gift && "离开好物后不再按礼物计算。"}
                  {(pending || photo === "正在压缩…") && "未完成的读取将停止。"}
                </small>
                <button
                  className="primary"
                  onClick={() => {
                    pulse();
                    cancel();
                    loading(false);
                    setPhoto("");
                    submit(false);
                    change(
                      target.kind === d.kind
                        ? { selection: target.selection }
                        : target,
                    );
                    setTarget(undefined);
                    body.current?.scrollTo(0, 0);
                  }}
                >
                  确认切换
                </button>
              </Actions>
            )}
            {living && (
              <>
                {daily && (
                  <div className="editorScenes">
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
                  </div>
                )}
                {!goods && identity}
                <Scanner
                  triggerRef={importButton}
                  importHost={goods ? importHost : undefined}
                  onPreview={goods && !gift ? setOriginal : undefined}
                  cover={goods ? null : cover}
                  linkEntry={(close) => (
                    <button
                      type="button"
                      className="soft linkEntry"
                      aria-expanded={links}
                      onClick={() => {
                        close();
                        expand(true);
                        pulse();
                      }}
                    >
                      <ClipboardPaste size={18} />
                      <span>粘贴商品链接</span>
                    </button>
                  )}
                  d={d}
                  set={set}
                  inbox={inbox}
                  cancelRef={scanStop}
                  setSwitching={setSwitching}
                  replace={() => coverInput.current?.click()}
                />
                {goods && (
                  <>
                    <section
                      className="goodsTicket"
                      data-photo={!!d.image}
                      data-gift={gift}
                      data-compact={smallCover}
                    >
                      <div className="goodsIdentity">
                        {cover}
                        <motion.div
                          layout={quiet ? false : "position"}
                          layoutDependency={coverLayout}
                          transition={controlSpring}
                        >
                          {identity}
                          {spec}
                        </motion.div>
                        {d.image && categoryButton}
                      </div>
                      {!d.image && (
                        <div className="goodsSources">
                          <button onClick={() => expand(true)}>
                            <ClipboardPaste size={15} />
                            粘贴链接
                          </button>
                          <button onClick={() => importButton.current?.click()}>
                            订单图
                          </button>
                        </div>
                      )}
                      <motion.div
                        className="goodsPrice"
                        layout={quiet ? false : "position"}
                        layoutDependency={coverLayout}
                        transition={controlSpring}
                      >
                        <div className="goodsPaid">
                          {gift ? (
                            <strong>礼物价值</strong>
                          ) : (
                            <label htmlFor="paid">实付</label>
                          )}
                          <button
                            role="switch"
                            aria-label="收到的礼物"
                            aria-checked={gift}
                            onClick={() => {
                              pulse();
                              finishTool();
                              change({ gift: !d.gift });
                            }}
                          >
                            <Gift size={15} />
                            {gift ? "收礼 · 切回自购" : "收礼"}
                          </button>
                          {gift ? (
                            unit
                          ) : (
                            <GoodsAmount
                              input={paid}
                              value={amount}
                              prefix={unit}
                              placeholder={formatCurrency(0, currency)}
                              change={(paid) => change({ paid })}
                            />
                          )}
                        </div>
                        {gift && currentField}
                        {(d.scan || d.share) && (
                          <div className="between goodsReview">
                            <small>
                              {!gift && d.manual.has("paid") ? "已手改 · " : ""}
                              {!gift && d.scan?.fields.paid
                                ? "识别价 " +
                                  currencyPrefix(currency, symbol) +
                                  d.scan.fields.paid
                                : d.scan
                                  ? "识图"
                                  : "分享文案"}
                            </small>
                            {original && !gift && (
                              <button onClick={() => setTool("review")}>
                                核对原图
                              </button>
                            )}
                            {!gift && (
                              <button onClick={correctAmount}>核对实付</button>
                            )}
                            {d.share && (
                              <button onClick={() => expand(true)}>
                                查看文案
                              </button>
                            )}
                          </div>
                        )}
                        <em>{errors.paid}</em>
                        {currency === "JPY" && <small>日元不使用小数</small>}
                        {rate}
                        {dateField}
                        {gift && <GiftFields d={d} change={change} />}
                      </motion.div>
                      {gift ? (
                        <GiftEstimate
                          days={computed?.days}
                          amount={amount}
                          currency={currency}
                          value={all.current ? undefined : item.currentPrice}
                        />
                      ) : (
                        <GoodsEstimate
                          computed={computed}
                          previewDays={previewDays}
                        />
                      )}
                    </section>
                    {!d.image && categoryButton}
                  </>
                )}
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
                {!goods && d.kind === "durable" && (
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
                    {d.gift && <GiftFields d={d} change={change} />}
                  </>
                )}
                {living && !d.base && d.kind === "consumable" && (
                  <button
                    type="button"
                    className="soft"
                    disabled={busy}
                    onClick={() => {
                      leave();
                      openPool();
                    }}
                  >
                    储值额度池
                  </button>
                )}
                {!goods && (d.kind !== "instant" || d.skuSpec) && spec}
                <SessionFile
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
              </>
            )}
            {!goods && dateField}
            {living && (
              <>
                {matched && !goods && (
                  <small role="status">
                    已为你自动匹配分类 · {matched.name}
                  </small>
                )}
                {!goods && categoryButton}
              </>
            )}
            {!goods && extras}
            {living ? (
              <details className="extra">
                <summary>
                  {goods ? (
                    <>
                      <Layers size={17} /> 更多信息
                    </>
                  ) : (
                    "更多"
                  )}
                  <small>
                    {[
                      ...(goods
                        ? [
                            statuses[d.status],
                            owners.find((o) => o.id === d.ownerId)?.name,
                          ]
                        : []),
                      d.channel,
                      ...recommendations.tags,
                      d.note,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </small>
                </summary>
                <div className="stack">
                  {goods && extras}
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
                  <Tags
                    {...recommendations}
                    change={(tags) => change({ tags })}
                  />
                  <label>
                    备注
                    <textarea
                      value={d.note}
                      placeholder="可选"
                      onChange={(e) => change({ note: e.target.value })}
                    />
                  </label>
                </div>
                {goods && dirty && discardButton}
              </details>
            ) : (
              <>
                <Tags tags={d.tags} change={(tags) => change({ tags })} />
                <label>
                  备注
                  <textarea
                    value={d.note}
                    placeholder="可选"
                    onChange={(e) => change({ note: e.target.value })}
                  />
                </label>
              </>
            )}
          </motion.div>
          <footer className="editorFooter">
            {error && <em role="alert">{error}</em>}
            {d.base && potBalanceId !== d.base.potBalanceId && (
              <small>保存后会同步调整关联余额</small>
            )}
            {!goods && (
              <div className="editorSummary">
                <span>本地 {d.date || "请选择日期"}</span>
                {!living
                  ? flowNames[d.selection[direction]]
                  : daily
                    ? "记入账本"
                    : computed?.days === 0
                      ? "待生效 · 0 天"
                      : computed && (
                          <>
                            预计日均 <ItemDaily {...computed} />
                          </>
                        )}
              </div>
            )}
            <div className="quickCommit">
              <div className="quickPayment">
                <AccountPicker
                  currency={currency}
                  label={side}
                  disabled={gift}
                  value={potBalanceId}
                  candidates={suggested}
                  select={(id) =>
                    change({
                      paymentChoices: {
                        ...d.paymentChoices,
                        [key]: id ?? null,
                      },
                    })
                  }
                />

                <span
                  className="quickCard"
                  aria-hidden={!!slots.length || !!potBalanceId}
                >
                  {payment && <CreditCard size={22} />}
                  <span>
                    {gift ? (
                      "收礼不扣款"
                    ) : payment ? (
                      <>
                        <b>
                          <span>{payment.account.name}</span>
                          {payment.account.last4 &&
                            " ••" + payment.account.last4}
                        </b>
                        <small>
                          <span>{payment.pot.name}</span> · {currency}
                        </small>
                      </>
                    ) : unavailable ? (
                      "请重选账户"
                    ) : (
                      <>
                        只记账<small>不关联账户</small>
                      </>
                    )}
                    {suggested && !!slots.length && (
                      <small>{payment ? "截图建议" : "请手选账户"}</small>
                    )}
                  </span>
                </span>
              </div>
              <button
                className="primary"
                aria-label={action}
                disabled={
                  busy ||
                  unavailable ||
                  switching ||
                  pendingRate ||
                  photo === "正在压缩…"
                }
                onClick={persist}
              >
                <span>
                  {busy
                    ? "保存中…"
                    : action === "保存"
                      ? d.base
                        ? "保存修改"
                        : gift
                          ? "保存礼物"
                          : "保存好物"
                      : action}
                </span>
                {!gift && !all.paid && (
                  <small>
                    <Money
                      currency={currency}
                      value={item.purchasePrice}
                      sign={
                        item.purchasePrice
                          ? direction === "income"
                            ? "+"
                            : "−"
                          : undefined
                      }
                    />
                  </small>
                )}
              </button>
            </div>
            {goods && tool && tool !== "text" && (
              <GoodsDock
                busy={busy}
                tool={tool}
                paid={paid}
                date={d.date}
                today={today}
                source={original}
                select={(date) => {
                  change({ date });
                  finishTool();
                  pulse();
                }}
                edit={correctAmount}
                done={finishTool}
              />
            )}
          </footer>
        </>
      )}
    </Layer>
  );
}
