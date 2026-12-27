import { useLayoutEffect, useRef, useState } from "react";
import { pulse } from "../../services/haptics";

const center = { zoom: 1, x: 0, y: 0 };
export function ArtEditor({
  encode,
  save,
  close,
}: {
  encode: (source: Blob) => Promise<string>;
  save: (source: Blob | null) => Promise<void>;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const sequence = useRef(0);
  const [source, setSource] = useState<ImageBitmap | null>();
  const [crop, move] = useState(center);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => {
      sequence.current++;
      el.close();
    };
  }, []);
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
      await save(blob);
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
    <dialog
      ref={dialog}
      className="wi-editor"
      aria-label="换卡面"
      onCancel={(e) => {
        e.preventDefault();
        if (!saving.current) close();
      }}
    >
      <header>
        <button disabled={saving.current} onClick={close}>
          取消
        </button>
        <h2>换卡面</h2>
      </header>
      <p>请选择照片或插画，请勿使用银行卡照片、证件或付款截图。</p>
      <label className="upload">
        选图
        <input
          type="file"
          aria-label="选图"
          accept="image/jpeg,image/png,image/webp"
          disabled={busy}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void choose(file);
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
          <canvas
            ref={canvas}
            width={1140}
            height={717}
            aria-label="卡面预览"
          />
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
    </dialog>
  );
}
