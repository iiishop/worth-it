import { suggestFinish } from "../graphics/materialImage";
import type { CardFinishConfig } from "../graphics/cardMaterialPreset";
import { recognizeText } from "./nativeScreenshot";
import { isPrivateOrderText } from "./orderScreenshotPrivacy";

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
async function check(dataUrl: string) {
  const result = await recognizeText({
    dataUrl,
    includeLabels: true,
    requireLabels: true,
  });
  if (!result?.ocrComplete || !result.imageLabels?.length)
    throw Error("本机检测不可用，未保存图片");
  const text = result.lines
    .map((l) => l.text)
    .join("")
    .normalize("NFKC")
    .replace(/\s/g, "");
  if (
    isPrivateOrderText(text) ||
    /支付|收款|付款|转账|到账|交易|账单|余额|证件|护照|驾驶证|有效期|签发|居民|出生|订单|银行卡|\d{4}|visa|mastercard|unionpay|validthru|passport|payment|receipt|debit|credit/i.test(
      text,
    ) ||
    result.imageLabels.some(({ label }) =>
      /card|passport|document|screenshot|receipt|license|identity|money|banknote/i.test(
        label,
      ),
    )
  )
    throw Error("图片可能包含敏感信息，请换图");
  return result.imageLabels.map((l) => l.label);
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
    // Check outside the final crop as well. Never write the source or OCR output.
    const ratio = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
    const labels = await check(
      render(Math.ceil(bitmap.width * ratio), Math.ceil(bitmap.height * ratio)),
    );
    const image = render(1140, 717);
    const cropLabels = await check(image);
    if (onFinish)
      onFinish(await suggestFinish(image, [...labels, ...cropLabels]));
    return image;
  } finally {
    bitmap.close();
  }
}
