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
import type { OrderScreenshotParseResult } from "../services/orderScreenshotTypes";
import {
  categoryForName,
  parseOrderScreenshot,
} from "../services/orderScreenshotParser";
import { cropProductThumbnail } from "../services/thumbnailCropper";
import { pulse } from "../services/haptics";
import {
  ocrInput,
  normalizeOcr,
  uprightSource,
  scanFailure,
  photoCover,
} from "../services/photo";
import { Layer } from "../components/Layer";
import { applyScan, edit, type Draft } from "./workflow";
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
  setSwitching,
  replace,
  linkEntry,
  cover,
}: {
  cover: React.ReactNode;
  linkEntry: null | ((close: () => void) => React.ReactNode);
  d: Draft;
  set: Dispatch<SetStateAction<Draft>>;
  inbox: Inbox;
  setSwitching: (pending: boolean) => void;
  cancelRef: { current: () => void };
  replace: () => void;
}) {
  const { categories } = useContext(Display);
  const [keep, retain] = useState(false);
  const [source, show] = useState<
      Source & { result: OrderScreenshotParseResult }
    >(),
    [candidate, stage] = useState<{ url: string; mode?: ScanMode }>(),
    [cropSource, cropFrom] = useState<Source>(),
    [running, run] = useState(false),
    [message, tell] = useState(""),
    [choose, pick] = useState(false),
    [modal, open] = useState(""),
    [later, defer] = useState(false);
  const ticket = useRef(0),
    timer = useRef(0);
  const recognition = useRef<AbortController | null>(null);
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
        "skuSpec",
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
    recognition.current?.abort();
    setSwitching(false);
    effects.current?.abort();
    ticket.current++;
    clearTimeout(timer.current);
    run(false);
  }
  async function selectProduct(index: number) {
    const item = source?.result.candidates?.[index];
    if (!source || !item) return;
    cancelScan();
    const id = ticket.current;
    stage(undefined);
    setSwitching(true);
    const crop = await cropProductThumbnail(
      source.url,
      item.thumbnailAnchor,
      source.privateBoxes,
    );
    if (id !== ticket.current) return;
    const result = {
      ...source.result,
      ...item,
      selectedCandidateIndex: index,
      modelHints: [],
      suggestedCategoryId:
        categoryForName([item.name, item.skuSpec].join(" ")) ?? null,
      thumbnailCropBox: crop?.thumbnailCropBox ?? null,
    };
    show({ ...source, result, box: crop?.thumbnailCropBox });
    set((old) => applyScan(old, result, crop?.dataUrl));
    setSwitching(false);
    tell("本地离线 · 请确认单品价格");
    highlight(id);
  }
  async function photograph() {
    cancelScan();
    pick(false);
    const id = ticket.current;
    try {
      const photo = await capturePhoto();
      if (photo && id === ticket.current) await start(photo, "camera");
    } catch {
      if (id === ticket.current) tell("拍摄未完成，请重拍或从相册选图");
    }
  }
  async function start(input: string | File, mode?: ScanMode) {
    cancelScan();
    stage(undefined);
    pick(false);
    run(true);
    tell("正在本机识别");
    const id = ticket.current;
    timer.current = window.setTimeout(() => tell("仍在识别，可先手填"), 2000);
    const controller = new AbortController();
    recognition.current = controller;
    const { signal } = controller;
    try {
      const url =
        typeof input === "string" ? input : await ocrInput(input, signal);
      if (id !== ticket.current) return;
      stage({ url, mode });
      const capture = await recognizeText({ dataUrl: url }, undefined, signal);
      if (id !== ticket.current) return;
      if (!capture) throw Error();
      const raw = normalizeOcr(capture);
      const dataUrl = await uprightSource(url, capture);
      if (id !== ticket.current) return;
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
      const crop = await cropProductThumbnail(
        dataUrl,
        result.thumbnailAnchor,
        privateBoxes,
      );
      if (id !== ticket.current) return;
      // A pending image can be previewed or retried without becoming
      // the source of the accepted draft. Commit only after the last await.
      if (
        !captured &&
        !result.reviewReason &&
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
      result.thumbnailCropBox = crop?.thumbnailCropBox ?? null;
      show({
        result,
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
      set((old) => applyScan(old, result, cover, price));
      highlight(id);
      if (result.reviewReason && !result.itemKind) {
        tell(
          result.reviewReason === "payment"
            ? "金额归属不明，请核对单件实付"
            : "检测到多件商品，请确认单品价格",
        );
        return;
      }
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
      if (id === ticket.current) tell(scanFailure(error));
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
      recognition.current?.abort();
      setSwitching(false);
      effects.current?.abort();
      ticket.current++;
      clearTimeout(timer.current);
    };
  }, []);
  const preview = running ? candidate?.url : source?.url || candidate?.url;
  const scan = d.scan;
  const native = Capacitor.getPlatform() === "android";
  const title =
    scan?.truncated && d.name === scan.fields.name && !d.manual.has("name");
  const waiting = inbox.waiting;
  const receipt = useRef<HTMLDivElement>(null);
  const offer = useRef<HTMLDivElement>(null);
  // The body scrolls below the header on tall screens. In compact mode
  // the sheet itself scrolls and the sticky header stays in normal flow.
  // Reveal the leading action without moving focus or interrupting typing.
  useLayoutEffect(() => {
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
  }, [waiting, running, message]);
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
                      onClick={() => start(candidate.url, candidate.mode)}
                    >
                      重试识图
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
                      采用识图值 ·{" "}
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
      {!running &&
        source?.result.candidates &&
        source.result.candidates.length > 1 && (
          <div
            className="row wrap scanActions"
            role="group"
            aria-label="选择商品"
          >
            {source.result.candidates.map((item, index) => (
              <button
                key={index}
                className={
                  source.result.selectedCandidateIndex === index
                    ? "primary"
                    : "soft"
                }
                aria-pressed={source.result.selectedCandidateIndex === index}
                onClick={() => selectProduct(index)}
              >
                {index + 1} · {item.name}
              </button>
            ))}
          </div>
        )}
      {!running && source && !scan?.payment && (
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
