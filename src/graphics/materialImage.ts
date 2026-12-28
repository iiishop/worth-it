import { recognizeText } from "../services/nativeScreenshot";
import { recommendMaterial, summarizeImage } from "./portraitGuard";
import type { CardFinishConfig } from "./cardMaterialPreset";
import type { Pixels } from "./textureGenerator";

export async function materialPixels(
  image?: string,
  theme = "metal",
): Promise<Pixels> {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("无法读取卡面");
  canvas.width = 512;
  if (image) {
    const img = new Image();
    img.referrerPolicy = "no-referrer";
    img.crossOrigin = "anonymous";
    img.src = image;
    await img.decode();
    const scale = Math.min(
      1,
      512 / Math.max(img.naturalWidth, img.naturalHeight),
    );
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  } else {
    canvas.height = 322;
    const hue =
      Array.from(theme).reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 65, 0) +
      195;
    const metal = ctx.createLinearGradient(0, 0, 512, 200);
    [16, 38, 22, 12, 28].forEach((light, i) =>
      metal.addColorStop(i / 4, `hsl(${hue} 35% ${light}%)`),
    );
    ctx.fillStyle = metal;
    ctx.fillRect(0, 0, 512, 322);
    ctx.fillStyle = "#ffffff0a";
    for (let y = 0; y < 322; y += 2) ctx.fillRect(0, y, 512, 1);
  }
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

export async function suggestFinish(
  image: string,
  labels?: string[],
  pixels?: Pixels,
): Promise<CardFinishConfig> {
  const imageLabels =
    labels ??
    (image.startsWith("data:")
      ? (
          await recognizeText({
            dataUrl: image,
            includeLabels: true,
            requireLabels: true,
          }).catch(() => null)
        )?.imageLabels?.map((l) => l.label)
      : undefined);
  const sample = pixels ?? (await materialPixels(image).catch(() => undefined));
  const auto = recommendMaterial({
    ...(sample && summarizeImage(sample)),
    imageLabels,
  });
  return auto.portraitDetected
    ? { ...auto.defaultFinish, portraitProtected: true }
    : auto.defaultFinish;
}
