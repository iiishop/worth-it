import { createPortal } from "react-dom";
import {
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { Capacitor } from "@capacitor/core";
import { ScanLine, Camera, Images } from "lucide-react";
import {
  recognizeText,
  type SharedScreenshot,
} from "../services/nativeScreenshot";
import { privateRows } from "../services/orderScreenshotPrivacy";
import { parseOrderScreenshot } from "../services/orderScreenshotParser";
import { cropThumbnail } from "../services/thumbnailCropper";
import { pulse } from "../services/haptics";
import { compress } from "../services/photo";
import { Layer } from "../components/Layer";
import { applyScan, edit, type Draft } from "./workflow";
import { Crop, safe, type Source } from "./Crop";
export type Inbox = {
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
}: {
  d: Draft;
  set: Dispatch<SetStateAction<Draft>>;
  inbox: Inbox;
  cancelRef: { current: () => void };
  replace: () => void;
}) {
  const [keep, retain] = useState(false);
  const [source, show] = useState<Source>(),
    [preview, view] = useState(""),
    [running, run] = useState(false),
    [message, tell] = useState(""),
    [choose, pick] = useState(false),
    [modal, open] = useState(""),
    [later, defer] = useState(false);
  const ticket = useRef(0),
    timer = useRef(0);
  function stop() {
    ticket.current++;
    clearTimeout(timer.current);
    run(false);
    tell("已停止识别");
  }
  async function start(input: string | File, mode?: "order" | "photo") {
    stop();
    retain(false);
    pick(false);
    run(true);
    tell("正在本机识别");
    const id = ticket.current;
    timer.current = window.setTimeout(() => tell("仍在识别，可先手填"), 2000);
    try {
      const dataUrl = typeof input === "string" ? input : await compress(input);
      if (id !== ticket.current) return;
      view(dataUrl);
      show(undefined);
      const raw = await recognizeText({ dataUrl });
      if (id !== ticket.current) return;
      if (!raw) throw Error();
      const privateBoxes = Array.from(privateRows(raw.lines), (r) => r.box);
      const original = parseOrderScreenshot(raw);
      const result =
        mode === "photo"
          ? parseOrderScreenshot({ ...raw, lines: [] })
          : original;
      if (mode === "order" && original.recognitionMode === "product_photo") {
        result.recognitionMode = "order_screenshot";
        result.name = null;
        result.suggestedCategoryId = null;
        result.imageLabels = [];
      }
      const photo = result.recognitionMode === "product_photo";
      const multi =
        raw.lines.some((l) =>
          /共\s*[2-9]\d*\s*件|合并付款|合单/.test(l.text),
        ) || raw.lines.filter((l) => /实付|成交价/.test(l.text)).length > 1;
      const crop =
        !multi &&
        result.thumbnailCropBox &&
        safe(result.thumbnailCropBox, privateBoxes)
          ? await cropThumbnail(dataUrl, result.thumbnailCropBox)
          : null;
      if (id !== ticket.current) return;
      show({
        url: dataUrl,
        w: raw.imageWidth,
        h: raw.imageHeight,
        box: crop?.thumbnailCropBox,
        privateBoxes,
      });
      if (multi) {
        tell("有多件商品，请核对单件实付");
        return;
      }
      if (
        !mode &&
        !result.name &&
        !result.channel &&
        result.purchasePriceCents === null &&
        !result.purchaseDate
      ) {
        tell("没认清，请重选图片或手动填写");
        return;
      }
      const cover =
        photo &&
        result.name &&
        raw.lines.length === 0 &&
        result.confidence >= 0.8
          ? dataUrl
          : crop?.dataUrl;
      set((old) => applyScan(old, result, cover));
      if (
        !document.hidden &&
        !matchMedia("(prefers-reduced-motion: reduce)").matches
      ) {
        const root = document.querySelector(".layer:not([inert]) .body");
        for (const [index, key] of [
          "name",
          "paid",
          "date",
          "category",
          "channel",
          "image",
        ].entries()) {
          const element = root?.querySelector(
            key === "image"
              ? ".preview"
              : key === "category"
                ? '[aria-label="分类"]'
                : key === "channel"
                  ? '[aria-label="渠道"]'
                  : '[name="' + key + '"]',
          );
          if (!element || !root?.closest(".layer:not([inert])")) continue;
          requestAnimationFrame(() => {
            if (
              ticket.current !== id ||
              !element.isConnected ||
              !element
                .closest(".body")
                ?.getAttribute("data-filled")
                ?.split(",")
                .includes(key)
            )
              return;
            element.animate(
              key === "image"
                ? [
                    {
                      transform: "translate(30px,-32px) scale(.74)",
                      opacity: 0.4,
                    },
                    { transform: "none", opacity: 1 },
                  ]
                : [
                    { boxShadow: "0 0 0 2px var(--scan)", translate: "0 3px" },
                    { boxShadow: "none", translate: "0 -1px", offset: 0.7 },
                    { translate: "0 0" },
                  ],
              { duration: 320, delay: index * 50 },
            );
          });
        }
      }
      tell(photo ? "本地离线 · 实物建议" : "本地离线 · 订单");
      if (!document.hidden) pulse("Success", "scan");
    } catch {
      if (id === ticket.current) tell("没认清，请重选图片或手动填写");
    } finally {
      if (id === ticket.current) {
        clearTimeout(timer.current);
        run(false);
      }
    }
  }
  useLayoutEffect(() => {
    cancelRef.current = stop;
    if (inbox.initial) {
      void start(inbox.initial.dataUrl);
      inbox.release();
    }
    return () => {
      ticket.current++;
      clearTimeout(timer.current);
    };
  }, []);
  const scan = d.scan;
  const native = Capacitor.getPlatform() === "android";
  const title =
    scan?.truncated && d.name === scan.fields.name && !d.manual.has("name");
  const waiting = inbox.waiting;
  return (
    <>
      {waiting && !later && (
        <div className="hint">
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
        <button
          className="soft"
          aria-expanded={choose}
          onClick={() => {
            pick(!choose);
            pulse();
          }}
        >
          <ScanLine size={20} />
          订单截图 / 拍物识图
        </button>
        <small>
          {native
            ? "纯本地离线识别，截图不离开手机"
            : "离线识图仅限 Android · 网页可选封面并手填"}
        </small>
        {choose &&
          (native ? (
            <div className="row wrap">
              {[false, true].map((camera) => (
                <label key={String(camera)} className="upload">
                  {camera ? (
                    <>
                      <Camera />
                      拍实物
                    </>
                  ) : (
                    <>
                      <Images />
                      从相册选图
                    </>
                  )}
                  <input
                    type="file"
                    accept="image/*"
                    capture={camera ? "environment" : undefined}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (file) void start(file);
                    }}
                  />
                </label>
              ))}
              <small>无法拍照时可从相册选图</small>
            </div>
          ) : (
            <button onClick={replace}>选封面</button>
          ))}
      </div>
      {(message || scan) && (
        <div className="scanReceipt">
          <div className="row">
            {preview && (
              <button
                aria-label="核对原图"
                className="scanPreview"
                onClick={() => open("view")}
              >
                <img src={preview} alt="" />
                {running && <i />}
              </button>
            )}
            <div className="grow">
              <strong role="status">
                {message || "已保留识别内容，重裁需重选原图"}
              </strong>
              {running ? (
                <button onClick={stop}>停止识别</button>
              ) : (
                <>
                  {preview && !source && (
                    <button onClick={() => start(preview)}>重试识图</button>
                  )}
                  {source && (
                    <div className="row wrap">
                      <button onClick={() => open("crop")}>
                        {d.image ? "微调裁剪" : "手动裁剪"}
                      </button>
                      <button onClick={replace}>重新换图</button>
                      <button
                        onClick={() =>
                          start(source.url, scan?.photo ? "order" : "photo")
                        }
                      >
                        {scan?.photo ? "改为订单" : "改为实物"}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
          {!running && scan && message && !message.startsWith("本地离线") && (
            <small>未替换 · 已保留原草稿</small>
          )}
          {!running && scan && (!message || message.startsWith("本地离线")) && (
            <>
              <small>
                已填{" "}
                {
                  scan.applied.filter((k) => k !== "image" && !d.manual.has(k))
                    .length
                }{" "}
                项{!d.image ? " · 没找到商品图" : ""}
                {d.manual.has("paid") ? " · 保留了手填的购入价" : ""}
              </small>
              {title && (
                <div>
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
                    标题不完整 · 点此补全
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
                      采用识图值 · {k === "image" ? "封面" : v}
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
      {modal === "crop" &&
        source &&
        createPortal(
          <Crop
            source={source}
            close={(image) => {
              if (image) set((old) => edit(old, { image }));
              open("");
            }}
          />,
          document.body,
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
          document.body,
        )}
    </>
  );
}
