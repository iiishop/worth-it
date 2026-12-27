// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { ocrInput, scanFailure } from "../../src/services/photo";
import { recognizeText } from "../../src/services/nativeScreenshot";

it("passes original bytes without drawing a cover or encoding JPEG", async () => {
  const file = new File([Uint8Array.from([137, 80, 78, 71])], "private.png", {
    type: "image/png",
  });
  expect(await ocrInput(file)).toBe("data:image/png;base64,iVBORw==");
});
it("distinguishes read, decode and engine failures without disclosing input", async () => {
  await expect(ocrInput(new File([], "private"))).rejects.toMatchObject({
    code: "INPUT_EMPTY",
  });
  expect(scanFailure({ code: "OCR_DECODE", message: "private" })).toContain(
    "解码",
  );
  expect(scanFailure({ code: "OCR_ENGINE" })).toContain("引擎");
  expect(scanFailure(new Error("private"))).not.toContain("private");
});
it("cancels just the obsolete native job and ignores late returns", async () => {
  const task = new AbortController();
  const cancelRecognition = vi.fn(async (_input: { requestId: string }) => {});
  let finish!: () => void;
  const engine = {
    cancelRecognition,
    recognizeText: vi.fn(
      () =>
        new Promise<{ lines: []; imageWidth: number; imageHeight: number }>(
          (r) => {
            finish = () => r({ lines: [], imageWidth: 1, imageHeight: 1 });
          },
        ),
    ),
  };
  const job = recognizeText({ dataUrl: "synthetic" }, engine, task.signal);
  task.abort();
  finish();
  await expect(job).rejects.toMatchObject({ name: "AbortError" });
  expect(cancelRecognition).toHaveBeenCalledWith({
    requestId: expect.any(String),
  });
  expect(engine.recognizeText).toHaveBeenCalledWith({
    dataUrl: "synthetic",
    requestId: cancelRecognition.mock.calls[0]?.at(0)?.requestId,
  });
});

it("distinguishes service failure from empty OCR without exposing bridge errors", async () => {
  const signal = new AbortController().signal;
  const input = { dataUrl: "synthetic" };
  await expect(
    recognizeText(
      input,
      { recognizeText: vi.fn().mockRejectedValue(new Error("private")) },
      signal,
    ),
  ).rejects.toEqual({ code: "OCR_BRIDGE" });
  const empty = {
    imageWidth: 1,
    imageHeight: 1,
    lines: [],
    diagnostics: { stage: "recognition", code: "NO_TEXT" },
  };
  expect(
    await recognizeText(
      input,
      { recognizeText: vi.fn().mockResolvedValue(empty) },
      signal,
    ),
  ).toEqual(empty);
});
