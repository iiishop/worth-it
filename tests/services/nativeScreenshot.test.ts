import { expect, it, vi } from "vitest";
import {
  listenForScreenshots,
  recognizeText,
  type ScreenshotInbox,
} from "../../src/services/nativeScreenshot";

it("supports web previews and an injected offline photo engine", async () => {
  const input = { dataUrl: "data:image/png;base64,AA==" };
  expect(await recognizeText(input)).toBeNull();
  const result = {
    imageWidth: 80,
    imageHeight: 80,
    lines: [],
    imageLabels: [{ label: "Camera", confidence: 0.9 }],
  };
  const engine = { recognizeText: vi.fn(async () => result) };
  expect(await recognizeText(input, engine)).toEqual(result);
  expect(engine.recognizeText).toHaveBeenCalledWith(input);
  listenForScreenshots(vi.fn(), vi.fn())();
});

function fixture() {
  const queue = [{ id: "cold", dataUrl: "synthetic" }];
  let wake = () => {};
  const remove = vi.fn(async () => {});
  const inbox: ScreenshotInbox = {
    async addListener(_, next) {
      wake = next;
      return { remove };
    },
    async peekScreenshot() {
      return queue[0] ?? {};
    },
    async acknowledgeScreenshot({ id }) {
      if (queue[0]?.id === id) queue.shift();
    },
  };
  return { queue, inbox, remove, event: () => wake() };
}

it("serializes cold reads, overlapping notifications and same-image re-shares", async () => {
  const { queue, inbox, remove, event } = fixture();
  const receive = vi.fn(),
    fail = vi.fn();
  const stop = listenForScreenshots(receive, fail, inbox);
  event();
  event();
  await vi.waitFor(() => expect(queue).toHaveLength(0));
  queue.push({ id: "warm", dataUrl: "synthetic" });
  event();
  event();
  await vi.waitFor(() => expect(queue).toHaveLength(0));
  expect(receive.mock.calls.map(([s]) => s.id)).toEqual(["cold", "warm"]);
  stop();
  await vi.waitFor(() => expect(remove).toHaveBeenCalledOnce());
  expect(fail).not.toHaveBeenCalled();
});

it("retains an unconsumed share across unmount and retries failed ACK without redisplay", async () => {
  const { inbox, queue, event } = fixture();
  const stale = vi.fn(),
    receive = vi.fn(),
    fail = vi.fn();
  let resolve!: (value: { id: string; dataUrl: string }) => void;
  vi.spyOn(inbox, "peekScreenshot").mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  vi.spyOn(inbox, "acknowledgeScreenshot").mockRejectedValueOnce(new Error());
  const stop = listenForScreenshots(stale, fail, inbox);
  await vi.waitFor(() => expect(resolve).toBeDefined());
  stop();
  resolve(queue[0]);
  const close = listenForScreenshots(receive, fail, inbox);
  await vi.waitFor(() => expect(fail).toHaveBeenCalledOnce());
  event();
  await vi.waitFor(() => expect(queue).toHaveLength(0));
  expect(stale).not.toHaveBeenCalled();
  expect(receive).toHaveBeenCalledOnce();
  close();
});

it("uses only the local Android plugin, including on recognition failure", async () => {
  const http = vi.fn();
  const native = vi
    .fn()
    .mockResolvedValueOnce({
      imageWidth: 80,
      imageHeight: 80,
      lines: [],
      imageLabels: [],
    })
    .mockRejectedValueOnce(new Error("offline"));
  vi.stubGlobal("fetch", http);
  vi.doMock("@capacitor/core", () => ({
    Capacitor: { getPlatform: () => "android" },
    CapacitorHttp: { request: http, post: http, get: http },
    registerPlugin: (name: string) =>
      name === "OrderScreenshot"
        ? { recognizeText: native }
        : { request: http, post: http, get: http },
  }));
  try {
    vi.resetModules();
    const bridge = await import("../../src/services/nativeScreenshot");
    const input = { uri: "content://synthetic/photo" };
    expect(await bridge.recognizeText(input)).toMatchObject({ lines: [] });
    await expect(bridge.recognizeText(input)).rejects.toThrow("offline");
    expect(native).toHaveBeenCalledTimes(2);
    expect(http).not.toHaveBeenCalled();
  } finally {
    vi.doUnmock("@capacitor/core");
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it("cancels the matching native request and discards a late result", async () => {
  const cancelRecognition = vi.fn(async () => {});
  const abort = new AbortController();
  let finish!: () => void;
  const recognize = vi.fn(async (_input: { requestId?: string }) => {
    await new Promise<void>((done) => {
      finish = done;
    });
    return { lines: [], imageWidth: 80, imageHeight: 80 };
  });
  const pending = recognizeText(
    { dataUrl: "data:image/png;base64,AA==" },
    { recognizeText: recognize, cancelRecognition },
    abort.signal,
  );
  abort.abort();
  finish();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(cancelRecognition).toHaveBeenCalledWith({
    requestId: recognize.mock.calls[0][0].requestId,
  });
});
