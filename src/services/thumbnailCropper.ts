import type {
  NormalizedBox,
  RecognitionMode,
  ThumbnailAnchor,
} from "./orderScreenshotTypes";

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
  const background = borderColor(pixels, grid, grid);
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
      if (contrast(pixels, i, background) > 20) {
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

// Sample the card margin, not the centre of the product. Quantize before
// voting to tolerate compression noise in nearly uniform backgrounds.
function borderColor(data: Uint8ClampedArray, w: number, h: number) {
  const counts = new Map<number, number>();
  let best = 0,
    offset = 0;
  function vote(i: number) {
    const key =
      (data[i] >> 4) * 256 + (data[i + 1] >> 4) * 16 + (data[i + 2] >> 4);
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    if (count > best) {
      best = count;
      offset = i;
    }
  }
  for (let x = 0; x < w; x++) {
    vote(x * 4);
    vote(((h - 1) * w + x) * 4);
  }
  for (let y = 0; y < h; y++) {
    vote(y * w * 4);
    vote((y * w + w - 1) * 4);
  }
  return data.slice(offset, offset + 3);
}
function contrast(data: Uint8ClampedArray, i: number, bg: Uint8ClampedArray) {
  return Math.max(
    Math.abs(data[i] - bg[0]),
    Math.abs(data[i + 1] - bg[1]),
    Math.abs(data[i + 2] - bg[2]),
  );
}
function intersects(a: NormalizedBox, b: NormalizedBox) {
  return (
    a.x < b.x + b.width &&
    a.y < b.y + b.height &&
    a.x + a.width > b.x &&
    a.y + a.height > b.y
  );
}

export function detectProductImageBounds(
  width: number,
  height: number,
  rgba: Uint8ClampedArray,
  anchor: ThumbnailAnchor | null,
  privateBoxes: NormalizedBox[] = [],
): NormalizedBox | null {
  if (
    !anchor ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    rgba.length !== width * height * 4
  )
    return null;
  const { textBox: b, upperBoundY, lowerBoundY, side } = anchor;
  if (
    ![b.x, b.y, b.width, b.height, upperBoundY, lowerBoundY].every(
      (v) => v >= 0 && v <= 1,
    ) ||
    b.width <= 0 ||
    b.height <= 0 ||
    b.x + b.width > 1.000001 ||
    b.y < upperBoundY ||
    b.y + b.height > lowerBoundY + 1e-6
  )
    return null;
  const left = side === "left" ? 0 : Math.ceil((b.x + b.width) * width);
  const w = side === "left" ? Math.floor(b.x * width) : width - left;
  const line = b.height * height,
    baseline = (b.y + b.height / 2) * height;
  const top = Math.max(
    Math.round(upperBoundY * height),
    Math.floor(baseline - w),
  );
  const h =
    Math.min(Math.round(lowerBoundY * height), Math.ceil(baseline + w)) - top;
  const min = Math.max(28, line * 1.6);
  if (w < min || h < min || w * h > 8000000) return null;
  const pixels = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const start = ((y + top) * width + left) * 4;
    pixels.set(rgba.subarray(start, start + w * 4), y * w * 4);
  }
  const bg = borderColor(pixels, w, h);
  const mask = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  for (let i = 0; i < mask.length; i++)
    if (pixels[i * 4 + 3] > 128 && contrast(pixels, i * 4, bg) > 20)
      mask[i] = 1;
  let best: NormalizedBox | null = null,
    score = 0;
  const excluded = [...anchor.excludeBoxes, ...privateBoxes];
  // Flood fill in the product column. Do not erase privacy boxes before
  // segmentation: the remainder of a partially masked tile is unsafe too.
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start]) continue;
    let count = 0,
      x0 = w,
      x1 = 0,
      y0 = h,
      y1 = 0;
    function visit(i: number) {
      if (mask[i]) {
        mask[i] = 0;
        queue[count++] = i;
      }
    }
    visit(start);
    for (let i = 0; i < count; i++) {
      const p = queue[i],
        x = p % w,
        y = Math.floor(p / w);
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
      if (x > 0) visit(p - 1);
      if (x < w - 1) visit(p + 1);
      visit(p - w);
      visit(p + w);
    }
    const dx = x1 - x0 + 1,
      dy = y1 - y0 + 1;
    if (
      Math.min(dx, dy) < min ||
      Math.max(dx, dy) > Math.min(dx, dy) * 1.5 ||
      count < dx * dy * 0.32
    )
      continue;
    if (
      top + y0 > baseline ||
      top + y1 < baseline ||
      baseline - top - y0 > dy * 0.72
    )
      continue;
    // A component cut by a neighbouring row is not a verified image.
    // Check the next scanline in the original, without expanding the crop.
    function continues(y: number) {
      if (y < 0 || y >= height) return false;
      let n = 0;
      for (let x = x0; x <= x1; x++) {
        if (contrast(rgba, 4 * (y * width + left + x), bg) > 20) n++;
      }
      return n > dx / 3;
    }
    if (
      (y0 === 0 && continues(top - 1)) ||
      (y1 === h - 1 && continues(top + h))
    )
      continue;
    const gap = side === "left" ? w - x1 - 1 : x0;
    if (gap > dx || count <= score) continue;
    // A filled circular portrait has almost no foreground outside
    // its inscribed ellipse, even when the photo itself is textured.
    if (
      Math.abs(dx - dy) < min / 3 &&
      Math.abs(count / (dx * dy) - Math.PI / 4) < 0.06
    ) {
      let outside = 0;
      for (let i = 0; i < count; i++) {
        const x = (2 * ((queue[i] % w) - x0) + 1) / dx - 1;
        const y = (2 * (Math.floor(queue[i] / w) - y0) + 1) / dy - 1;
        if (x * x + y * y > 1.06) outside++;
      }
      if (outside < count * 0.02) continue;
    }
    // A white motif inside a solid tile may match the page background.
    // Measure variation inside the component outline, including holes,
    // without counting the outside margin of a rounded tile.
    let sum = 0,
      squares = 0,
      samples = 0;
    const spans = new Int32Array(dy * 2);
    spans.fill(w, 0, dy);
    for (let i = 0; i < count; i++) {
      const x = queue[i] % w,
        y = Math.floor(queue[i] / w) - y0;
      spans[y] = Math.min(spans[y], x);
      spans[y + dy] = Math.max(spans[y + dy], x);
    }
    for (let y = 0; y < dy; y++) {
      for (let x = spans[y]; x <= spans[y + dy]; x++) {
        const p = 4 * ((y + y0) * w + x);
        const intensity = (pixels[p] + pixels[p + 1] + pixels[p + 2]) / 3;
        sum += intensity;
        squares += intensity * intensity;
        samples++;
      }
    }
    if (squares / samples - (sum / samples) ** 2 < 36) continue;
    const box = {
      x: (left + x0) / width,
      y: (top + y0) / height,
      width: dx / width,
      height: dy / height,
    };
    if (excluded.some((r) => intersects(box, r))) continue;
    score = count;
    best = box;
  }
  return best;
}

