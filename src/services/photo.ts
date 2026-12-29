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
  VISION_NOT_CONFIGURED: "请先配置视觉服务",
  VISION_INVALID_INPUT: "图片无效或过大，请换图（最多 12 MiB、3200 万像素）",
  VISION_NETWORK: "无法连接视觉服务，请检查网络后重试",
  VISION_AUTH: "请检查视觉服务凭据",
  VISION_RATE_LIMIT: "请求频繁，请稍后重试",
  VISION_SERVER: "视觉服务暂不可用，请稍后重试",
  VISION_TIMEOUT: "识别超时，请重试",
  VISION_CANCELLED: "已停止识别",
  VISION_BAD_RESPONSE: "未读到有效结果，可重试或手填",
};
export function scanFailure(error: unknown) {
  const code = (error as { code?: unknown })?.code;
  return typeof code === "string" && Object.hasOwn(failures, code)
    ? failures[code as keyof typeof failures]
    : failures.VISION_BAD_RESPONSE;
}
