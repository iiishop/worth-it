import { it, expect, vi, afterEach } from "vitest";
import { prepareVisionImage } from "../../src/services/vision/imagePrep";
import { cropNormalizedRegion } from "../../src/services/vision/crop";
import { region } from "../../src/services/vision/types";

const src = "data:image/jpeg;base64,YWJj";
const source = { width: 3000, height: 4000, sourceDataUrl: src };
function canvas() {
  const drawImage = vi.fn(),
    close = vi.fn();
  const bitmap = { width: source.width, height: source.height, close };
  const decode = vi.fn(async () => bitmap);
  vi.stubGlobal("createImageBitmap", decode);
  vi.stubGlobal("document", {
    createElement: () => ({
      getContext: () => ({ drawImage, fillRect: vi.fn() }),
      toDataURL() {
        return this.width === 3000 ? src : "data:image/jpeg;base64,ZA==";
      },
      width: 0,
      height: 0,
    }),
  });
  return { drawImage, bitmap, close, decode };
}
afterEach(() => vi.unstubAllGlobals());
it("applies EXIF at one decode, keeps full resolution and scales both axes equally", async () => {
  const { drawImage, decode, close, bitmap } = canvas();
  const prepared = await prepareVisionImage(src);
  expect(decode).toHaveBeenCalledExactlyOnceWith(expect.any(Blob), {
    imageOrientation: "from-image",
  });
  expect(prepared).toMatchObject(source);
  expect(prepared.requestDataUrl).not.toBe(src);
  expect(drawImage.mock.calls).toEqual([
    [bitmap, 0, 0, 3000, 4000],
    [bitmap, 0, 0, 1536, 2048],
  ]);
  expect(close).toHaveBeenCalledOnce();
});
it("never loads external images and stops aborted work", async () => {
  const { decode } = canvas();
  await expect(prepareVisionImage("https://example.invalid")).rejects.toThrow(
    "VISION_INVALID_INPUT",
  );
  await expect(prepareVisionImage(src, AbortSignal.abort())).rejects.toThrow(
    "VISION_CANCELLED",
  );
  expect(decode).not.toHaveBeenCalled();
});
it("maps two unrelated boxes to their original pixels, including the right edge", async () => {
  const { drawImage, bitmap } = canvas();
  for (const value of [
    [100, 700, 200, 1000],
    { x: 0.02, y: 0.55, width: 0.1, height: 0.25 },
  ]) {
    expect(await cropNormalizedRegion(source, region.parse(value), [])).toMatch(
      /^data:image\/jpeg/,
    );
  }
  expect(drawImage.mock.calls.map((c) => c.slice(0, 5))).toEqual([
    [bitmap, 2100, 400, 900, 400],
    [bitmap, 60, 2200, 300, 1000],
  ]);
});
it.each([
  null,
  { x: 0, y: 0, width: 1, height: 1 },
  { x: 0, y: 0.05, width: 0.95, height: 0.9 },
  { x: 0, y: 0, width: 0.001, height: 0.1 },
  { x: 0.8, y: 0, width: 0.3, height: 0.3 },
  { x: 0.42, y: 0.42, width: 0.2, height: 0.2 },
])("leaves unusable/overlapping box %j empty", async (box) => {
  const { drawImage } = canvas();
  expect(
    await cropNormalizedRegion(source, box, [
      { x: 0.4, y: 0.4, width: 0.03, height: 0.03 },
    ]),
  ).toBeNull();
  expect(drawImage).not.toHaveBeenCalled();
});
it("accepts share-inbox raster media for local conversion but rejects active formats", async () => {
  const { decode } = canvas();
  await prepareVisionImage(new Blob(["synthetic"], { type: "image/avif" }));
  await expect(
    prepareVisionImage(new Blob(["<svg/>"], { type: "image/svg+xml" })),
  ).rejects.toThrow("VISION_INVALID_INPUT");
  expect(decode).toHaveBeenCalledOnce();
});
