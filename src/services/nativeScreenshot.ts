import {
  Capacitor,
  registerPlugin,
  type PluginListenerHandle,
} from "@capacitor/core";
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
        ScreenshotInbox & {
          capturePhoto(): Promise<{ dataUrl?: string }>;
        }
      >("OrderScreenshot")
    : undefined;

export async function capturePhoto() {
  if (!native) throw new Error("Camera unavailable");
  return (await native.capturePhoto()).dataUrl;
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
