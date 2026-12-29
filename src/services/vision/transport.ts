import { Capacitor, registerPlugin } from "@capacitor/core";
import {
  VisionError,
  type VisionRequest,
  type VisionResponse,
  type VisionTransport,
} from "./types";

// Android must validate URL again, disable redirects, cookies and logging,
// return HTTP failures as status/body, and cancel the OkHttp call by ID.
export interface VisionHttp {
  request(
    input: VisionRequest & { requestId: string },
  ): Promise<VisionResponse>;
  cancel(input: { requestId: string }): Promise<void>;
}
const plugin = registerPlugin<VisionHttp>("VisionHttp");

export function nativeTransport(bridge: VisionHttp): VisionTransport {
  return async (request, signal) => {
    signal.throwIfAborted();
    const requestId = crypto.randomUUID();
    const cancel = () => {
      void bridge.cancel({ requestId }).catch(() => {});
    };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      return await bridge.request({ ...request, requestId });
    } catch (error) {
      if ((error as { code?: unknown })?.code === "VISION_TIMEOUT")
        throw new VisionError("VISION_TIMEOUT");
      throw new VisionError("VISION_NETWORK");
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  };
}
export const visionTransport: VisionTransport = async (request, signal) => {
  if (Capacitor.getPlatform() === "android")
    return nativeTransport(plugin)(request, signal);
  const response = await fetch(request.url, {
    method: "POST",
    headers: request.headers,
    body: request.body,
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal,
  });
  return { status: response.status, body: await response.text() };
};
