import {
  presets,
  parseFinish,
  type CardFinishConfig,
  type CardPreset,
} from "./cardMaterialPreset";
import type { Pixels } from "./textureGenerator";

export interface ImageSummary {
  imageLabels?: readonly (string | { text: string })[];
  centerSkinRatio?: number;
  edgeDensity?: number;
  darkContrast?: number;
  saturation?: number;
  brightness?: number;
}
export interface MaterialRecommendation {
  recommendedPreset: CardPreset;
  portraitDetected: boolean;
  normalRecommended: boolean;
  defaultFinish: CardFinishConfig;
  reason: string;
}

// Work on the bounded preview. Weight by alpha so transparent padding cannot
// turn a light illustration into a high-contrast night scene.
export function summarizeImage({ width, height, data }: Pixels): ImageSummary {
  let weight = 0,
    sum = 0,
    squares = 0,
    saturation = 0,
    edges = 0,
    skin = 0,
    center = 0;
  const previous = new Float32Array(width);
  for (let y = 0; y < height; y++) {
    let left = 0;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4,
        r = data[i],
        g = data[i + 1],
        b = data[i + 2],
        a = data[i + 3] / 255;
      const l = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      const max = Math.max(r, g, b);
      saturation += (a * (max - Math.min(r, g, b))) / Math.max(max, 1);
      sum += l * a;
      squares += l * l * a;
      weight += a;
      if (
        (x && Math.abs(left - l) > 0.12) ||
        (y && Math.abs(previous[x] - l) > 0.12)
      )
        edges += a;
      previous[x] = l;
      left = l;
      if (
        Math.abs((x + 0.5) / width - 0.5) < 0.24 &&
        Math.abs((y + 0.5) / height - 0.5) < 0.32
      ) {
        center += a;
        const cb = 128 - 0.169 * r - 0.331 * g + 0.5 * b,
          cr = 128 + 0.5 * r - 0.419 * g - 0.081 * b;
        if (cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173) skin += a;
      }
    }
  }
  if (!weight) return {};
  const brightness = sum / weight;
  const contrast = Math.sqrt(Math.max(0, squares / weight - brightness ** 2));
  return {
    brightness,
    saturation: saturation / weight,
    edgeDensity: edges / weight,
    centerSkinRatio: skin / Math.max(1, center),
    darkContrast: Math.min(1, contrast * 5 * (1 - brightness)),
  };
}

// Match whole ML Kit labels, not substrings in captions.
const people = new Set([
  "person",
  "people",
  "face",
  "portrait",
  "selfie",
  "smile",
  "human",
  "人像",
  "人脸",
  "人物",
  "自拍",
]);
const illustration = new Set(["anime", "cartoon", "动漫", "卡通"]);
const metallic = new Set([
  "metal",
  "electronics",
  "phone",
  "badge",
  "金属",
  "徽章",
]);
export function recommendMaterial({
  imageLabels = [],
  centerSkinRatio = 0,
  edgeDensity = 0,
  darkContrast = 0,
  saturation = 0,
  brightness = 0.5,
}: ImageSummary): MaterialRecommendation {
  const labels = imageLabels.map((l) =>
    (typeof l === "string" ? l : l.text).trim().toLowerCase(),
  );
  const drawing = labels.some((l) => illustration.has(l));
  const face =
    labels.some((l) => people.has(l)) ||
    centerSkinRatio >= 0.65 ||
    (centerSkinRatio >= 0.45 && edgeDensity < 0.35 && saturation < 0.65);
  const portraitDetected = face || drawing;
  function pick(recommendedPreset: CardPreset, reason: string) {
    const defaultFinish = protectFinish(
      presets[recommendedPreset],
      portraitDetected,
    );
    return {
      recommendedPreset,
      portraitDetected,
      normalRecommended: defaultFinish.normalStrength > 0,
      defaultFinish,
      reason,
    };
  }
  if (face) return pick("spot_uv_matte", "人像保留自然肤质，关闭浮雕。");
  if (drawing || labels.includes("illustration"))
    return pick("champagne_foil_emboss", "香槟细闪衬托插画线条。");
  if (labels.some((l) => metallic.has(l)))
    return pick("brushed_gilded", "拉丝鎏金突出金属细节。");
  if (darkContrast >= 0.65 || brightness < 0.32)
    return pick("holo_cold_foil", "冷烫描边突出暗部轮廓。");
  if (edgeDensity >= 0.12)
    return pick("champagne_foil_emboss", "香槟烫印勾勒清晰线条。");
  if (brightness >= 0.72)
    return pick("satin_ice_prism", "珠光冰晶衬托明亮底色。");
  if (saturation >= 0.65)
    return pick("holo_cold_foil", "冷烫虹彩呼应高饱和图案。");
  return pick("spot_uv_matte", "透明光油保留原图色彩。");
}
export function protectFinish(
  value: CardFinishConfig,
  portraitDetected: boolean,
) {
  const finish = parseFinish(value);
  if (
    portraitDetected ||
    finish.portraitProtected ||
    finish.preset === "spot_uv_matte"
  )
    finish.normalStrength = 0;
  return finish;
}
export function portraitWarning(
  portraitDetected: boolean,
  finish: CardFinishConfig,
) {
  return portraitDetected && finish.normalStrength > 0
    ? "已关闭浮雕，避免加深面部纹理。"
    : null;
}
