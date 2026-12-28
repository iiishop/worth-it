import {
  fromHundredths,
  formatCurrency,
  type Currency,
} from "../domain/currency";
import type {
  OrderScreenshotParseResult as Parsed,
  NormalizedBox,
  OrderCandidate,
} from "../services/orderScreenshotTypes";
import { library } from "../data/library";
import { SessionFile, usePrivatePortal } from "../components/PrivateSurface";
import { Display } from "../components/Parts";
import { Actions } from "../components/Actions";
import { createPortal } from "react-dom";
import {
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { Capacitor } from "@capacitor/core";
import { ScanLine, Camera, Images } from "lucide-react";
import {
  capturePhoto,
  recognizeText,
  type SharedScreenshot,
} from "../services/nativeScreenshot";
import { screenshotPrice } from "../services/screenshotPrice";
import { privateRows } from "../services/orderScreenshotPrivacy";
import { parseOrderScreenshot } from "../services/orderScreenshotParser";
import { cropThumbnail } from "../services/thumbnailCropper";
import { pulse } from "../services/haptics";
import {
  normalizeOcr,
  uprightSource,
  ocrInput,
  scanFailure,
  photoCover,
} from "../services/photo";
import { Layer } from "../components/Layer";
import {
  confirmScanPrice,
  scanChoice,
  applyScan,
  edit,
  type Draft,
} from "./workflow";
import { Crop, safe, type Source } from "./Crop";
type ScanMode = "order" | "photo" | "camera";
export type Inbox = {
  failed: boolean | string;
  clearError: () => void;
  release: () => void;
  initial?: SharedScreenshot;
  waiting?: SharedScreenshot;
  take: (later?: boolean) => void;
};
export function Scanner({
  d,
  set,
  inbox,
  cancelRef,
  replace,
  linkEntry,
  cover,
}: {
  cover: React.ReactNode;
  linkEntry: null | ((close: () => void) => React.ReactNode);
  d: Draft;
  set: Dispatch<SetStateAction<Draft>>;
  inbox: Inbox;
  cancelRef: { current: () => void };
  replace: () => void;
}) {
  const { categories } = useContext(Display);
  const [review, reviewing] = useState<{
    base: Parsed;
    current: Parsed;
    index?: number;
  }>();
  const [keep, retain] = useState(false);
  const [source, show] = useState<Source>(),
    [candidate, stage] = useState<{
      url: string;
      mode?: ScanMode;
      invalid?: boolean;
    }>(),
    [cropSource, cropFrom] = useState<Source>(),
    [running, run] = useState(false),
    [message, tell] = useState(""),
    [choose, pick] = useState(false),
    [modal, open] = useState(""),
    [later, defer] = useState(false);
  const active = useRef<AbortController | null>(null);
  const ticket = useRef(0),
    timer = useRef(0);
  const effects = useRef<AbortController | null>(null);
  const portal = usePrivatePortal();
  function highlight(id: number) {
    const effect = new AbortController();
    effects.current = effect;
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const cancel = () => effect.abort();
    const { signal } = effect;
    media.addEventListener("change", cancel, { signal });
    for (const event of [
      "scroll",
      "input",
      "pointerdown",
      "visibilitychange",
      "keydown",
    ])
      document.addEventListener(event, cancel, { capture: true, signal });
    requestAnimationFrame(() => {
      if (
        signal.aborted ||
        media.matches ||
        document.hidden ||
        id !== ticket.current
      )
        return cancel();
      const root = document.querySelector<HTMLElement>(
        ".layer:not([inert]) .body",
      );
      if (!root) return cancel();
      const clip = root.getBoundingClientRect();
      let order = 0;
      const animations: Animation[] = [];
      for (const key of [
        "image",
        "name",
        "storeName",
        "paid",
        "date",
        "category",
        "channel",
      ]) {
        if (!root.dataset.filled?.split(",").includes(key)) continue;
        const el = root.querySelector<HTMLElement>(
          key === "image"
            ? ".preview"
            : key === "category"
              ? '[aria-label="分类"]'
              : key === "channel"
                ? '[aria-label="渠道"]'
                : '[name="' + key + '"]',
        );
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (
          rect.top < Math.max(clip.top, 0) ||
          rect.bottom > Math.min(innerHeight, clip.bottom)
        )
          continue;
        animations.push(
          el.animate(
            [
              { outline: "2px solid var(--scan)", outlineOffset: "3px" },
              { outline: "2px solid transparent", outlineOffset: "0px" },
            ],
            { duration: 240, delay: order++ * 36 },
          ),
        );
      }
      signal.addEventListener(
        "abort",
        () => animations.forEach((a) => a.cancel()),
        { once: true },
      );
      void Promise.allSettled(animations.map((a) => a.finished)).then(cancel);
    });
  }
  function cancelScan() {
    effects.current?.abort();
    active.current?.abort();
    ticket.current++;
    clearTimeout(timer.current);
    run(false);
  }
  async function photograph() {
    cancelScan();
    pick(false);
    const id = ticket.current;
    try {
      const photo = await capturePhoto();
      if (photo && id === ticket.current) await start(photo, "camera");
    } catch (error) {
      if (id === ticket.current) tell(scanFailure(error));
    }
  }
  async function start(input: string | File, mode?: ScanMode) {
    cancelScan();
    const task = new AbortController();
    active.current = task;
    stage(undefined);
    pick(false);
    run(true);
    tell("正在本机识别");
    const id = ticket.current;
    timer.current = window.setTimeout(() => tell("仍在识别，可先手填"), 2000);
    try {
      let dataUrl =
        typeof input === "string" ? input : await ocrInput(input, task.signal);
      if (id !== ticket.current) return;
      stage({ url: dataUrl, mode });
      const inputResult = await recognizeText(
        { dataUrl, includeLabels: mode !== "order" },
        undefined,
        task.signal,
      );
      if (id !== ticket.current) return;
      if (!inputResult) throw { code: "OCR_BRIDGE" };
      if (inputResult.ocrComplete === false) throw { code: "OCR_ENGINE" };
      dataUrl = await uprightSource(dataUrl, inputResult);
      if (id !== ticket.current) return;
      const raw = normalizeOcr(inputResult);
      const privateBoxes = Array.from(privateRows(raw.lines), (r) => r.box);
      // Wallet lookup is optional. A failed lookup must not discard a valid
      // replacement scan or retain suggestions from the previous image.
      const context = await library
        .transaction("r", library.balanceTables, async () => ({
          currency: d.currency,
          accounts: await library.accounts.toArray(),
          pots: await library.pots.toArray(),
          balances: await library.potBalances.toArray(),
        }))
        .catch(() => undefined);
      if (id !== ticket.current) return;
      const original = parseOrderScreenshot(raw, context);
      if (original.nonTransaction) {
        stage((old) => old && { ...old, invalid: true });
        tell("帮助或示例页面，请换一张交易截图");
        return;
      }
      const result =
        mode === "photo"
          ? parseOrderScreenshot({ ...raw, lines: [] })
          : original;
      const currency = d.currency;
      const price = screenshotPrice(result, currency);
      if (mode === "order" && original.recognitionMode === "product_photo") {
        result.recognitionMode = "order_screenshot";
        result.name = null;
        result.suggestedCategoryId = null;
        result.imageLabels = [];
      }
      const photo = result.recognitionMode === "product_photo";
      // Confirming the system camera selects a photo, not a model label.
      // Never promote a text-bearing image or an anonymous gallery input.
      const captured = mode === "camera" && photo && raw.lines.length === 0;
      const crop =
        result.thumbnailCropBox && safe(result.thumbnailCropBox, privateBoxes)
          ? await cropThumbnail(
              dataUrl,
              result.thumbnailCropBox,
              result.recognitionMode,
            )
          : null;
      if (id !== ticket.current) return;
      // A pending image can be previewed or retried without becoming
      // the source of the accepted draft. Commit only after the last await.
      if (
        !captured &&
        !result.reviewReason &&
        !result.fieldReviews?.length &&
        !result.candidates?.length &&
        !result.name &&
        !result.channel &&
        price === null &&
        !result.purchaseDate
      ) {
        tell("没认清，请重选图片或手动填写");
        return;
      }
      const cover =
        !result.itemKind &&
        (captured ||
          (photo &&
            result.name &&
            raw.lines.length === 0 &&
            result.confidence >= 0.8))
          ? await photoCover(dataUrl)
          : crop?.dataUrl;
      if (id !== ticket.current) return;
      stage(undefined);
      retain(false);
      reviewing({ base: result, current: result });
      show({
        url: dataUrl,
        w: raw.imageWidth,
        h: raw.imageHeight,
        box:
          crop?.thumbnailCropBox ??
          (result.reviewCropBox && safe(result.reviewCropBox, privateBoxes)
            ? result.reviewCropBox
            : undefined),
        privateBoxes,
      });
      if (result.candidates?.length) {
        set((old) =>
          applyScan(
            old,
            {
              ...result,
              name: null,
              skuSpec: null,
              storeName: null,
              suggestedCategoryId: null,
              purchasePriceCents: null,
            },
            undefined,
            null,
          ),
        );
        tell(
          result.itemKind
            ? "发现多笔消费，请选择一笔"
            : "检测到多件商品，请选择一件",
        );
        return;
      }
      const blocked = result.fieldReviews?.find((r) =>
        ["unpaid", "partial_refund", "refunded", "ambiguous_unit"].includes(
          r.code,
        ),
      );
      if (blocked) {
        set((old) => applyScan(old, result, undefined, null));
        highlight(id);
        tell("本地离线 · 未填入实付金额");
        pulse("Warning", "scan");
        return;
      }
      if (result.reviewReason && !result.itemKind) {
        set((old) => applyScan(old, result, undefined, price));
        highlight(id);
        tell(
          result.reviewReason === "payment"
            ? "金额归属不明，请核对单件实付"
            : "检测到多件商品，请确认单品价格",
        );
        return;
      }
      set((old) => applyScan(old, result, cover, price));
      highlight(id);
      if (result.itemKind && price === null) {
        tell("本地离线 · 付款待核对，请确认实付金额");
        pulse("Warning", "scan");
        return;
      }
      tell(
        captured && !result.name
          ? "本地离线 · 已选照片，请填写名称和价格"
          : photo
            ? "本地离线 · 实物建议"
            : result.itemKind
              ? "本地离线 · " + (result.channel || "付款记录")
              : "本地离线 · 订单",
      );
      if (!document.hidden) pulse("Success", "scan");
    } catch (error) {
      if (id === ticket.current) {
        if ((error as { code?: string })?.code === "OCR_DECODE")
          stage((old) => old && { ...old, invalid: true });
        tell(scanFailure(error));
      }
    } finally {
      if (id === ticket.current) {
        clearTimeout(timer.current);
        run(false);
      }
    }
  }
  useLayoutEffect(() => {
    cancelRef.current = () => {
      cancelScan();
      stage(undefined);
      tell("");
    };
    if (inbox.initial) {
      void start(inbox.initial.dataUrl);
      inbox.release();
    }
    return () => {
      effects.current?.abort();
      active.current?.abort();
      ticket.current++;
      clearTimeout(timer.current);
    };
  }, []);
  const preview = candidate?.url || source?.url;
  const scan = d.scan;
  const native = Capacitor.getPlatform() === "android";
  const title =
    scan?.truncated && d.name === scan.fields.name && !d.manual.has("name");
  const waiting = inbox.waiting;
  const localReview = useRef(false);
  const receipt = useRef<HTMLDivElement>(null);
  const offer = useRef<HTMLDivElement>(null);
  // The body scrolls below the header on tall screens. In compact mode
  // the sheet itself scrolls and the sticky header stays in normal flow.
  // Reveal the leading action without moving focus or interrupting typing.
  useLayoutEffect(() => {
    if (localReview.current) {
      localReview.current = false;
      if (!running && !waiting) return;
    }
    const body = (offer.current ?? receipt.current)?.closest<HTMLElement>(
      ".body",
    );
    if (!body) return;
    const scroller = body.closest<HTMLElement>(".singleScroll") ?? body;
    const input = body.querySelector<HTMLElement>(
      "input:focus, textarea:focus",
    );
    if (!input) {
      scroller.scrollTop = 0;
      return;
    }
    // Keep the active field below the receipt even when the automatic
    // values disappear and the cover and name exchange positions.
    const bar = receipt.current;
    if (!bar || getComputedStyle(bar).position !== "sticky") return;
    const field = input.getBoundingClientRect();
    const top = bar.getBoundingClientRect().bottom + 6;
    const bottom = scroller.getBoundingClientRect().bottom - 6;
    if (field.top < top) scroller.scrollTop += field.top - top;
    else if (field.bottom > bottom) scroller.scrollTop += field.bottom - bottom;
  }, [waiting, running, message, review?.index]);
  return (
    <>
      {inbox.failed && (
        <div className="hint" role="alert">
          部分图片未接收，
          {typeof inbox.failed === "string"
            ? inbox.failed
            : "请处理待办后逐张重选"}
          <button
            onClick={() => {
              inbox.clearError();
              pick(true);
            }}
          >
            重新选图
          </button>
          <button onClick={inbox.clearError}>知道了</button>
        </div>
      )}
      {waiting && !later && (
        <div ref={offer} className="hint scanOffer">
          收到图片 · {d.base?.name ?? "当前草稿"}
          <div className="row wrap">
            <button
              onClick={() => {
                void start(waiting.dataUrl);
                inbox.take();
              }}
            >
              用于当前草稿
            </button>
            <button
              onClick={() => {
                defer(true);
                inbox.take(true);
              }}
            >
              先完成这件
            </button>
            <button onClick={() => inbox.take()}>忽略</button>
          </div>
        </div>
      )}
      <div className="scanTools">
        <div className="coverAction">
          {cover}
          {running && (
            <span className="laser">
              <i />
              <b />
            </span>
          )}
        </div>
        <button
          className="soft"
          aria-expanded={choose}
          onClick={() => {
            pick(!choose);
            pulse();
          }}
        >
          <ScanLine size={20} />
          导入链接或图片
        </button>

        <small>
          {native
            ? "纯本地离线识别，截图不离开手机"
            : "离线识图仅限 Android · 网页可选封面并手填"}
        </small>
        {choose && (
          <Actions title="导入链接或图片" close={() => pick(false)}>
            {linkEntry?.(() => pick(false))}
            <h2>订单截图 / 拍物识图</h2>
            {native ? (
              <div className="stack">
                <label className="upload">
                  <Images />
                  从相册选图
                  <SessionFile
                    type="file"
                    accept="image/*"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (file) void start(file);
                    }}
                  />
                </label>
                <button className="upload" onClick={photograph}>
                  <Camera />
                  拍实物
                </button>
                <small>无法拍照时可从相册选图</small>
              </div>
            ) : (
              <button
                onClick={() => {
                  pick(false);
                  replace();
                }}
              >
                选封面
              </button>
            )}
          </Actions>
        )}
      </div>
      {(message || scan) && (
        <div
          ref={receipt}
          className="scanReceipt"
          data-ready={!!scan}
          data-feedback={!!message && !message.startsWith("本地离线")}
        >
          <div className="row">
            {preview && (
              <button
                aria-label="核对原图"
                className="scanPreview"
                onClick={() => open("view")}
              >
                <img src={preview} alt="" />
              </button>
            )}
            <div className="grow">
              <strong role="status">
                {message || "已保留识别内容，重裁需重选原图"}
                {!running &&
                  !candidate &&
                  scan?.payment &&
                  !(
                    review?.base.candidates?.length &&
                    review.index === undefined
                  ) &&
                  !d.name.trim() &&
                  " · 请补充名称"}
              </strong>
              {running ? (
                <button
                  onClick={() => {
                    cancelScan();
                    tell("已停止识别");
                  }}
                >
                  停止识别
                </button>
              ) : (
                <>
                  {candidate && (
                    <button
                      onClick={() =>
                        candidate.invalid
                          ? pick(true)
                          : start(candidate.url, candidate.mode)
                      }
                    >
                      {candidate.invalid ? "换图" : "重试识图"}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
          {!running && !candidate && scan?.orderTotalCents !== undefined && (
            <small>
              订单实付 ¥{(scan.orderTotalCents / 100).toFixed(2)} ·
              仅供参考，请核对单件实付
            </small>
          )}
          {!running &&
            candidate &&
            scan &&
            message &&
            !message.startsWith("本地离线") && (
              <small>未替换 · 已保留原草稿</small>
            )}
          {!running && scan && (!message || message.startsWith("本地离线")) && (
            <>
              <small>
                已填{" "}
                {scan.applied.filter((k) => k !== "image" && !d.manual.has(k))
                  .length +
                  Number(
                    !!d.time && !d.manual.has("time") && d.kind === "instant",
                  )}{" "}
                项{!d.image && d.kind !== "instant" ? " · 没找到商品图" : ""}
                {d.manual.has("paid") &&
                  d.paid &&
                  (d.kind === "instant"
                    ? " · 保留了手填的实付金额"
                    : " · 保留了手填的购入价")}
              </small>
              {title && (
                <div className="titleCheck">
                  <button
                    className="hint"
                    onClick={() => {
                      const el = document.querySelector<HTMLInputElement>(
                        ".layer:not([inert]) input[name=name]",
                      );
                      el?.focus();
                      el?.setSelectionRange(d.name.length, d.name.length);
                    }}
                  >
                    标题不完整 · 补全
                  </button>
                  {scan.modelHints.map((h) => (
                    <button
                      key={h}
                      onClick={() =>
                        set((old) => edit(old, { name: old.name + " " + h }))
                      }
                    >
                      图中有 {h} · 加到名称
                    </button>
                  ))}
                  <button
                    onClick={() => set((old) => edit(old, { name: old.name }))}
                  >
                    保留原名
                  </button>
                </div>
              )}
              {Object.entries(scan.fields).map(
                ([k, v]) =>
                  d[k as keyof Draft] !== v && (
                    <button
                      key={k}
                      onClick={() => set((old) => edit(old, { [k]: v }))}
                    >
                      {k === "storeName" ? "采用识图商户" : "采用识图值"} ·{" "}
                      {k === "image"
                        ? "封面"
                        : k === "category"
                          ? (categories.find((c) => c.id === v)?.name ?? "其他")
                          : v}
                    </button>
                  ),
              )}
              {!keep && (d.url || d.current) && (
                <div className="hint">
                  请核对原关联与现价
                  <button onClick={() => retain(true)}>保留原关联</button>
                  <button
                    onClick={() => {
                      set((old) =>
                        edit(old, {
                          url: "",
                          current: "",
                          source: { url: "", confirmed: false },
                          image: old.image.startsWith("data:") ? old.image : "",
                        }),
                      );
                    }}
                  >
                    清除原链接与参考价
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
      {source && review && scan && !running && !candidate && (
        <ScanReview
          url={source.url}
          result={review.current}
          currency={d.currency}
          index={review.index}
          key={review.index}
          confirmed={
            !!d.paid && scan.fields.paid === d.paid && !d.manual.has("paid")
          }
          select={(item, i) => {
            localReview.current = true;
            const next = scanChoice(review.base, item);
            reviewing({ base: review.base, current: next, index: i });
            set((old) => applyScan(old, next));
            tell(
              next.purchasePriceCents === null
                ? "请核对单件实付"
                : "本地离线 · 已选择第 " + (i + 1) + " 项",
            );
            pulse();
          }}
          confirm={
            !d.paid && !d.manual.has("paid")
              ? () => {
                  localReview.current = true;
                  set((old) => confirmScanPrice(old, review.current));
                  tell("本地离线 · 已确认币种与金额");
                  pulse();
                }
              : undefined
          }
        />
      )}
      {source && !scan?.payment && (
        <div className="row wrap scanActions">
          <button onClick={() => cropFrom(source)}>
            {d.image ? "微调裁剪" : source.box ? "确认首件封面" : "手动裁剪"}
          </button>
          <button onClick={replace}>重新换图</button>
          <button
            onClick={() => start(source.url, scan?.photo ? "order" : "photo")}
          >
            {scan?.photo ? "改为订单" : "改为实物"}
          </button>
        </div>
      )}

      {cropSource &&
        createPortal(
          <Crop
            source={cropSource}
            close={(image) => {
              if (image) set((old) => edit(old, { image }));
              cropFrom(undefined);
            }}
          />,
          portal,
        )}
      {modal === "view" &&
        createPortal(
          <Layer label="核对原图" close={() => open("")}>
            <div className="body">
              <img src={preview} alt="当前识图原图" />
            </div>
            <footer>
              <button onClick={() => open("")}>返回填写</button>
            </footer>
          </Layer>,
          portal,
        )}
    </>
  );
}

// Clip each observation separately so adjacent identifiers never appear in
// a review thumbnail. The screenshot only lives in the mounted view.
export function SourceFields({
  url,
  boxes,
  label = "查看原图位置",
}: {
  url: string;
  boxes?: NormalizedBox[];
  label?: string;
}) {
  const [expanded, toggle] = useState(false);
  if (!boxes?.length) return null;
  return (
    <div>
      <button
        type="button"
        className="soft"
        aria-expanded={expanded}
        onClick={() => {
          toggle(!expanded);
          pulse();
        }}
      >
        {expanded ? "收起来源" : label}
      </button>
      {expanded && (
        <div className="row wrap">
          {boxes.map((box, i) => (
            <div key={i} style={{ width: "100%" }}>
              <small>原图 · 距顶部 {Math.round(box.y * 100)}%</small>
              <SourceStrip url={url} box={box} index={i} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
export function ScanReview({
  url,
  result,
  currency,
  index,
  select,
  confirm,
  confirmed,
  action,
}: {
  url: string;
  result: Parsed;
  currency: Currency;
  index?: number;
  select: (item: OrderCandidate, i: number) => void;
  confirm?: () => void;
  confirmed?: boolean;
  action?: string;
}) {
  const options = result.candidates;
  const reviews = (result.fieldReviews ?? []).filter(
    (r) => !(confirmed && r.code === "ambiguous_currency"),
  );
  const selection = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (index !== undefined)
      selection.current?.scrollIntoView?.({
        block: "center",
        behavior: "instant",
      });
  }, [index]);
  const choosing = !!options?.length && index === undefined;
  const chosen = index === undefined ? undefined : options?.[index];

  const e = result.evidence;
  const cents = result.purchasePriceCents;
  const unit = result.priceCurrency;
  const mismatch = unit && unit !== currency && cents !== null;
  const value = cents === null ? undefined : fromHundredths(cents, currency);
  const canConfirm =
    confirm &&
    !choosing &&
    !confirmed &&
    !mismatch &&
    value !== undefined &&
    !reviews.some((r) => r.field === "purchasePriceCents");
  if (
    !reviews.length &&
    !options?.length &&
    !mismatch &&
    !canConfirm &&
    !(confirmed && result.fieldReviews?.length) &&
    !e?.arithmeticVerified
  )
    return null;
  const option = (item: OrderCandidate, i: number) => {
    const selected = i === index;
    const code =
      item.priceCurrency ?? (selected && confirmed ? currency : undefined);
    const amount =
      code && item.purchasePriceCents !== null
        ? fromHundredths(item.purchasePriceCents, code)
        : undefined;
    return (
      <button
        type="button"
        className="soft"
        aria-pressed={selected}
        onClick={() => {
          if (!selected) select(item, i);
        }}
      >
        {selected ? "已选" : choosing ? "选择" : "改选"} {i + 1} · {item.name}
        {item.purchasePriceCents !== null &&
          " · " +
            (code ?? "待核币种") +
            " " +
            (code && amount !== undefined
              ? formatCurrency(amount, code)
              : formatCurrency(item.purchasePriceCents, "CNY"))}
      </button>
    );
  };
  return (
    <div className="stack hint scanReview">
      {!choosing &&
        (chosen || reviews.length > 0 || mismatch || canConfirm) && (
          <div className="stack" ref={selection}>
            {chosen && index !== undefined && option(chosen, index)}
            {reviews.map((r, i) => (
              <div key={r.field + r.code + i}>
                <small role={action && i === 0 ? "status" : undefined}>
                  {r.reason}
                  {i === 0 && action ? "。请点「" + action + "」" : ""}
                </small>
                <SourceFields url={url} boxes={r.sourceBoxes} />
              </div>
            ))}
            {mismatch && !reviews.some((r) => r.field === "priceCurrency") && (
              <small role="status">
                原图为 {unit}，当前为 {currency}。
                {action ? "请点「" + action + "」" : "请核对币种"}
              </small>
            )}
            {canConfirm && (
              <button type="button" className="soft" onClick={confirm}>
                确认 {currency} {formatCurrency(value, currency)}
              </button>
            )}
          </div>
        )}
      {chosen && index !== undefined && (
        <SourceFields
          key={index}
          url={url}
          boxes={chosen.sourceBoxes}
          label={"核对第 " + (index + 1) + " 项来源"}
        />
      )}
      {!chosen &&
        confirmed &&
        result.fieldReviews?.some((r) => r.code === "ambiguous_currency") && (
          <SourceFields
            url={url}
            boxes={
              result.evidence?.sourceBoxes ??
              result.fieldReviews?.[0]?.sourceBoxes
            }
          />
        )}
      {!choosing && e && (
        <small>
          {(
            [
              ["原价", e.originalCents],
              ["优惠", e.discountCents],
              ["运费", e.shippingCents],
              ["应付", e.dueCents],
              ["原支付", e.originalPaidCents],
              ["退款", e.refundCents],
              ["净额", e.netCents],
            ] as const
          )
            .flatMap(([key, v]) =>
              v === undefined ? [] : [key + " " + formatCurrency(v, "CNY")],
            )
            .join(" · ")}{" "}
          {e.arithmeticVerified ? "金额相符" : ""}
        </small>
      )}

      {options?.map(
        (item, i) =>
          i !== index && (
            <div key={i}>
              {option(item, i)}
              {choosing && (
                <SourceFields
                  url={url}
                  boxes={item.sourceBoxes}
                  label={"核对第 " + (i + 1) + " 项来源"}
                />
              )}
            </div>
          ),
      )}
    </div>
  );
}

function SourceStrip({
  url,
  box,
  index,
}: {
  url: string;
  box: NormalizedBox;
  index: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const image = new Image();
    const canvas = ref.current!;
    canvas.width = 0;
    image.onload = () => {
      const w = box.width * image.naturalWidth,
        h = box.height * image.naturalHeight;
      const scale = Math.min(1, 960 / Math.max(w, h));
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      canvas
        .getContext("2d")
        ?.drawImage(
          image,
          box.x * image.naturalWidth,
          box.y * image.naturalHeight,
          w,
          h,
          0,
          0,
          canvas.width,
          canvas.height,
        );
    };
    image.src = url;
    return () => {
      image.onload = null;
    };
  }, [url, box]);
  return (
    <canvas
      ref={ref}
      role="img"
      aria-label={"原图区域 " + (index + 1)}
      style={{
        display: "block",
        maxWidth: "100%",
        maxHeight: 120,
        borderRadius: 8,
      }}
    />
  );
}
