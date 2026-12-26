import { useLayoutEffect, useRef } from "react";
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
  focused: boolean;
  className?: string;
  label: string;
}

// Supply immutable, locally decoded RGBA pixels. Size the card through its parent.
export function CardMaterialCanvas({
  image,
  finish,
  focused,
  className,
  label,
}: Props) {
  // Only focus transitions reorder the stack. A covered card may receive
  // new pixels or settings without disturbing the current preview.
  const active = useRef(false);
  const activate = useRef<Focus | null>(null);
  useLayoutEffect(() => {
    if (!focused) return;
    return claim((value) => {
      active.current = value;
      activate.current?.(value);
    });
  }, [focused]);
  const host = useRef<HTMLDivElement>(null);
  const fallback = useRef<HTMLDivElement>(null);
  const base = useRef<HTMLCanvasElement>(null);
  const { preset, gloss, normalStrength, holoIntensity, foilAngleDeg } =
    parseFinish(finish);
  useLayoutEffect(() => {
    const layer = fallback.current!,
      root = host.current!,
      background = base.current!;
    const pixels = downsample(image);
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
    if (!focused) return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    let release: (() => void) | undefined;
    function sync() {
      release?.();
      release = undefined;
      if (media.matches) return;
      const canvas = document.createElement("canvas");
      canvas.style.cssText =
        "position:absolute;inset:0;width:100%;height:100%;display:none";
      root.append(canvas);
      let stop: (() => void) | undefined;
      const dispose = createCardRenderer(
        canvas,
        pixels,
        { preset, gloss, normalStrength, holoIntensity, foilAngleDeg },
        (draw) => {
          stop?.();
          stop = undefined;
          layer.style.visibility = draw ? "hidden" : "visible";
          canvas.style.display = draw ? "block" : "none";
          if (draw) stop = startTiltSensor(root, draw, media);
        },
      );
      release = () => {
        stop?.();
        dispose();
        canvas.remove();
        layer.style.visibility = "visible";
      };
    }
    activate.current = (active) => {
      if (active) {
        sync();
        media.addEventListener("change", sync);
      } else {
        media.removeEventListener("change", sync);
        release?.();
        release = undefined;
      }
    };
    if (active.current) activate.current(true);
    return () => {
      activate.current?.(false);
      activate.current = null;
    };
  }, [
    image,
    focused,
    preset,
    gloss,
    normalStrength,
    holoIntensity,
    foilAngleDeg,
  ]);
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
