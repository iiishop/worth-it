import { expect, it, vi } from "vitest";
import {
  listenForScreenshots,
  type ScreenshotInbox,
} from "../../src/services/nativeScreenshot";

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
