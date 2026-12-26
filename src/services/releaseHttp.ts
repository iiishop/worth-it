import { Capacitor, CapacitorHttp } from "@capacitor/core";

const timeout = 10000;
const hosts = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);
export function assetUrl(raw: string) {
  const url = new URL(raw);
  if (
    url.protocol !== "https:" ||
    !hosts.has(url.hostname) ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    /[\\\s]/.test(raw)
  )
    throw new ReleaseError("unsafe_url");
  return url.href;
}
export class ReleaseError extends Error {
  constructor(
    readonly reason:
      | "unsafe_url"
      | "rate_limit"
      | "timeout"
      | "network"
      | "no_apk"
      | "checksum"
      | "invalid_release",
  ) {
    super(reason);
  }
}

async function request(
  url: string,
  signal: AbortSignal,
  hops = 0,
): Promise<unknown> {
  let status: number, data: unknown;
  if (Capacitor.getPlatform() === "android") {
    const response = await CapacitorHttp.get({
      url,
      responseType: "text",
      disableRedirects: true,
      connectTimeout: timeout,
      readTimeout: timeout,
    });
    signal.throwIfAborted();
    status = response.status;
    if (status >= 300 && status < 400) {
      const location = Object.entries(response.headers).find(
        ([key]) => key.toLowerCase() === "location",
      )?.[1];
      if (!location || hops >= 3) throw new ReleaseError("unsafe_url");
      return request(assetUrl(new URL(location, url).href), signal, hops + 1);
    }
    data = response.data;
  } else {
    const response = await fetch(url, {
      signal,
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      cache: "no-store",
    });
    status = response.status;
    data = await response.text();
  }
  if (status === 403 || status === 429) throw new ReleaseError("rate_limit");
  if (status !== 200) throw new ReleaseError("network");
  return data;
}
export async function releaseHttp(url: string) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    return await Promise.race([
      request(url, controller.signal),
      new Promise<never>((_, reject) =>
        controller.signal.addEventListener("abort", () =>
          reject(new ReleaseError("timeout")),
        ),
      ),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