export async function cropProductThumbnail(
  sourceDataUrl: string,
  anchor: ThumbnailAnchor | null | undefined,
  privateBoxes: NormalizedBox[] = [],
) {
  if (
    !anchor ||
    !/^data:image\/(jpeg|png|webp);base64,/.test(sourceDataUrl) ||
    typeof Image === "undefined"
  )
    return null;
  try {
    const image = new Image();
    image.src = sourceDataUrl;
    await image.decode();
    const { naturalWidth: w, naturalHeight: h } = image;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const scale = Math.min(1, 1600 / w, Math.sqrt(6000000 / (w * h)));
    const width = (canvas.width = Math.round(w * scale)),
      height = (canvas.height = Math.round(h * scale));
    ctx.drawImage(image, 0, 0, width, height);
    const box = detectProductImageBounds(
      width,
      height,
      ctx.getImageData(0, 0, width, height).data,
      anchor,
      privateBoxes,
    );
    if (!box) return null;
    const sw = box.width * w,
      sh = box.height * h;
    const ratio = Math.min(1, 1024 / Math.max(sw, sh));
    canvas.width = Math.round(sw * ratio);
    canvas.height = Math.round(sh * ratio);
    ctx.drawImage(
      image,
      box.x * w,
      box.y * h,
      sw,
      sh,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    const dataUrl = canvas.toDataURL("image/jpeg", 0.9);
    if (!dataUrl.startsWith("data:image/jpeg;base64,")) return null;
    return { dataUrl, thumbnailCropBox: box };
  } catch {
    return null;
  }
}
