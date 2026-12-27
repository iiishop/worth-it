import { afterEach, expect, it, vi } from "vitest";
import {
  cropThumbnail,
  refineThumbnail,
  thumbnailRegion,
} from "../../src/services/thumbnailCropper";

const box = { x: 0.04, y: 0.3, width: 0.24, height: 0.12 };
const region = { x: 40, y: 600, size: 240 };
const source = "data:image/png;base64,AA==";
afterEach(() => vi.unstubAllGlobals());

it("fails closed on missing anchors,  non-square and invalid bounds", async () => {
  expect(thumbnailRegion(1000, 2000, box, "order_screenshot")).toEqual(region);
  for (const patch of [
    { y: 0.9 },
    { x: 0.8 },
    { height: 0.3 },
    { y: -1 },
    { x: NaN },
    { width: 0.01 },
  ]) {
    expect(
      thumbnailRegion(1000, 2000, { ...box, ...patch }, "order_screenshot"),
    ).toBeNull();
  }
  expect(
    thumbnailRegion(1000, 2000, { ...box, x: 0.5 }, "product_photo"),
  ).toEqual({ ...region, x: 500 });
  expect(
    thumbnailRegion(1000, 2000, { ...box, x: 0.5, y: 0.8 }, "order_screenshot"),
  ).toEqual({ ...region, x: 500, y: 1600 });
  expect(await cropThumbnail(source, null)).toBeNull();
  expect(await cropThumbnail("https://example.invalid/", box)).toBeNull();
  expect(await cropThumbnail(source, box)).toBeNull();
});

it("rejects flat, blank, and thin text strips", () => {
  for (const tone of [255, 120, 0]) {
    const pixels = new Uint8ClampedArray(96 * 96 * 4).fill(tone);
    expect(refineThumbnail(region, pixels)).toBeNull();
  }
  const pixels = new Uint8ClampedArray(96 * 96 * 4).fill(255);
  pixels.fill(0, 96 * 40 * 4, 96 * 50 * 4);
  expect(refineThumbnail(region, pixels)).toBeNull();
});

it("uses only the anchored tile, trims white margins and redraws from the original", async () => {
  const data = new Uint8ClampedArray(96 * 96 * 4).fill(255);
  for (let i = 20; i < 76; i++)
    data.fill(40, (i * 96 + 20) * 4, (i * 96 + 76) * 4);
  const ctx = {
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    getImageData: () => ({ data }),
  };
  const canvas = {
    getContext: () => ctx,
    toDataURL: vi.fn(() => "data:image/jpeg;base64,AQ=="),
  };
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 1000;
      naturalHeight = 2000;
      async decode() {}
    },
  );
  vi.stubGlobal("document", { createElement: () => canvas });
  const result = await cropThumbnail(source, box);
  expect(ctx.drawImage.mock.calls[0].slice(1)).toEqual([
    40, 600, 240, 240, 0, 0, 96, 96,
  ]);
  expect(ctx.drawImage.mock.calls[1].slice(1)).toEqual([
    83, 643, 155, 155, 0, 0, 155, 155,
  ]);
  expect(result).toEqual({
    sourceDataUrl: source,
    dataUrl: "data:image/jpeg;base64,AQ==",
    thumbnailCropBox: { x: 0.083, y: 0.3215, width: 0.155, height: 0.0775 },
  });
});
it("keeps a white phone's complete anchored slot above eight percent foreground", () => {
  const pixels = new Uint8ClampedArray(96 * 96 * 4).fill(255);
  for (let y = 10; y < 86; y++)
    pixels.fill(198, (96 * y + 24) * 4, (96 * y + 35) * 4);
  expect(refineThumbnail(region, pixels, true)).toEqual(region);
  pixels.fill(255, 0, 96 * 40 * 4);
  expect(refineThumbnail(region, pixels, true)).toBeNull();
});
