import { useLayoutEffect, useRef, useMemo } from "react";
import { parseFinish, type CardFinishConfig } from "./cardMaterialPreset";
import { createCardRenderer } from "./cardShaderRenderer";
import { downsample, type Pixels } from "./textureGenerator";
import { startTiltSensor } from "./tiltSensor";

// The most recently focused preview temporarily supersedes the detail card.
type Focus = (active: boolean) => void;
const stack: Focus[] = [];
function claim(focus: Focus) {
  stack.at(-1)?.(false);
  stack.push(focus);
  focus(true);
  return () => {
    const current = stack.at(-1) === focus;
    stack.splice(stack.indexOf(focus), 1);
    if (current) {
      focus(false);
      stack.at(-1)?.(true);
    }
  };
}

interface Props {
  image: Pixels;
  finish?: CardFinishConfig;
  imageLabels?: readonly (string | { text: string })[];
  focused: boolean;
  className?: string;
  label: string;
}

// Supply immutable, locally decoded RGBA pixels. Size the card through its parent.
export function CardMaterialCanvas({
  image,
  finish,
  imageLabels,
  focused,
  className,
  label,
}: Props) {
  const host = useRef<HTMLDivElement>(null);
  const fallback = useRef<HTMLDivElement>(null);
  const base = useRef<HTMLCanvasElement>(null);
  const { gloss, holoIntensity, foilAngleDeg } = parseFinish(finish);
  const pixels = useMemo(() => downsample(image), [image]);
  const input = useRef({ image: pixels, finish, imageLabels });
  const renderer = useRef<ReturnType<typeof createCardRenderer> | null>(null);
  useLayoutEffect(() => {
    input.current = { image: pixels, finish, imageLabels };
    renderer.current?.update(input.current);
  }, [pixels, finish, imageLabels]);
  useLayoutEffect(() => {
    const background = base.current!;
    background.width = pixels.width;
    background.height = pixels.height;
    background
      .getContext("2d")
      ?.putImageData(
        new ImageData(
          new Uint8ClampedArray(pixels.data),
          pixels.width,
          pixels.height,
        ),
        0,
        0,
      );
  }, [pixels]);
  useLayoutEffect(() => {
    if (!focused) return;
    const layer = fallback.current!,
      root = host.current!;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    let release: (() => void) | undefined;
    function sync() {
      release?.();
      release = undefined;
      if (media.matches || document.hidden) return;
      const canvas = document.createElement("canvas");
      canvas.style.cssText =
        "position:absolute;inset:0;width:100%;height:100%;visibility:hidden";
      root.append(canvas);
      let stop: (() => void) | undefined;
      renderer.current = createCardRenderer(canvas, input.current, (draw) => {
        stop?.();
        stop = undefined;
        layer.style.visibility = draw ? "hidden" : "visible";
        canvas.style.visibility = draw ? "visible" : "hidden";
        if (draw)
          stop = startTiltSensor(root.closest("button") ?? root, draw, media);
      });
      release = () => {
        stop?.();
        renderer.current?.dispose();
        renderer.current = null;
        canvas.remove();
        layer.style.visibility = "visible";
      };
    }
    return claim((active) => {
      if (active) {
        sync();
        media.addEventListener("change", sync);
        document.addEventListener("visibilitychange", sync);
      } else {
        media.removeEventListener("change", sync);
        document.removeEventListener("visibilitychange", sync);
        release?.();
        release = undefined;
      }
    });
  }, [focused]);
  return (
    <div
      ref={host}
      className={className}
      role="img"
      aria-label={label}
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        overflow: "hidden",
        borderRadius: "inherit",
      }}
    >
      <div style={{ position: "absolute", inset: 0 }} ref={fallback}>
        <canvas
          ref={base}
          style={{ display: "block", width: "100%", height: "100%" }}
        />
        <div
          style={{
            position: "absolute",
            inset: 0,
            backgroundImage: `linear-gradient(${foilAngleDeg}deg,transparent 20%,rgba(255,255,255,${0.35 * gloss}),transparent 72%), repeating-linear-gradient(${foilAngleDeg}deg,rgba(75,210,255,${0.28 * holoIntensity}),transparent 4px,rgba(255,155,220,${0.22 * holoIntensity}) 7px)`,
          }}
        />
      </div>
    </div>
  );
}
