import { library } from "../data/library";
import { usePrivatePortal } from "../components/PrivateSurface";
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
import { VisionPrompt, VisionPicker } from "./Vision";
import type { VisionConfig } from "../services/vision/types";
import { prepareVisionImage } from "../services/vision/imagePrep";
import { runVisionTask } from "../services/vision/client";
import { scanFailure } from "../services/photo";
import {
  capturePhoto,
  type SharedScreenshot,
} from "../services/nativeScreenshot";
import {
  entryTask,
  selectEntry,
  type EntryResult,
} from "../services/visionTasks/entryTask";
import { matchPaymentHint } from "../services/visionTasks/paymentHint";
import { cropNormalizedRegion } from "../services/vision/crop";
import { pulse } from "../services/haptics";
import { Layer } from "../components/Layer";
import { applyScan, edit, type Draft } from "./workflow";
import { Crop, type Source } from "./Crop";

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
  triggerRef,
  importHost,
  onPreview,
  cover,
}: {
  triggerRef?: React.Ref<HTMLButtonElement>;
  onPreview?: (source?: string) => void;
  importHost?: HTMLElement | null;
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
      Source & { result: EntryResult; matches: string[]; input: string | File }
    >(),
    [candidate, stage] = useState<{
      input: string | File;
      mode?: "photo" | "order";
    }>(),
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
    if (!source) return;
    cancelScan();
    const id = ticket.current;
    const controller = new AbortController();
    recognition.current = controller;
    setSwitching(true);
    const result = selectEntry(source.result, index);
    try {
      const crop = await cropNormalizedRegion(
        { sourceDataUrl: source.url, width: source.w, height: source.h },
        result.imageRegion,
        result.sensitiveRegions,
        controller.signal,
      );
      if (id !== ticket.current) return;
      show({
        ...source,
        result,
        box: crop ? (result.imageRegion ?? undefined) : undefined,
      });
      set((old) => applyScan(old, result, crop ?? undefined, source.matches));
      tell("已识别 · 请确认单品价格");
      highlight(id);
    } catch {
      if (id === ticket.current) tell("裁剪失败，请重试");
    } finally {
      if (id === ticket.current) setSwitching(false);
    }
  }
  async function photograph() {
    cancelScan();
    pick(false);
    const id = ticket.current;
    try {
      const photo = await capturePhoto();
      if (photo && id === ticket.current) start(photo);
    } catch {
      if (id === ticket.current) tell("拍摄未完成，请重拍或从相册选图");
    }
  }
  function start(input: string | File, mode?: "order" | "photo") {
    cancelScan();
    pick(false);
    stage({ input, mode });
    tell("");
  }
  async function recognize(config: VisionConfig, selected: File | string) {
    if (!candidate || running) return;
    cancelScan();
    run(true);
    tell("正在识别");
    const id = ticket.current;
    timer.current = window.setTimeout(() => tell("仍在识别，可先手填"), 2000);
    const controller = new AbortController();
    recognition.current = controller;
    const { signal } = controller;
    try {
      const prepared = await prepareVisionImage(selected, signal);
      const task = candidate.mode
        ? {
            ...entryTask,
            instruction:
              entryTask.instruction +
              "\n用户要求按 " +
              candidate.mode +
              " 识别，若不符合请留空。",
          }
        : entryTask;
      const result = await runVisionTask(task, prepared, { config, signal });
      if (id !== ticket.current) return;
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
      const matches = context
        ? matchPaymentHint(result.paymentHint, context)
        : [];
      result.paymentHint = null;
      const photo = result.recognitionMode === "product_photo";
      const crop = await cropNormalizedRegion(
        prepared,
        result.imageRegion,
        result.sensitiveRegions,
        signal,
      );
      if (id !== ticket.current) return;
      if (
        !result.name &&
        !result.channel &&
        !result.purchaseDate &&
        result.purchasePriceCents === null &&
        !result.candidates.some(
          (c) => c.name || c.purchasePriceCents !== null,
        ) &&
        !crop
      ) {
        tell("没认清，请重选图片或手动填写");
        return;
      }
      stage(undefined);
      retain(false);
      show({
        input: selected,
        result,
        matches,
        url: prepared.sourceDataUrl,
        w: prepared.width,
        h: prepared.height,
        box: crop ? (result.imageRegion ?? undefined) : undefined,
        privateBoxes: result.sensitiveRegions,
      });
      set((old) =>
        applyScan(
          old,
          result,
          crop ?? undefined,
          old.currency === d.currency ? matches : [],
        ),
      );
      highlight(id);
      tell(
        "已识别 · " +
          (result.reviewReason === "products"
            ? "检测到多件商品，请确认单品价格"
            : photo
              ? "实物建议"
              : result.priceCurrency !== d.currency ||
                  result.purchasePriceCents === null
                ? "请核对实付金额与币种"
                : result.channel || "请核对"),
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
  const preview = candidate ? undefined : source?.url;
  useLayoutEffect(() => {
    onPreview?.(preview);
    return () => onPreview?.(undefined);
  }, [preview, onPreview]);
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
  const trigger = (
    <button
      className="soft"
      ref={triggerRef}
      aria-label="导入链接或图片"
      aria-expanded={choose}
      onClick={() => {
        pick(!choose);
        pulse();
      }}
    >
      <ScanLine size={20} />
      {importHost ? "导入" : "导入链接或图片"}
    </button>
  );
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
      <div className="scanTools" hidden={!!importHost}>
        <div className="coverAction">
          {cover}
          {running && (
            <span className="laser">
              <i />
              <b />
            </span>
          )}
        </div>
        {importHost ? createPortal(trigger, importHost) : trigger}
        <small>选图后确认发送，普通封面仅保存在本机</small>
        {choose && (
          <Actions title="导入链接或图片" close={() => pick(false)}>
            {linkEntry?.(() => pick(false))}
            <h2>订单截图 / 拍物识图</h2>
            <div className="stack">
              <VisionPicker
                className="upload"
                label="选择识图图片"
                begin={() => {
                  if (running) {
                    cancelScan();
                    tell("已停止识别");
                  }
                }}
                select={start}
                fail={(reason) => {
                  pick(false);
                  tell(reason);
                }}
              >
                <Images />
                从相册选图
              </VisionPicker>
              {native && (
                <button className="upload" onClick={photograph}>
                  <Camera />
                  拍实物
                </button>
              )}
              <button
                onClick={() => {
                  pick(false);
                  replace();
                }}
              >
                选封面
              </button>
            </div>
          </Actions>
        )}
      </div>
      {candidate && (
        <VisionPrompt
          input={candidate.input}
          busy={running}
          send={recognize}
          cancel={() => {
            cancelScan();
            tell("已停止识别");
          }}
          dismiss={() => {
            stage(undefined);
            tell("");
          }}
        />
      )}
      {(message || scan) && (
        <div
          ref={receipt}
          className="scanReceipt"
          data-ready={!!scan}
          data-feedback={!!message && !message.startsWith("已识别")}
        >
          <div className="row">
            {preview && (
              <button
                aria-label={onPreview ? "放大原图" : "核对原图"}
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
            !message.startsWith("已识别") && (
              <small>未替换 · 已保留原草稿</small>
            )}
          {!running &&
            !candidate &&
            scan &&
            (!message || message.startsWith("已识别")) && (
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
                    <button
                      onClick={() =>
                        set((old) => edit(old, { name: old.name }))
                      }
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
                            ? (categories.find((c) => c.id === v)?.name ??
                              "其他")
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
                            image: old.image.startsWith("data:")
                              ? old.image
                              : "",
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
      {!candidate &&
        !running &&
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
      {!candidate && !running && source && !scan?.payment && (
        <div className="row wrap scanActions">
          <button onClick={() => cropFrom(source)}>
            {d.image ? "微调裁剪" : source.box ? "确认首件封面" : "手动裁剪"}
          </button>
          <button onClick={replace}>重新换图</button>
          <button
            onClick={() => start(source.input, scan?.photo ? "order" : "photo")}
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
