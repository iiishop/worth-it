import { VisionError, type VisionInput } from "./types";

export const maxVisionBytes = 12 * 1024 * 1024;

export interface ImageSource {
  sourceDataUrl: string;
  width: number;
  height: number;
}
export interface PreparedVisionImage extends ImageSource, VisionInput {}

export function checkCancelled(signal?: AbortSignal) {
  if (signal?.aborted) throw new VisionError("VISION_CANCELLED");
}

export async function decodeImage(input: Blob | string) {
  if (typeof input === "string") {
    const prefix = /^data:(image\/[a-z0-9]+);base64,/i.exec(input);
    if (!prefix) throw new VisionError("VISION_INVALID_INPUT");
    const bytes = Uint8Array.from(atob(input.slice(prefix[0].length)), (c) =>
      c.charCodeAt(0),
    );
    input = new Blob([bytes], { type: prefix[1] });
  }
  if (
    !input.size ||
    !/^image\/(jpeg|png|webp|gif|heif|heic|avif|bmp)$/i.test(input.type)
  )
    throw new VisionError("VISION_INVALID_INPUT");
  return createImageBitmap(input, { imageOrientation: "from-image" });
}

export function renderJpeg(
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  try {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new VisionError("VISION_INVALID_INPUT");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);
    draw(ctx);
    const url = canvas.toDataURL("image/jpeg", 0.92);
    if (!url.startsWith("data:image/jpeg;base64,"))
      throw new VisionError("VISION_INVALID_INPUT");
    return url;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

// Purely local. Re-encoding the oriented bitmap strips metadata before dispatch.
export async function prepareVisionImage(
  input: Blob | string,
  signal?: AbortSignal,
): Promise<PreparedVisionImage> {
  checkCancelled(signal);
  let bitmap: ImageBitmap | undefined;
  try {
    if (
      typeof input === "string"
        ? input.length > 16 * 1024 * 1024 + 64
        : input.size > maxVisionBytes
    )
      throw new VisionError("VISION_INVALID_INPUT");
    bitmap = await decodeImage(input);
    checkCancelled(signal);
    const image = bitmap;
    const { width, height } = image;
    if (!width || !height || width * height > 32_000_000)
      throw new VisionError("VISION_INVALID_INPUT");
    const encode = (w: number, h: number) =>
      renderJpeg(w, h, (ctx) => ctx.drawImage(image, 0, 0, w, h));
    const sourceDataUrl = encode(width, height);
    const ratio = Math.min(1, 2048 / Math.max(width, height));
    const requestDataUrl =
      ratio === 1
        ? sourceDataUrl
        : encode(
            Math.max(1, Math.round(width * ratio)),
            Math.max(1, Math.round(height * ratio)),
          );
    return { sourceDataUrl, width, height, requestDataUrl };
  } catch {
    checkCancelled(signal);
    throw new VisionError("VISION_INVALID_INPUT");
  } finally {
    bitmap?.close();
  }
}
