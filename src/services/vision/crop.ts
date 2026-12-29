import { validBox, type NormalizedBox } from "./types";
import {
  checkCancelled,
  decodeImage,
  renderJpeg,
  type ImageSource,
} from "./imagePrep";

export function safeRegion(
  box: NormalizedBox,
  excluded: readonly NormalizedBox[],
) {
  if (!validBox(box) || box.width * box.height >= 0.75) return false;
  return excluded.every(
    (b) =>
      validBox(b) &&
      (b.x >= box.x + box.width ||
        b.y >= box.y + box.height ||
        box.x >= b.x + b.width ||
        box.y >= b.y + b.height),
  );
}

// Round inwards so an adjacent excluded pixel never enters the saved image.
export async function cropNormalizedRegion(
  source: ImageSource,
  box: NormalizedBox | null | undefined,
  excluded: readonly NormalizedBox[],
  signal?: AbortSignal,
): Promise<string | null> {
  checkCancelled(signal);
  if (!box || !safeRegion(box, excluded)) return null;
  const x = Math.ceil(box.x * source.width),
    y = Math.ceil(box.y * source.height);
  const w = Math.floor(box.x * source.width + box.width * source.width) - x;
  const h = Math.floor(box.y * source.height + box.height * source.height) - y;
  if (Math.min(w, h) < 32) return null;
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await decodeImage(source.sourceDataUrl);
    checkCancelled(signal);
    const image = bitmap;
    if (image.width !== source.width || image.height !== source.height)
      return null;
    const ratio = Math.min(1, 1440 / Math.max(w, h));
    const width = Math.max(1, Math.round(w * ratio)),
      height = Math.max(1, Math.round(h * ratio));
    return renderJpeg(width, height, (ctx) =>
      ctx.drawImage(image, x, y, w, h, 0, 0, width, height),
    );
  } catch {
    checkCancelled(signal);
    return null;
  } finally {
    bitmap?.close();
  }
}
