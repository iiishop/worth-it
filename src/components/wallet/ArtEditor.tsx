import { Sheet } from "../Exchange";
import { SessionFile, useWorkspacePaused } from "../PrivateSurface";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { pulse } from "../../services/haptics";

const center = { zoom: 1, x: 0, y: 0 };
export function ArtEditor({
  name,
  amount,
  encode,
  save,
  close,
}: {
  name: ReactNode;
  amount: string;
  encode: (source: Blob) => Promise<string>;
  save: (source: Blob | null, valid: () => boolean) => Promise<void>;
  close: () => void;
}) {
  const paused = useWorkspacePaused();
  const picking = useRef(false);
  const waiting = useRef<File | undefined>(undefined);
  const strip = useRef<HTMLCanvasElement>(null);
  const points = useRef(new Map<number, { x: number; y: number }>());
  const canvas = useRef<HTMLCanvasElement>(null);
  const sequence = useRef(0);
  const [source, setSource] = useState<ImageBitmap | null>();
  const [crop, move] = useState(center);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useLayoutEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );
  useLayoutEffect(() => {
    if (paused) {
      if (!picking.current) {
        close();
        return;
      }
      sequence.current++;
      setSource(undefined);
      setBusy(false);
    } else if (waiting.current) {
      const file = waiting.current;
      waiting.current = undefined;
      void choose(file);
    }
  }, [paused]);
  useLayoutEffect(() => () => source?.close(), [source]);
  useLayoutEffect(() => {
    if (!source) return;
    const el = canvas.current!;
    const scale =
      Math.max(el.width / source.width, el.height / source.height) * crop.zoom;
    const w = source.width * scale,
      h = source.height * scale;
    const context = el.getContext("2d")!;
    context.clearRect(0, 0, el.width, el.height);
    context.drawImage(
      source,
      ((el.width - w) * (crop.x + 1)) / 2,
      ((el.height - h) * (crop.y + 1)) / 2,
      w,
      h,
    );
    const preview = strip.current!.getContext("2d")!;
    preview.clearRect(0, 0, el.width, el.height);
    preview.drawImage(el, 0, 0);
  }, [source, crop]);
  async function choose(file: File) {
    const token = ++sequence.current;
    setBusy(true);
    setError("");
    try {
      // The final crop must never bypass inspection of the original.
      await encode(file);
      if (token !== sequence.current) return;
      const image = await createImageBitmap(file, {
        imageOrientation: "from-image",
      });
      if (token !== sequence.current) {
        image.close();
        return;
      }
      setSource(image);
      move(center);
    } catch {
      if (token === sequence.current)
        setError("未通过本机检查或无法读图，请换一张");
    } finally {
      if (token === sequence.current) setBusy(false);
    }
  }
  const saving = useRef(false);
  async function apply() {
    if (saving.current || busy || source === undefined) return;
    saving.current = true;
    const token = ++sequence.current;
    setBusy(true);
    try {
      const blob = source
        ? await new Promise<Blob>((resolve, reject) =>
            canvas.current!.toBlob(
              (b) => (b ? resolve(b) : reject()),
              "image/jpeg",
              0.94,
            ),
          )
        : null;
      if (token !== sequence.current) return;
      await save(blob, () => token === sequence.current);
      if (token === sequence.current) {
        pulse();
        close();
      }
    } catch {
      if (token === sequence.current) {
        setBusy(false);
        saving.current = false;
        setError("未保存，请重试");
      }
    }
  }
  return (
    <Sheet
      label="换卡面"
      close={() => {
        if (!saving.current) close();
      }}
    >
      <div className="wi-editor">
        <p>
          卡面只在本机裁切，不会检查图片内容。请选择照片或插画，请勿使用银行卡照片、证件或付款截图。
        </p>
        <label className="upload">
          选图
          <SessionFile
            onClick={(e) => {
              picking.current = true;
              e.currentTarget.addEventListener(
                "cancel",
                () => {
                  picking.current = false;
                },
                { once: true },
              );
            }}
            type="file"
            aria-label="选图"
            accept="image/jpeg,image/png,image/webp"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              picking.current = false;
              if (file) {
                if (paused) waiting.current = file;
                else void choose(file);
              }
            }}
          />
        </label>
        <button
          disabled={busy}
          onClick={() => {
            setSource(null);
            setError("");
          }}
        >
          恢复默认
        </button>
        {source === null && <p>应用后恢复默认材质</p>}
        {source && (
          <>
            <small>叠放时</small>
            <div className="wi-preview wi-strip">
              <canvas ref={strip} width={1140} height={717} />
              <b>{name}</b>
              <strong>{amount}</strong>
            </div>
            <small>抽出后 · 拖动或双指缩放</small>
            <div className="wi-preview">
              <canvas
                onPointerDown={(e) => {
                  if (busy) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  points.current.set(e.pointerId, {
                    x: e.clientX,
                    y: e.clientY,
                  });
                }}
                onLostPointerCapture={(e) => points.current.delete(e.pointerId)}
                onPointerMove={(e) => {
                  const prev = points.current.get(e.pointerId);
                  if (!prev || busy) return;
                  const x = e.clientX,
                    y = e.clientY;
                  const other = [...points.current.values()].find(
                    (p) => p !== prev,
                  );
                  points.current.set(e.pointerId, { x, y });
                  const el = e.currentTarget;
                  if (other) {
                    const ratio =
                      Math.hypot(x - other.x, y - other.y) /
                      Math.max(
                        1,
                        Math.hypot(prev.x - other.x, prev.y - other.y),
                      );
                    move((c) => ({
                      ...c,
                      zoom: Math.min(3, Math.max(1, c.zoom * ratio)),
                    }));
                  } else {
                    const w = el.clientWidth,
                      h = el.clientHeight;
                    const clamp = (n: number) => Math.max(-1, Math.min(1, n));
                    move((c) => {
                      const scale =
                        Math.max(w / source.width, h / source.height) * c.zoom;
                      return {
                        ...c,
                        x: clamp(
                          c.x -
                            (2 * (x - prev.x)) /
                              Math.max(1, source.width * scale - w),
                        ),
                        y: clamp(
                          c.y -
                            (2 * (y - prev.y)) /
                              Math.max(1, source.height * scale - h),
                        ),
                      };
                    });
                  }
                }}
                ref={canvas}
                width={1140}
                height={717}
                aria-label="卡面预览"
              />
              <b>{name}</b>
              <strong>{amount}</strong>
            </div>
            {(["zoom", "x", "y"] as const).map((axis) => (
              <label key={axis}>
                {{ zoom: "缩放", x: "横向", y: "纵向" }[axis]}
                <input
                  type="range"
                  disabled={busy}
                  min={axis === "zoom" ? 1 : -1}
                  max={axis === "zoom" ? 3 : 1}
                  step={0.01}
                  value={crop[axis]}
                  onChange={(e) =>
                    move({ ...crop, [axis]: e.target.valueAsNumber })
                  }
                />
              </label>
            ))}
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <button disabled={busy || source === undefined} onClick={apply}>
          应用卡面
        </button>
      </div>
    </Sheet>
  );
}
