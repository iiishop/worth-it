import {
  presets,
  type CardFinishConfig,
  type CardPreset,
} from "./cardMaterialPreset";

export interface ImageSummary {
  imageLabels?: readonly (string | { text: string })[];
  // Normalized to 0..1. Omit unavailable statistics.
  centerSkinRatio?: number;
  edgeDensity?: number;
  darkContrast?: number;
  saturation?: number;
}
export interface MaterialRecommendation {
  recommendedPreset: CardPreset;
  portraitDetected: boolean;
  normalRecommended: boolean;
  defaultFinish: CardFinishConfig;
  reason: string;
}
export function recommendMaterial({
  imageLabels = [],
  centerSkinRatio = 0,
  edgeDensity = 0,
  darkContrast = 0,
  saturation = 0,
}: ImageSummary): MaterialRecommendation {
  const labels = imageLabels
    .map((label) => (typeof label === "string" ? label : label.text))
    .join(" ");
  const portraitDetected =
    /\b(person|people|face|portrait|selfie|smile|human|anime|cartoon)\b|人像|人脸|人物|动漫|自拍|卡通/i.test(
      labels,
    ) ||
    centerSkinRatio >= 0.65 ||
    (centerSkinRatio >= 0.45 && edgeDensity < 0.35 && saturation < 0.65);
  function pick(recommendedPreset: CardPreset, reason: string) {
    const defaultFinish = { ...presets[recommendedPreset] };
    return {
      recommendedPreset,
      portraitDetected,
      normalRecommended: defaultFinish.normalStrength > 0,
      defaultFinish,
      reason,
    };
  }
  if (portraitDetected)
    return pick("matte_silk", "可能含有人像，已关闭浮雕，保留自然肤质。");
  if (
    darkContrast >= 0.65 ||
    /\b(metal|electronics|computer|laptop|phone|smartphone|camera|digital)\b|金属|数码|手机/i.test(
      labels,
    )
  )
    return pick("brushed_metal", "拉丝高光衬托金属质感与暗部轮廓。");
  if (saturation >= 0.65) return pick("holo_lines", "彩色丝线呼应鲜艳图案。");
  if (
    edgeDensity >= 0.32 ||
    /texture|pattern|badge|still life|纹理|徽章|静物/i.test(labels)
  )
    return pick("emboss_normal", "轻浮雕突出纹理和图案边缘。");
  return pick("matte_silk", "柔光保留原图细节。");
}
export function portraitWarning(
  portraitDetected: boolean,
  finish: CardFinishConfig,
) {
  return portraitDetected && finish.normalStrength > 0
    ? "浮雕可能加深面部纹理，建议改用柔光珠光。"
    : null;
}
