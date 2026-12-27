export async function compress(file: Blob) {
  const bitmap = await createImageBitmap(file);
  try {
    const ratio = Math.min(1, 1440 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
    canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject()), "image/jpeg", 0.82),
    );
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  } finally {
    bitmap.close();
  }
}

// Diagnostics are limited to constant stage codes. Never forward a File,
// a system exception message or the image payload to logs or UI.
const failures = {
  CAMERA_UNAVAILABLE: "拍摄未完成，请重拍或从相册选图",
  SHARE_ACCESS: "无法读取分享图片，请从相册重新选择",
  SHARE_BUSY: "待处理图片已满，请处理后重选",
  INPUT_EMPTY: "图片为空，请重新选图",
  INPUT_READ: "无法读取图片，请重新授权选图",
  INPUT_LIMIT: "图片超过 12 MiB，请裁剪后重试",
  OCR_DECODE: "图片解码失败，请换图",
  OCR_ENGINE: "本机文字识别引擎出错，请重试",
  OCR_LABELS: "实物识别失败，请重试",
  OCR_BUSY: "本机识别繁忙，请稍后重试",
  OCR_BRIDGE: "本机识别服务未连接，请重试",
  OCR_RESULT: "识别结果处理失败，请重试",
};

export function scanFailure(error: unknown) {
  const code = (error as { code?: unknown })?.code;
  return typeof code === "string" && Object.hasOwn(failures, code)
    ? failures[code as keyof typeof failures]
    : failures.OCR_RESULT;
}

export async function ocrInput(
  file: File,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  if (!file.size) throw { code: "INPUT_EMPTY" };
  if (file.size > 12 * 1024 * 1024) throw { code: "INPUT_LIMIT" };
  // Preserve the encoded pixels and EXIF. The native decoder applies orientation once.
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const stop = () => reader.abort();
    signal?.addEventListener("abort", stop, { once: true });
    reader.onloadend = () => signal?.removeEventListener("abort", stop);
    reader.onabort = () => reject(new DOMException("Cancelled", "AbortError"));
    reader.onerror = () => reject({ code: "INPUT_READ" });
    reader.onload = () => {
      if (typeof reader.result !== "string")
        return reject({ code: "INPUT_READ" });
      resolve(reader.result);
    };
    try {
      reader.readAsDataURL(file);
    } catch {
      signal?.removeEventListener("abort", stop);
      reject({ code: "INPUT_READ" });
    }
  });
}

// Only a confirmed non-text photo may become a full-frame cover.
// Decode locally, without a network or Capacitor HTTP request.
export async function photoCover(url: string) {
  const comma = url.indexOf(",");
  const bytes = Uint8Array.from(atob(url.slice(comma + 1)), (c) =>
    c.charCodeAt(0),
  );
  return compress(new Blob([bytes], { type: url.slice(5, url.indexOf(";")) }));
}
