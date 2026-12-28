import {
  Capacitor,
  registerPlugin,
  type PluginListenerHandle,
} from "@capacitor/core";
import type { OcrResult } from "./orderScreenshotTypes";

export type ScreenshotInput = (
  { dataUrl: string; uri?: never } | { uri: string; dataUrl?: never }
) & { includeLabels?: boolean; requireLabels?: boolean; requestId?: string };
export interface ScreenshotEngine {
  recognizeText(input: ScreenshotInput): Promise<
    OcrResult & {
      rotation?: -90 | 0 | 90;
    }
  >;
  cancelRecognition?(input: { requestId: string }): Promise<void>;
}
export interface SharedScreenshot {
  id: string;
  dataUrl: string;
}
export interface ScreenshotInbox {
  addListener(
    event: "screenshotAvailable",
    wake: () => void,
  ): Promise<PluginListenerHandle>;
  peekScreenshot(): Promise<Partial<SharedScreenshot> & { code?: string }>;
  acknowledgeScreenshot(input: { id: string }): Promise<void>;
}

const native =
  Capacitor.getPlatform() === "android"
    ? registerPlugin<
        ScreenshotEngine &
          ScreenshotInbox & {
            imageLabels(input: {
              dataUrl: string;
            }): Promise<Pick<OcrResult, "imageLabels">>;
            capturePhoto(): Promise<{ dataUrl?: string }>;
          }
      >("OrderScreenshot")
    : undefined;

// A cover needs local labels only. Never enqueue a second text scan on save.
export async function coverLabels(dataUrl: string) {
  if (!native || !dataUrl.startsWith("data:")) return;
  const result = await native.imageLabels({ dataUrl });
  return result.imageLabels?.map(({ label }) => label);
}

export async function capturePhoto() {
  if (!native) throw new Error("Camera unavailable");
  return (await native.capturePhoto()).dataUrl;
}

export async function recognizeText(
  input: ScreenshotInput,
  engine: ScreenshotEngine | undefined = native,
  signal?: AbortSignal,
) {
  if (!engine) return null;
  if (!signal) return engine.recognizeText(input);
  signal.throwIfAborted();
  const requestId = crypto.randomUUID();
  const cancel = () => {
    void engine.cancelRecognition?.({ requestId }).catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const result = await engine.recognizeText({ ...input, requestId });
    signal.throwIfAborted();
    return result;
  } catch (error) {
    signal.throwIfAborted();
    if (
      typeof (error as { code?: unknown })?.code === "string" &&
      String((error as { code: string }).code).startsWith("OCR_")
    )
      throw error;
    throw { code: "OCR_BRIDGE" };
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

// Serialize startup and event reads across remounts. Keep only the last ID
// so a lost acknowledgement can be retried without retaining image data.
const delivered = new WeakMap<ScreenshotInbox, string>();
let reads = Promise.resolve();

export function listenForScreenshots(
  receive: (image: SharedScreenshot) => void,
  onError: (code?: string) => void,
  inbox: ScreenshotInbox | undefined = native,
) {
  if (!inbox) return () => {};
  let active = true;
  const fail = () => {
    if (active) onError();
  };
  const wake = () => {
    reads = reads
      .then(async () => {
        while (active) {
          const { id, dataUrl, code } = await inbox.peekScreenshot();
          if (!active || !id) return;
          if (delivered.get(inbox) !== id) {
            if (dataUrl) receive({ id, dataUrl });
            else onError(code);
            delivered.set(inbox, id);
          }
          await inbox.acknowledgeScreenshot({ id });
        }
      })
      .catch(fail);
  };
  const registration = inbox.addListener("screenshotAvailable", wake);
  registration.then(wake, fail);
  return () => {
    active = false;
    void registration.then((handle) => handle.remove()).catch(fail);
  };
}
