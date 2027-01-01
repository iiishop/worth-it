import { ItemPurchase, type RefundAction } from "./ItemPurchase";
import {
  InfrequentTimeline,
  InfrequentPreview,
} from "../components/InfrequentTimeline";
import { sameItem } from "../domain/model";
import { milestone } from "../domain/milestone";

import type { InfrequentPeriod } from "../domain/infrequentWeight";
import { useMaterial } from "../graphics/useMaterial";

import { useDraftQuotes } from "../components/Exchange";
import { JournalDetail, type BatchAction } from "./Journal";
import { Actions } from "../components/Actions";
import { Labels, Tags, Valuation } from "./Labels";
import { parseAmount } from "../services/shareText";
import { computeItemValuation } from "../domain/valuation";
import {
  currencyPrefix,
  formatCurrency,
  purchase,
  convert,
  resaleLock,
} from "../domain/currency";
import { VisionPrompt, VisionPicker } from "./Vision";
import type { VisionConfig } from "../services/vision/types";
import { prepareVisionImage } from "../services/vision/imagePrep";
import { runVisionTask } from "../services/vision/client";
import { scanFailure } from "../services/photo";
import { itemPriceTask } from "../services/visionTasks/itemPriceTask";
import { useContext, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  Copy,
  Ellipsis,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { Clipboard } from "@capacitor/clipboard";
import type { ItemRecord } from "../domain/model";
import { cost } from "../domain/cost";
import {
  maybeAutoRefreshPrice,
  refreshPriceNow,
  type recordPrice,
} from "../services/priceTracker";
import { historyForItem } from "../domain/priceHistory";
import { isDurable } from "../domain/model";
import { PriceTrendChart } from "../components/PriceTrendChart";
import { MilestoneProgress } from "../components/MilestoneProgress";

import { pulse } from "../services/haptics";
import { chineseDate } from "../components/Parts";
import { Layer } from "../components/Layer";
import {
  groupedAmount,
  Badge,
  Cover,
  Mark,
  Display,
  Money,
  ItemDaily,
  Original,
} from "../components/Parts";
import { Settlement } from "./Editor";
import {
  edit,
  endDate,
  startDraft,
  statuses,
  validate,
  type Draft,
} from "./workflow";

type Props = {
  sourceOwner?: string;
  refund: RefundAction;
  updateUsage: (
    before: ItemRecord,
    periods: ItemRecord["infrequentPeriods"],
    undoing?: boolean,
  ) => Promise<boolean>;
  usageUndo?: ItemRecord;
  materialEnabled?: boolean;
  source?: string;
  items: ItemRecord[];
  action: BatchAction;
  item: ItemRecord;
  today: string;
  category: string;
  busy: boolean;
  error: string;
  hasDraft: boolean;
  close: () => void;
  open: (id: string) => void;
  openEditor: () => void;
  write: (
    before: ItemRecord,
    after?: ItemRecord,
    source?: Parameters<typeof recordPrice>[2],
  ) => Promise<boolean>;
};
function Comparison({ item, today }: { item: ItemRecord; today: string }) {
  const c = cost(item, today);
  return (
    <div>
      <Money value={c.net} />
      <p>{c.days} 天</p>
      <ItemDaily {...c} />
    </div>
  );
}
export function Detail({
  sourceOwner,
  refund,
  materialEnabled = true,
  source,
  items,
  action,
  item,
  today,
  category,
  busy,
  error,
  hasDraft,
  close,
  open,
  openEditor,
  write,
  updateUsage,
  usageUndo,
}: Props) {
  const hasMaterial = materialEnabled && isDurable(item) && !!item.imageDataUrl;
  const [settled, setSettled] = useState(false);
  const material = useMaterial(
    hasMaterial && settled,
    item.imageDataUrl,
    undefined,
    item.cardFinish,
    (cardFinish) =>
      write(item, {
        ...item,
        cardFinish,
        updatedAt: Math.max(Date.now(), item.updatedAt + 1),
      }),
    "detail",
  );
  const [quick, change] = useState<{
    base: ItemRecord;
    tags?: string[];
    price?: string;
    candidate?: {
      value: number;
      at: number;
      source: "auto_fetch" | "screenshot_ocr";
    };
  }>();
  const manualPrice = quick && parseAmount(quick.price, quick.base.currency);
  async function update() {
    if (!quick) return;
    const { base, price, tags, candidate } = quick;
    if (price && manualPrice === undefined) return;
    const now = Math.max(Date.now(), base.updatedAt + 1);
    if (
      await write(
        base,
        {
          ...base,
          updatedAt: now,
          ...(candidate
            ? {
                currentPrice: candidate.value,
                currentPriceUpdatedAt: candidate.at,
              }
            : tags
              ? { tags }
              : {
                  currentPrice: manualPrice,
                  currentPriceUpdatedAt: price ? now : undefined,
                  ...(!price &&
                  !base.priceHistory?.length &&
                  base.currentPrice !== undefined
                    ? { priceHistory: historyForItem(base) }
                    : {}),
                }),
        },
        candidate?.source ?? (price ? "manual" : undefined),
      )
    ) {
      change(undefined);
      if (candidate) report("现价已更新");
    }
  }
  const {
    currencySymbol,
    baseCurrency,
    rates = {},
    dates = {},
  } = useContext(Display);

  const [touched, touch] = useState(false);
  const [more, menu] = useState(false),
    [d, set] = useState<Draft>();
  const [reading, loading] = useState(false),
    [notice, report] = useState(""),
    [copy, setCopy] = useState("");
  const request = useRef<AbortController | null>(null),
    timer = useRef<number>(0),
    copies = useRef(0);
  const activeGift = item.isReceivedGift && item.status === "active";
  const c = cost(item, today),
    url = item.sourceUrl;
  const panel = useRef<HTMLDivElement>(null);
  const autoPending = useRef(!hasDraft);
  const [pendingImage, chooseImage] = useState<File | string>();
  function cancelVision() {
    request.current?.abort();
    loading(false);
    report("已停止识别");
  }
  function stop() {
    chooseImage(undefined);
    autoPending.current = false;
    request.current?.abort();
    report("");
    change(undefined);
    loading(false);
  }
  useLayoutEffect(
    () => () => {
      request.current?.abort();
      copies.current++;
      clearTimeout(timer.current);
    },
    [],
  );
  const { sale } = useDraftQuotes(d);
  const next = d && validate(d, today, { sale: sale?.rate });
  useLayoutEffect(() => {
    if (d) panel.current?.scrollIntoView({ block: "nearest" });
  }, [!!d, next?.preview]);
  const [usageEdit, setUsageEdit] = useState<{
    base: ItemRecord;
    day: string;
    draft: InfrequentPeriod;
  }>();
  function back() {
    if (busy) return;
    if (more) menu(false);
    else if (quick) change(undefined);
    else if (usageEdit) setUsageEdit(undefined);
    else if (d) set(undefined);
    else {
      stop();
      close();
    }
  }
  function editor() {
    stop();
    menu(false);
    set(undefined);
    openEditor();
  }
  function begin(status: ItemRecord["status"]) {
    stop();
    pulse();
    change(undefined);
    touch(false);
    set({ ...startDraft(today, item), status, end: today });
  }
  // Detail is keyed by item. A manual action during entry owns the request.
  function entered() {
    // First WebGL presentation can block the compositor. Fly the original
    // cover, then mount the finish independently of automatic price checks.
    setSettled(true);
    if (!autoPending.current) return;
    autoPending.current = false;
    if (url && !hasDraft && item.status === "active" && isDurable(item))
      void refresh(true);
  }
  async function refresh(automatic = false) {
    if (!url || (!automatic && (reading || busy))) return;
    stop();
    const task = new AbortController();
    request.current = task;
    if (!automatic) {
      loading(true);
      pulse();
    }
    try {
      const result = automatic
        ? await maybeAutoRefreshPrice(item, Date.now(), task.signal)
        : await refreshPriceNow(item, task.signal, true);
      if (task.signal.aborted) return;
      if (result.status === "preview") {
        change({
          base: result.base,
          candidate: {
            value: result.currentPrice,
            at: result.at,
            source: "auto_fetch",
          },
        });
      } else if (result.status === "blocked_or_unavailable") {
        report("暂时取不到现价，可截图识别或手动改价");
        if (!automatic) pulse("Warning");
      } else if (!automatic && result.status !== "cancelled")
        report("记录已改变，请重试");
    } catch {
      if (!task.signal.aborted) report("现价未更新，请重试");
    } finally {
      if (!task.signal.aborted) loading(false);
    }
  }
  async function scan(config: VisionConfig, selected: File | string) {
    if (!pendingImage || reading) return;
    request.current?.abort();
    report("");
    const task = new AbortController();
    request.current = task;
    loading(true);
    try {
      const prepared = await prepareVisionImage(selected, task.signal);
      const value = await runVisionTask(
        itemPriceTask(item.currency),
        prepared,
        { config, signal: task.signal },
      );
      if (task.signal.aborted) return;
      if (value === null) report("未识别到明确价格或币种不符，请手动改价");
      else {
        chooseImage(undefined);
        change({
          base: item,
          candidate: { value, at: Date.now(), source: "screenshot_ocr" },
        });
      }
    } catch (e) {
      if (!task.signal.aborted) report(scanFailure(e));
    } finally {
      if (!task.signal.aborted) loading(false);
    }
  }
  async function copyLink() {
    if (copy === "已复制" || copy === "复制中") return;
    setCopy("复制中");
    const n = ++copies.current;
    clearTimeout(timer.current);
    try {
      await Clipboard.write({ string: url });
      if (n !== copies.current) return;
      pulse();
      setCopy("已复制");
      timer.current = window.setTimeout(() => setCopy(""), 1500);
    } catch {
      if (n === copies.current) {
        setCopy("请长按选择链接");
        pulse("Warning");
      }
    }
  }

  const date = endDate(item);
  function targetFor(infrequentPeriods: ItemRecord["infrequentPeriods"]) {
    const goal = milestone(
      { ...item, infrequentPeriods },
      today,
      baseCurrency === "JPY" ? 0 : 2,
    );
    return goal && "nextTargetCents" in goal ? goal.nextTargetCents : undefined;
  }
  const target = targetFor(item.infrequentPeriods);
  const usageContext = {
    observation: {
      purchaseDate: item.purchaseDate,
      today,
      endedOn: date,
      netCents: c.net,
      targetCents: target ?? 1,
    },
    hideGoal: target === undefined,
    history: item.infrequentPeriods ?? [],
    busy: busy || !!d || !!quick || hasDraft,
    formatAmount: (n: number) => {
      const prefix = currencyPrefix(baseCurrency, currencySymbol);
      if (n > 0 && n < 1)
        return "< " + prefix + formatCurrency(1, baseCurrency);
      return (
        (n < 0 ? "−" : "") +
        prefix +
        groupedAmount(Math.round(Math.abs(n)), baseCurrency)
      );
    },
  };
  function editUsage(draft: InfrequentPeriod) {
    stop();
    pulse();
    setUsageEdit({ base: item, day: today, draft });
  }
  async function saveUsage(periods: InfrequentPeriod[]) {
    if (await updateUsage(usageEdit?.base ?? item, periods))
      setUsageEdit(undefined);
  }
  const purchaseRecord = (
    <ItemPurchase
      key={JSON.stringify([
        item.id,
        item.createdAt,
        item.ownerId,
        item.purchasePrice,
        item.purchaseDate,
        item.currency,
        item.baseCurrency,
        item.fxRateToBase,
        item.potBalanceId,
      ])}
      {...{ item, busy, refund, sourceOwner }}
    />
  );
  const candidate = quick?.candidate;
  const value = candidate
    ? { ...quick.base, currentPrice: candidate.value }
    : item;
  const estimated = computeItemValuation(
    value,
    today,
    rates,
  )?.estimatedDailyCostCents;
  const compare = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (candidate) compare.current?.scrollIntoView({ block: "nearest" });
  }, [candidate]);
  return (
    <Layer
      detail
      // Leaving with More still open means the record was removed. The
      // live list can still contain its old card until the next DB emission.
      source={more ? undefined : source}
      itemId={item.id}
      onEntered={entered}
      label="物品详情"
      close={back}
    >
      <div className="handle" />
      <header>
        <button aria-label="返回" onClick={back}>
          <ArrowLeft />
        </button>
        <span className="grow" />
        <button disabled={busy} onClick={editor}>
          {hasDraft ? "继续填写" : "编辑"}
        </button>
        <button
          disabled={busy}
          aria-expanded={more}
          aria-label="更多"
          onClick={() => {
            stop();
            menu(!more);
            pulse();
          }}
        >
          <Ellipsis />
        </button>
      </header>
      {more && (
        <Actions title="更多操作" close={() => menu(false)}>
          {url ? (
            <>
              <Original url={url} />
              <button className="soft" onClick={copyLink}>
                <Copy size={16} />
                {copy || "复制链接"}
              </button>
              {copy === "请长按选择链接" && <p>{url}</p>}
            </>
          ) : (
            <button onClick={editor}>编辑补充链接</button>
          )}
          <p>删除「{item.name}」后可在提示中撤销，刷新后失效</p>
          <button
            className="danger"
            disabled={busy}
            onClick={() => write(item)}
          >
            <Trash2 size={18} />
            删除
          </button>
          <button onClick={() => menu(false)}>取消</button>
          {error && <em>{error}</em>}
        </Actions>
      )}
      {item.itemKind !== "instant" && (
        <Cover
          anchor="photo"
          category={item.categoryId}
          image={item.imageDataUrl}
        >
          {material.canvas}
        </Cover>
      )}
      <h1 data-anchor="title" tabIndex={-1}>
        <span>{item.name}</span>
      </h1>
      {!isDurable(item) ? (
        <>
          {item.currency !== baseCurrency && (
            <small className="fxAmount">
              折合 <Money value={purchase(item)} /> · 已锁定 {item.fxRateToBase}
            </small>
          )}
          <JournalDetail {...{ item, today, action, items, open, busy }} />
          {purchaseRecord}
          {error && <em>{error}</em>}
        </>
      ) : (
        <section className="stack">
          <div className="row wrap">
            <Mark id={item.categoryId} />
            {category} · {statuses[item.status]}
            <Badge {...c} />
            {/* Image classification starts after entry and stops on exit.
                Keep its slot stable in both directions of the home transition. */}
            {material.controls ??
              (source === "home" && hasMaterial && (
                <button disabled aria-hidden style={{ visibility: "hidden" }}>
                  卡面工艺
                </button>
              ))}
          </div>
          <div className="dailyPair">
            {" "}
            <div className="display">
              <small>
                <span>
                  {activeGift
                    ? item.currentPrice === undefined
                      ? "收礼"
                      : "参考现价"
                    : item.status === "sold"
                      ? "净日均"
                      : "全额摊销日均"}{" "}
                  ·{" "}
                </span>
                <span data-anchor="days">陪伴 {c.days} 天</span>
              </small>
              {activeGift ? (
                <span data-anchor="metric">
                  {item.currentPrice === undefined ? (
                    "价值未填"
                  ) : (
                    <Money currency={item.currency} value={item.currentPrice} />
                  )}
                </span>
              ) : c.days ? (
                <span data-anchor="metric">
                  <ItemDaily {...c} />
                </span>
              ) : (
                <small>待生效</small>
              )}
            </div>
          </div>
          {item.isReceivedGift && (
            <div className="row wrap">
              <Labels item={item} />
              <small>{chineseDate(item.purchaseDate)} 收到</small>
            </div>
          )}
          {purchaseRecord}
          {!item.isReceivedGift && <Labels item={item} />}
          <dl className="costFacts">
            {activeGift && !!c.days && (
              <>
                <dt>持有日均</dt>
                <dd>
                  <ItemDaily {...c} />
                </dd>
              </>
            )}
            <dt>{item.isReceivedGift ? "实付" : "购入价"}</dt>
            <dd>
              <Money currency={item.currency} value={item.purchasePrice} />
            </dd>
            {!activeGift && (
              <>
                <dt>回血价</dt>
                <dd>
                  <Money
                    currency={
                      item.status === "sold"
                        ? (item.resaleCurrency ?? item.currency)
                        : item.currency
                    }
                    value={
                      item.status === "sold" ? item.resalePrice : undefined
                    }
                  />
                </dd>
              </>
            )}
            <dt>净成本</dt>
            <dd>
              <Money value={c.net} />
            </dd>
          </dl>
          {item.currency !== baseCurrency && (
            <small>
              折合 <Money value={purchase(item)} /> · 购入锁定 · 1{" "}
              {item.currency} = {item.fxRateToBase} {baseCurrency}
            </small>
          )}
          {item.status === "sold" &&
            item.resalePrice !== undefined &&
            resaleLock(item)?.currency !== baseCurrency && (
              <small>
                回血折合{" "}
                <Money value={convert(item.resalePrice, resaleLock(item)!)} /> ·{" "}
                {item.soldDate} 已锁定 {resaleLock(item)?.fxRateToBase}
              </small>
            )}
          <MilestoneProgress
            item={value}
            today={today}
            currencySymbol={currencySymbol}
            marketRate={rates[item.currency]}
            baseCurrency={baseCurrency}
          />
          {!!c.days &&
            (!date || date <= today) &&
            (usageEdit ? (
              !sameItem(usageEdit.base, item) || usageEdit.day !== today ? (
                <div role="alert">
                  记录或日期已改变，请重新选择时段。
                  <button
                    className="soft"
                    onClick={() => setUsageEdit(undefined)}
                  >
                    返回时段
                  </button>
                </div>
              ) : (
                <InfrequentPreview
                  {...usageContext}
                  targetFor={targetFor}
                  draft={usageEdit.draft}
                  onChange={(draft) => setUsageEdit({ ...usageEdit, draft })}
                  onCancel={() => setUsageEdit(undefined)}
                  onConfirm={saveUsage}
                />
              )
            ) : (
              <>
                <InfrequentTimeline
                  {...usageContext}
                  onEdit={editUsage}
                  onApply={saveUsage}
                  onAdd={(id) =>
                    editUsage({
                      id,
                      mode: "log",
                      startDate: date ?? today,
                      endDate: date ?? today,
                    })
                  }
                />
                {usageUndo && (
                  <button
                    className="soft"
                    disabled={busy}
                    onClick={() =>
                      updateUsage(item, usageUndo.infrequentPeriods, true)
                    }
                  >
                    撤销时段更改
                  </button>
                )}
              </>
            ))}
          <div className="reference" data-edit={!!quick}>
            <div className="valuePanel" ref={compare}>
              {isDurable(item) && (url || reading) && (
                <button
                  className="refresh soft"
                  data-reading={reading}
                  aria-label={reading ? "停止" : "刷新现价"}
                  disabled={busy || !!d || !!quick || hasDraft}
                  onClick={
                    reading
                      ? pendingImage
                        ? cancelVision
                        : stop
                      : () => refresh()
                  }
                >
                  <RefreshCw size={16} />
                  {reading && "停止"}
                </button>
              )}
              <dl>
                <dt>参考现价</dt>
                <dd>
                  <Money currency={item.currency} value={item.currentPrice} />
                  {item.currentPrice !== undefined &&
                    item.currency !== baseCurrency && (
                      <small className="fxAmount">
                        ≈{" "}
                        <Money
                          value={convert(item.currentPrice, {
                            ...item,
                            fxRateToBase:
                              rates[item.currency] ?? item.fxRateToBase,
                          })}
                        />{" "}
                        · {dates[item.currency] ?? "购入锁值"}
                      </small>
                    )}
                </dd>
              </dl>
              <Valuation item={value} today={today} />
              {!item.isReceivedGift && value.status === "active" && (
                <div className="estimate">
                  <small>{candidate ? "采用后 · " : ""}估算折旧日均</small>
                  <Money
                    daily
                    value={
                      estimated == null
                        ? undefined
                        : Math.sign(estimated) * Math.round(Math.abs(estimated))
                    }
                  />
                  {estimated != null && estimated < 0 && (
                    <small>现价高于购入价，尚未卖出</small>
                  )}
                </div>
              )}
              {item.currentPriceUpdatedAt !== undefined && (
                <small>
                  更新于{" "}
                  {new Date(item.currentPriceUpdatedAt).toLocaleString(
                    "zh-CN",
                    { dateStyle: "long", timeStyle: "short" },
                  )}
                </small>
              )}
              {url && <small>联网读取{item.channel}公开价</small>}
              {notice && notice !== "结算已更新" && (
                <small
                  className={
                    notice.startsWith("暂时") ? "toast quoteNotice" : undefined
                  }
                  role="status"
                >
                  {notice}
                </small>
              )}
              {!quick ? (
                <div className="row wrap">
                  <button
                    disabled={!isDurable(item) || busy || hasDraft || !!d}
                    onClick={() => {
                      stop();
                      change({
                        base: item,
                        price:
                          item.currentPrice === undefined
                            ? ""
                            : formatCurrency(item.currentPrice, item.currency),
                      });
                    }}
                  >
                    {url ? "手动改价" : "更新现价"}
                  </button>
                  <VisionPicker
                    label="选择商品截图"
                    disabled={
                      !isDurable(item) ||
                      busy ||
                      hasDraft ||
                      !!d ||
                      (reading && !pendingImage)
                    }
                    begin={() => {
                      if (!pendingImage) stop();
                      else if (reading) cancelVision();
                    }}
                    select={(file) => {
                      stop();
                      chooseImage(file);
                    }}
                    fail={report}
                  >
                    截图识别
                  </VisionPicker>
                  {pendingImage && (
                    <VisionPrompt
                      input={pendingImage}
                      busy={reading}
                      send={scan}
                      cancel={cancelVision}
                      dismiss={stop}
                    />
                  )}
                  {url && notice.startsWith("暂时取不到") && (
                    <Original url={url} label="去原 App 查看" />
                  )}
                </div>
              ) : (
                <>
                  {candidate ? (
                    <div className="pricePreview">
                      {candidate.source === "screenshot_ocr" && (
                        <small>截图识别 · 请核对价格</small>
                      )}
                      <div>
                        原现价{" "}
                        <Money
                          currency={quick.base.currency}
                          value={quick.base.currentPrice}
                        />
                      </div>
                      <div>
                        候选{" "}
                        <Money
                          currency={quick.base.currency}
                          value={candidate.value}
                        />
                      </div>
                      <small>
                        与原现价差额{" "}
                        <Money
                          currency={quick.base.currency}
                          value={
                            quick.base.currentPrice === undefined
                              ? undefined
                              : candidate.value - quick.base.currentPrice
                          }
                        />
                      </small>
                      <small>
                        与购入价差额{" "}
                        <Money
                          currency={quick.base.currency}
                          value={candidate.value - quick.base.purchasePrice}
                        />
                      </small>
                    </div>
                  ) : quick.tags ? (
                    <Tags
                      tags={quick.tags}
                      change={(tags) => change({ ...quick, tags })}
                    />
                  ) : (
                    <label>
                      现价 · 清空可移除
                      <input
                        inputMode="decimal"
                        value={quick.price}
                        onChange={(e) =>
                          change({ ...quick, price: e.target.value })
                        }
                      />
                    </label>
                  )}
                  <div className="between">
                    <button onClick={() => change(undefined)}>取消</button>
                    <button
                      className="primary"
                      disabled={
                        busy || (!!quick.price && manualPrice === undefined)
                      }
                      onClick={update}
                    >
                      {candidate
                        ? "采用现价"
                        : quick.tags
                          ? "保存标签"
                          : "保存现价"}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
          {isDurable(item) && (
            <PriceTrendChart
              currency={item.currency}
              key={item.updatedAt}
              history={historyForItem(item)}
              purchasePriceCents={item.purchasePrice}
            />
          )}
          <div className="provenance">
            <dl>
              <dt>{item.isReceivedGift ? "收到日期" : "购买日期"}</dt>
              <dd>{chineseDate(item.purchaseDate)}</dd>
              {date && (
                <>
                  <dt>{item.status === "sold" ? "售出日" : "退役日"}</dt>
                  <dd>{chineseDate(date)}</dd>
                </>
              )}
              {item.skuSpec && (
                <>
                  <dt>商品规格</dt>
                  <dd>{item.skuSpec}</dd>
                </>
              )}
              <dt>购买渠道</dt>
              <dd>{item.channel}</dd>
            </dl>
            {url && <Original url={url} />}
          </div>
          <div className="row wrap tagPanel">
            {item.tags.map((t) => (
              <small className="tag" key={t}>
                #{t}
              </small>
            ))}
            {!quick && (
              <>
                {" "}
                <button
                  disabled={busy || hasDraft || !!d}
                  onClick={() => {
                    stop();
                    change({ base: item, tags: item.tags });
                    requestAnimationFrame(() =>
                      compare.current?.scrollIntoView({ block: "center" }),
                    );
                  }}
                >
                  编辑标签
                </button>
              </>
            )}
          </div>
          {error && !more && <em role="alert">{error}</em>}
          {notice === "结算已更新" && <small role="status">{notice}</small>}
          {d && next ? (
            <div className="stack settlement" ref={panel}>
              <div className="stack settlementFields">
                <Settlement
                  sale={sale}
                  d={d}
                  change={(patch) => {
                    touch(true);
                    set(edit(d, patch));
                  }}
                  today={today}
                  errors={touched ? next.errors : {}}
                />
                {next.preview && (
                  <>
                    <small>净成本 · 陪伴 · 日均</small>
                    <div className="comparison">
                      <Comparison item={item} today={today} />→
                      <Comparison item={next.item} today={today} />
                    </div>
                  </>
                )}
              </div>
              <div className="settlementActions">
                <button disabled={busy} onClick={back}>
                  取消
                </button>
                <button
                  className="primary"
                  disabled={busy || Object.keys(next.errors).length > 0}
                  onClick={async () => {
                    if (await write(d.base!, next.item)) {
                      set(undefined);
                      report("结算已更新");
                    }
                  }}
                >
                  {busy
                    ? "保存中…"
                    : d.status === "sold"
                      ? "确认已出"
                      : d.status === "retired"
                        ? "确认退役"
                        : "确认恢复服役"}
                </button>
              </div>
            </div>
          ) : !c.days ? (
            <small>待生效 · 请先调整购买日期再结算</small>
          ) : hasDraft ? (
            <button className="soft" onClick={editor}>
              继续填写或放弃草稿后结算
            </button>
          ) : item.status === "active" ? (
            <div className="pair lifecycle">
              <button
                disabled={busy}
                className="soft"
                onClick={() => begin("sold")}
              >
                已出闲置
              </button>
              <button
                disabled={busy}
                className="soft"
                onClick={() => begin("retired")}
              >
                已退役
              </button>
            </div>
          ) : (
            <button
              disabled={busy}
              className="soft"
              onClick={() => begin("active")}
            >
              恢复服役中
            </button>
          )}
          {item.note && <p className="note">{item.note}</p>}
        </section>
      )}
    </Layer>
  );
}
