import {
  Capacitor,
  registerPlugin,
  type PluginListenerHandle,
} from "@capacitor/core";
import type { OcrResult } from "./orderScreenshotTypes";

export type ScreenshotInput =
  { dataUrl: string; uri?: never } | { uri: string; dataUrl?: never };
export interface ScreenshotEngine {
  recognizeText(input: ScreenshotInput): Promise<OcrResult>;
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
  peekScreenshot(): Promise<Partial<SharedScreenshot>>;
  acknowledgeScreenshot(input: { id: string }): Promise<void>;
}

const native =
  Capacitor.getPlatform() === "android"
    ? registerPlugin<
        ScreenshotEngine &
          ScreenshotInbox & { capturePhoto(): Promise<{ dataUrl?: string }> }
      >("OrderScreenshot")
    : undefined;

export async function capturePhoto() {
  if (!native) throw new Error("Camera unavailable");
  return (await native.capturePhoto()).dataUrl;
}

export async function recognizeText(
  input: ScreenshotInput,
  engine: ScreenshotEngine | undefined = native,
) {
  if (!engine) return null;
  return engine.recognizeText(input);
}

// Serialize startup and event reads across remounts. Keep only the last ID
// so a lost acknowledgement can be retried without retaining image data.
const delivered = new WeakMap<ScreenshotInbox, string>();
let reads = Promise.resolve();

export function listenForScreenshots(
  receive: (image: SharedScreenshot) => void,
  onError: () => void,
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
          const { id, dataUrl } = await inbox.peekScreenshot();
          if (!active || !id) return;
          if (delivered.get(inbox) !== id) {
            if (dataUrl) receive({ id, dataUrl });
            else fail();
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
