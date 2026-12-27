import type { NormalizedBox, RecognitionMode } from "./orderScreenshotTypes";

type Square = { x: number; y: number; size: number };

// Search only inside the parser's primary item anchor. Never hunt for
// a more colorful tile elsewhere when the anchor is missing or empty.
export function thumbnailRegion(
  width: number,
  height: number,
  box: NormalizedBox,
  mode: RecognitionMode,
): Square | null {
  const { x, y, width: w, height: h } = box;
  if (
    ![x, y, w, h, width, height].every(Number.isFinite) ||
    x < 0 ||
    y < 0 ||
    w <= 0 ||
    h <= 0 ||
    x + w > 1.000001 ||
    y + h > 1.000001
  )
    return null;
  if (mode === "order_screenshot" && (x + w > 0.39 || w < 0.1 || y >= 0.75))
    return null;
  const a = width * w,
    b = height * h;
  const size = Math.floor(Math.min(a, b));
  if (size < 40 || Math.max(a, b) > size * 1.25) return null;
  return {
    x: Math.round(x * width + (a - size) / 2),
    y: Math.round(y * height + (b - size) / 2),
    size,
  };
}

const grid = 96;
export function refineThumbnail(
  region: Square,
  pixels: Uint8ClampedArray,
  fullSlot = false,
): Square | null {
  let left = grid,
    top = grid,
    right = -1,
    bottom = -1;
  const sums = [0, 0, 0],
    squares = [0, 0, 0];
  let count = 0;
  const rows = new Uint16Array(grid),
    cols = new Uint16Array(grid);
  for (let y = 0; y < grid; y++) {
    for (let x = 0; x < grid; x++) {
      const i = (y * grid + x) * 4;
      for (let channel = 0; channel < 3; channel++) {
        const value = pixels[i + channel];
        sums[channel] += value;
        squares[channel] += value * value;
      }
      if (Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) < 235) {
        rows[y]++;
        cols[x]++;
        count++;
      }
    }
  }
  const n = grid * grid;
  if (
    count < n * 0.05 ||
    squares.every((sum, i) => sum / n - (sums[i] / n) ** 2 < 30)
  )
    return null;
  for (let i = 0; i < grid; i++) {
    if (rows[i] >= 4) {
      top = Math.min(top, i);
      bottom = i + 1;
    }
    if (cols[i] >= 4) {
      left = Math.min(left, i);
      right = i + 1;
    }
  }
  if (fullSlot) return count > n * 0.08 ? region : null;
  if (Math.min(right - left, bottom - top) < grid * 0.24) return null;
  const side = Math.min(grid, Math.max(right - left, bottom - top) + 6);
  const scale = region.size / grid;
  const size = Math.round(side * scale);
  const offset = (center: number) =>
    Math.min(
      region.size - size,
      Math.max(0, Math.round((center - side / 2) * scale)),
    );
  return {
    x: region.x + offset((left + right) / 2),
    y: region.y + offset((top + bottom) / 2),
    size,
  };
}

export async function cropThumbnail(
  sourceDataUrl: string,
  box: NormalizedBox | null,
  mode: RecognitionMode = "order_screenshot",
  fullSlot = false,
) {
  if (
    !box ||
    !/^data:image\/(jpeg|png|webp);base64,/.test(sourceDataUrl) ||
    sourceDataUrl.length > 16 * 1024 * 1024 + 40 ||
    typeof Image === "undefined"
  )
    return null;
  const image = new Image();
  try {
    image.src = sourceDataUrl;
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image;
    const region = thumbnailRegion(width, height, box, mode);
    if (!region) return null;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    function draw(
      context: CanvasRenderingContext2D,
      area: Square,
      side: number,
    ) {
      canvas.width = canvas.height = side;
      context.fillStyle = "#fff";
      context.fillRect(0, 0, side, side);
      context.imageSmoothingQuality = "high";
      context.drawImage(
        image,
        area.x,
        area.y,
        area.size,
        area.size,
        0,
        0,
        side,
        side,
      );
    }
    draw(ctx, region, grid);
    const refined = refineThumbnail(
      region,
      ctx.getImageData(0, 0, grid, grid).data,
      fullSlot,
    );
    if (!refined) return null;
    draw(ctx, refined, Math.min(1024, refined.size));
    const dataUrl = canvas.toDataURL("image/jpeg", 0.9);
    if (!dataUrl.startsWith("data:image/jpeg;base64,")) return null;
    return {
      sourceDataUrl,
      dataUrl,
      thumbnailCropBox: {
        x: refined.x / width,
        y: refined.y / height,
        width: refined.size / width,
        height: refined.size / height,
      },
    };
  } catch {
    return null;
  }
}
