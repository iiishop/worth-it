export interface Pixels {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

function size(w: number, h: number) {
  if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w < 1 || h < 1)
    throw new RangeError("Invalid texture size");
  return w * h;
}

// Center-sample oversized inputs before allocating any intermediate maps.
export function downsample(image: Pixels): Pixels {
  const { width: w, height: h, data } = image;
  if (size(w, h) * 4 !== data.length)
    throw new RangeError("Invalid RGBA length");
  const scale = Math.max(w, h) / 512;
  if (scale <= 1) return image;
  const width = Math.max(1, Math.round(w / scale)),
    height = Math.max(1, Math.round(h / scale));
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i =
        4 *
        (Math.floor(((y + 0.5) * h) / height) * w +
          Math.floor(((x + 0.5) * w) / width));
      out.set(data.subarray(i, i + 4), 4 * (y * width + x));
    }
  return { width, height, data: out };
}

function neighborhood(image: Pixels) {
  const { width: w, height: h, data } = downsample(image);
  const luma = new Float32Array(w * h);
  for (let i = 0; i < luma.length; i++) {
    const p = i * 4;
    luma[i] =
      ((data[p] * 0.2126 + data[p + 1] * 0.7152 + data[p + 2] * 0.0722) *
        data[p + 3]) /
      65025;
  }
  const smooth = new Float32Array(w * h);
  for (let i = 0; i < luma.length; i++) {
    const l = i % w ? 1 : 0,
      r = i % w === w - 1 ? 0 : 1,
      u = i < w ? 0 : w,
      d = i >= w * (h - 1) ? 0 : w;
    smooth[i] =
      (luma[i - u - l] +
        2 * luma[i - u] +
        luma[i - u + r] +
        2 * luma[i - l] +
        4 * luma[i] +
        2 * luma[i + r] +
        luma[i + d - l] +
        2 * luma[i + d] +
        luma[i + d + r]) /
      16;
  }
  return { w, h, luma, smooth };
}

// Tangent axes follow image coordinates (+Y down). Height rises toward white.
export function generateNormalMap(image: Pixels, strength = 1) {
  const { w, h, smooth: s } = neighborhood(image);
  const out = new Uint8Array(w * h * 4);
  const gain = Number.isFinite(strength) ? Math.max(0, strength) : 0;
  for (let i = 0; i < s.length; i++) {
    const l = i % w ? 1 : 0,
      r = i % w === w - 1 ? 0 : 1,
      u = i < w ? 0 : w,
      d = i >= w * (h - 1) ? 0 : w;
    const x =
      (s[i - u - l] -
        s[i - u + r] +
        2 * (s[i - l] - s[i + r]) +
        (s[i + d - l] - s[i + d + r])) *
      gain;
    const y =
      (s[i - u - l] -
        s[i + d - l] +
        2 * (s[i - u] - s[i + d]) +
        (s[i - u + r] - s[i + d + r])) *
      gain;
    const k = 127 / Math.sqrt(1 + x * x + y * y);
    out[i * 4] = Math.round(128 + x * k);
    out[i * 4 + 1] = Math.round(128 + y * k);
    out[i * 4 + 2] = Math.round(128 + k);
    out[i * 4 + 3] = 255;
  }
  return out;
}

// One R8 channel, higher values mean more varnish.
export function generateGlossMask(image: Pixels) {
  const { luma, smooth } = neighborhood(image);
  return Uint8Array.from(smooth, (v, i) =>
    Math.round(255 * Math.min(1, 0.8 * v * v + 1.6 * Math.abs(luma[i] - v))),
  );
}

// RG8: fine diffraction ridges and the phase of a wider prism band.
export function generateHoloPattern(
  width: number,
  height: number,
  angleDeg = 34,
) {
  const count = size(width, height);
  if (Math.max(width, height) > 512 || !Number.isFinite(angleDeg))
    throw new RangeError("Invalid pattern");
  const map = new Uint8Array(count * 2);
  const angle = (angleDeg * Math.PI) / 180,
    dx = Math.cos(angle),
    dy = Math.sin(angle);
  for (let i = 0; i < count; i++) {
    const distance = (i % width) * dx + Math.floor(i / width) * dy;
    const ridge = Math.abs(distance / 5 - Math.round(distance / 5));
    map[2 * i] = Math.round(255 * Math.max(0, 1 - ridge * 4));
    map[2 * i + 1] = Math.round(127.5 * (1 + Math.sin(distance * 0.085)));
  }
  return map;
}
