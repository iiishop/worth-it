import { expect, it } from "vitest";
import {
  presets,
  parseFinish,
  cardFinishSchema,
} from "../src/graphics/cardMaterialPreset";
import {
  recommendMaterial,
  portraitWarning,
} from "../src/graphics/portraitGuard";
import {
  generateNormalMap,
  generateGlossMask,
  generateHoloPattern,
  downsample,
} from "../src/graphics/textureGenerator";

it("persists exactly five valid presets and rejects malformed options", () => {
  expect(Object.keys(presets)).toHaveLength(5);
  for (const [name, config] of Object.entries(presets)) {
    expect(name).toBe(config.preset);
    expect(parseFinish(JSON.parse(JSON.stringify(config)))).toEqual(config);
  }
  for (const changes of [
    { preset: "holo_edge" },
    { gloss: 1.01 },
    { normalStrength: -1 },
    { holoIntensity: NaN },
    { foilAngleDeg: 361 },
  ]) {
    const bad = { ...presets.emboss_normal, ...changes };
    expect(cardFinishSchema.safeParse(bad).success).toBe(false);
    expect(parseFinish(bad)).toEqual(presets.matte_silk);
  }
  expect(parseFinish(undefined)).toEqual(presets.matte_silk);
});

it.each([
  "Person",
  "Face",
  "Portrait",
  "Selfie",
  "Smile",
  "Human",
  "Anime",
  "Cartoon",
  "人像",
])("protects %s even with metallic highlights", (text) => {
  const result = recommendMaterial({
    imageLabels: ["Metal", { text }],
    edgeDensity: 1,
    darkContrast: 1,
  });
  expect(result).toMatchObject({
    recommendedPreset: "matte_silk",
    portraitDetected: true,
    normalRecommended: false,
    defaultFinish: { normalStrength: 0 },
  });
  expect(portraitWarning(true, result.defaultFinish)).toBeNull();
  expect(portraitWarning(true, presets.emboss_normal)).toContain("面部");
});
it("uses normalized statistics and texture hints", () => {
  expect(
    recommendMaterial({ centerSkinRatio: 0.7, edgeDensity: 0.9 })
      .portraitDetected,
  ).toBe(true);
  expect(
    recommendMaterial({
      centerSkinRatio: 0.52,
      edgeDensity: 0.2,
      saturation: 0.4,
    }).portraitDetected,
  ).toBe(true);
  expect(recommendMaterial({ darkContrast: 0.9 }).recommendedPreset).toBe(
    "brushed_metal",
  );
  expect(recommendMaterial({ imageLabels: ["Phone"] }).recommendedPreset).toBe(
    "brushed_metal",
  );
  expect(recommendMaterial({ edgeDensity: 0.8 }).normalRecommended).toBe(true);
  expect(recommendMaterial({ imageLabels: ["Badge"] }).recommendedPreset).toBe(
    "emboss_normal",
  );
  expect(recommendMaterial({ saturation: 0.8 }).recommendedPreset).toBe(
    "holo_lines",
  );
  expect(recommendMaterial({}).recommendedPreset).toBe("matte_silk");
  expect(portraitWarning(false, presets.emboss_normal)).toBeNull();
});

function pixels(
  width: number,
  height: number,
  gray: (x: number, y: number) => number,
) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const v = gray(i % width, Math.floor(i / width));
    data.set([v, v, v, 255], i * 4);
  }
  return { data, width, height };
}
const step = pixels(7, 5, (x) => (x < 3 ? 0 : 255));
it("encodes exact flat normals including clamped borders", () => {
  const flat = [128, 128, 255, 255];
  for (const map of [
    generateNormalMap(pixels(1, 1, () => 76)),
    generateNormalMap(pixels(5, 4, () => 110)),
    generateNormalMap(step, 0),
    generateNormalMap(step, NaN),
  ]) {
    for (let i = 0; i < map.length; i += 4)
      expect([...map.slice(i, i + 4)]).toEqual(flat);
  }
});
it("points toward lower heights on each axis and respects gain", () => {
  const offset = 4 * (7 * 2 + 3);
  const x = generateNormalMap(step),
    y = generateNormalMap(pixels(7, 5, (_, y) => (y < 2 ? 255 : 0)));
  expect(x[offset]).toBeLessThan(generateNormalMap(step, 0.2)[offset]);
  expect(x[offset + 1]).toBe(128);
  expect(y[offset]).toBe(128);
  expect(y[offset + 1]).toBeGreaterThan(128);
  expect(x[offset + 2]).toBeLessThan(255);
});
it("separates highlights and contrast from matte shadows", () => {
  const mask = generateGlossMask(step);
  expect(mask[0]).toBe(0);
  expect(mask[2]).toBeGreaterThan(mask[0]);
  expect(mask[6]).toBeGreaterThan(mask[2]);
});
it("generates repeatable directional ridges and phases", () => {
  const map = generateHoloPattern(32, 16);
  expect(map).toHaveLength(1024);
  expect(map).toEqual(generateHoloPattern(32, 16));
  expect(map).not.toEqual(generateHoloPattern(32, 16, 90));
  for (const parity of [0, 1])
    expect(
      new Set(map.filter((_, i) => i % 2 === parity)).size,
    ).toBeGreaterThan(10);
  expect(() => generateHoloPattern(513, 1)).toThrow();
});
it("bounds pixel work and validates dimensions", () => {
  const wide = pixels(1024, 2, () => 255);
  expect(downsample(wide)).toMatchObject({ width: 512, height: 1 });
  expect(generateNormalMap(wide)).toHaveLength(2048);
  expect(() => downsample({ ...wide, width: 0 })).toThrow();
  expect(() => downsample({ ...wide, width: 2 })).toThrow();
});
