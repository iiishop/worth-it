import { useWorkspacePaused } from "../components/PrivateSurface";
import { useLayoutEffect, useRef, useState } from "react";
import type { NormalizedBox } from "../services/vision/types";
import { Layer } from "../components/Layer";
import { pulse } from "../services/haptics";

export type Source = {
  url: string;
  w: number;
  h: number;
  box?: NormalizedBox;
  privateBoxes: NormalizedBox[];
};
export function safe(box: NormalizedBox, blocked: NormalizedBox[]) {
  return !blocked.some(
    (b) =>
      box.x < b.x + b.width &&
      box.x + box.width > b.x &&
      box.y < b.y + b.height &&
      box.y + box.height > b.y,
  );
}
export function Crop({
  source,
  close,
}: {
  source: Source;
  close: (image?: string) => void;
}) {
  const { url, w, h, box, privateBoxes } = source;
  const max = Math.min(w, h);
  const start = box
    ? {
        x: box.x * w,
        y: box.y * h,
        size: Math.min(box.width * w, box.height * h),
      }
    : { x: (w - max) / 2, y: (h - max) / 2, size: max };
  const [area, set] = useState(start),
    [error, fail] = useState(false);
  const { x, y, size } = area;
  const image = useRef<HTMLImageElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const paused = useWorkspacePaused();
  useLayoutEffect(() => {
    if (paused) pointers.current.clear();
  }, [paused]);
  const allowed = safe(
    { x: x / w, y: y / h, width: size / w, height: size / h },
    privateBoxes,
  );
  function adjust(dx = 0, dy = 0, ratio = 1) {
    set((a) => {
      const side = Math.min(
        max,
        Math.max(Math.min(start.size, max / 4) / 4, a.size * ratio),
      );
      const offset = (a.size - side) / 2;
      return {
        size: side,
        x: Math.max(0, Math.min(w - side, a.x + dx + offset)),
        y: Math.max(0, Math.min(h - side, a.y + dy + offset)),
      };
    });
  }
  function confirm() {
    try {
      const canvas = document.createElement("canvas");
      const side =
        (canvas.width =
        canvas.height =
          Math.min(1024, Math.ceil(size)));
      canvas
        .getContext("2d")!
        .drawImage(image.current!, x, y, size, size, 0, 0, side, side);
      close(canvas.toDataURL("image/jpeg", 0.88));
      pulse();
    } catch {
      fail(true);
    }
  }
  return (
    <Layer label="微调裁剪" close={() => close()}>
      <div className="body stack">
        <h2>微调裁剪</h2>
        <div
          className="cropBox"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          }}
          onLostPointerCapture={(e) => pointers.current.delete(e.pointerId)}
          onPointerMove={(e) => {
            const prev = pointers.current.get(e.pointerId);
            if (!prev) return;
            const other = [...pointers.current.values()].find(
              (v) => v !== prev,
            );
            const scale = size / e.currentTarget.clientWidth;
            if (other)
              adjust(
                0,
                0,
                Math.hypot(prev.x - other.x, prev.y - other.y) /
                  Math.max(
                    1,
                    Math.hypot(e.clientX - other.x, e.clientY - other.y),
                  ),
              );
            else
              adjust(
                (prev.x - e.clientX) * scale,
                (prev.y - e.clientY) * scale,
              );
            pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          }}
        >
          <img
            ref={image}
            draggable={false}
            src={url}
            alt="封面范围"
            style={{
              width: (w / size) * 100 + "%",
              left: (-x / size) * 100 + "%",
              top: (-y / size) * 100 + "%",
            }}
          />
        </div>
        <p>
          {!allowed
            ? "含敏感信息，请移动方框"
            : error
              ? "无法裁剪，请重选"
              : "拖动或双指缩放 · 备份会包含封面，请检查隐私"}
        </p>
        <div className="row wrap">
          <button onClick={() => adjust(0, 0, 0.8)}>放大</button>
          <button onClick={() => adjust(0, 0, 1.25)}>缩小</button>
          {Object.entries({
            左: [-1, 0],
            右: [1, 0],
            上: [0, -1],
            下: [0, 1],
          }).map(([k, [x, y]]) => (
            <button
              key={k}
              onClick={() => adjust(x * size * 0.02, y * size * 0.02)}
            >
              {k}
            </button>
          ))}
          <button onClick={() => set(start)}>重置</button>
        </div>
      </div>
      <footer className="between">
        <button onClick={() => close()}>取消</button>
        <button disabled={!allowed} className="primary" onClick={confirm}>
          用作封面
        </button>
      </footer>
    </Layer>
  );
}
