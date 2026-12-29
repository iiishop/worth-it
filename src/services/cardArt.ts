import { suggestFinish } from "../graphics/materialImage";
import type { CardFinishConfig } from "../graphics/cardMaterialPreset";

export type CardArt = { accountId: string; image: string };
function decode(file: Blob) {
  return createImageBitmap(file, { imageOrientation: "from-image" });
}
function jpeg(url: string) {
  if (
    url.length > 4000000 ||
    !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(url)
  )
    throw Error("卡面无效");
  return new Blob(
    [Uint8Array.from(atob(url.split(",")[1]), (c) => c.charCodeAt(0))],
    { type: "image/jpeg" },
  );
}
export async function readableArt(image: string) {
  try {
    const bitmap = await decode(jpeg(image));
    bitmap.close();
    return true;
  } catch {
    return false;
  }
}
export async function encodeCardArt(
  source: Blob | string,
  onFinish?: (finish: CardFinishConfig) => void,
) {
  const bitmap = await decode(
    typeof source === "string" ? jpeg(source) : source,
  );
  try {
    function render(width: number, height: number) {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) throw Error("无法处理卡面");
      const scale = Math.max(width / bitmap.width, height / bitmap.height);
      const w = bitmap.width * scale,
        h = bitmap.height * scale;
      context.drawImage(bitmap, (width - w) / 2, (height - h) / 2, w, h);
      return canvas.toDataURL("image/jpeg", 0.9);
    }
    const image = render(1140, 717);
    if (onFinish) onFinish(await suggestFinish(image));
    return image;
  } finally {
    bitmap.close();
  }
}
