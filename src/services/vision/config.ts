import { VisionError, type VisionConfig } from "./types";

const key = "worthit.vision.v1";

function localHost(host: string) {
  if (host === "localhost" || host === "[::1]") return true;
  // URL has already canonicalized the hostname and validated IPv4 octets.
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) return false;
  const [a, b] = host.split(".").map(Number);
  return (
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

export function validateVisionConfig(value: VisionConfig): VisionConfig {
  if (
    !value ||
    ![value.baseUrl, value.model, value.apiKey].every(
      (v) => typeof v === "string" && v.trim(),
    )
  ) {
    throw new VisionError("VISION_NOT_CONFIGURED");
  }
  const { baseUrl, model, apiKey } = value;
  let url: URL;
  try {
    url = new URL(baseUrl.trim());
  } catch {
    throw new VisionError("VISION_INVALID_INPUT");
  }
  if (
    url.username ||
    url.password ||
    /[?#\\\p{Cc}]/u.test(baseUrl) ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && localHost(url.hostname))
    ) ||
    /\p{Cc}/u.test(model) ||
    !/^[!-~]+$/.test(apiKey.trim())
  )
    throw new VisionError("VISION_INVALID_INPUT");
  return {
    baseUrl: url.href.replace(/\/+$/, ""),
    model: model.trim(),
    apiKey: apiKey.trim(),
  };
}

export function loadVisionConfig(): VisionConfig | null {
  try {
    return validateVisionConfig(
      JSON.parse(localStorage.getItem(key) ?? "null"),
    );
  } catch {
    return null;
  }
}

export function saveVisionConfig(value: VisionConfig) {
  const config = validateVisionConfig(value);
  try {
    localStorage.setItem(key, JSON.stringify(config));
  } catch {
    throw new VisionError("VISION_NOT_CONFIGURED");
  }
}
export function clearVisionConfig() {
  try {
    localStorage.removeItem(key);
  } catch {
    throw new VisionError("VISION_NOT_CONFIGURED");
  }
}
