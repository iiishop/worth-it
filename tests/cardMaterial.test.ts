import { expect, it } from "vitest";
import {
  presets,
  parseFinish,
  cardFinishSchema,
} from "../src/graphics/cardMaterialPreset";
import {
  recommendMaterial,
  portraitWarning,
  protectFinish,
  summarizeImage,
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
    const bad = { ...presets.champagne_foil_emboss, ...changes };
    expect(cardFinishSchema.safeParse(bad).success).toBe(false);
    expect(parseFinish(bad)).toEqual(presets.spot_uv_matte);
  }
  expect(parseFinish(undefined)).toEqual(presets.spot_uv_matte);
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
    recommendedPreset: ["Anime", "Cartoon"].includes(text)
      ? "champagne_foil_emboss"
      : "spot_uv_matte",
    portraitDetected: true,
    normalRecommended: false,
    defaultFinish: { normalStrength: 0 },
  });
  expect(portraitWarning(true, result.defaultFinish)).toBeNull();
  expect(portraitWarning(true, presets.champagne_foil_emboss)).toContain(
    "面部",
  );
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
    "holo_cold_foil",
  );
  expect(recommendMaterial({ imageLabels: ["Phone"] }).recommendedPreset).toBe(
    "brushed_gilded",
  );
  expect(recommendMaterial({ edgeDensity: 0.8 }).normalRecommended).toBe(true);
  expect(recommendMaterial({ imageLabels: ["Badge"] }).recommendedPreset).toBe(
    "brushed_gilded",
  );
  expect(recommendMaterial({ saturation: 0.8 }).recommendedPreset).toBe(
    "holo_cold_foil",
  );
  expect(recommendMaterial({}).recommendedPreset).toBe("spot_uv_matte");
  expect(portraitWarning(false, presets.champagne_foil_emboss)).toBeNull();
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

it("routes five independent inputs and clamps even manual face finishes", () => {
  expect(
    recommendMaterial({ imageLabels: ["Illustration"] }).normalRecommended,
  ).toBe(true);
  const cases = [
    recommendMaterial(
      summarizeImage(pixels(20, 10, (x) => (x % 2 ? 220 : 85))),
    ),
    recommendMaterial(summarizeImage(pixels(20, 10, () => 38))),
    recommendMaterial({ imageLabels: ["Face", "Anime"] }),
    recommendMaterial(summarizeImage(pixels(20, 10, () => 230))),
    recommendMaterial({ imageLabels: ["Metal"] }),
  ];
  expect(cases.map((c) => c.recommendedPreset)).toEqual([
    "champagne_foil_emboss",
    "holo_cold_foil",
    "spot_uv_matte",
    "satin_ice_prism",
    "brushed_gilded",
  ]);
  for (const config of Object.values(presets)) {
    const safe = protectFinish({ ...config, normalStrength: 1 }, true);
    expect(safe.preset).toBe(config.preset);
    expect(safe.normalStrength).toBe(0);
  }
  const photo = pixels(8, 8, () => 0);
  photo.data.forEach((_, i) => (photo.data[i] = [220, 152, 121, 255][i % 4]));
  expect(recommendMaterial(summarizeImage(photo)).portraitDetected).toBe(true);
  photo.data.fill(0);
  expect(summarizeImage(photo)).toEqual({});
});

it("counts only left and upper neighbors, including at column zero", () => {
  expect(summarizeImage(pixels(8, 128, () => 128)).edgeDensity).toBe(0);
  for (const step of [
    pixels(8, 8, (x) => (x < 4 ? 0 : 255)),
    pixels(8, 8, (_, y) => (y < 4 ? 0 : 255)),
  ])
    expect(summarizeImage(step).edgeDensity).toBe(1 / 8);
});

it.each([false, true])(
  "protects gradual diagonal shading with no face label (vertical flip %s)",
  (flip) => {
    // Each axial step is below the edge threshold, but a diagonal step can exceed it.
    const image = pixels(128, 128, (x, y) => {
      const row = flip ? 127 - y : y;
      return 105 + 20 * Math.abs(((x + row) % 8) - 4);
    });
    for (let y = 0; y < 128; y++)
      for (let x = 0; x < 128; x++) {
        const row = flip ? 127 - y : y;
        if ((x - 64) ** 2 + (row - 64) ** 2 >= 29 ** 2) continue;
        const i = 4 * (y * 128 + x);
        image.data[i] += 40;
        image.data[i + 1] -= 10;
        image.data[i + 2] -= 25;
      }
    const summary = summarizeImage(image);
    expect(summary.edgeDensity).toBe(0);
    expect(summary.centerSkinRatio).toBeCloseTo(0.5148, 4);
    const auto = recommendMaterial(summary);
    expect(auto).toMatchObject({
      portraitDetected: true,
      recommendedPreset: "spot_uv_matte",
      defaultFinish: { normalStrength: 0 },
    });
    const tagged = recommendMaterial({ ...summary, imageLabels: ["Badge"] });
    expect(
      protectFinish(presets.champagne_foil_emboss, tagged.portraitDetected)
        .normalStrength,
    ).toBe(0);
  },
);

it("retains relief for contrasting non-portrait lines", () => {
  const art = pixels(128, 128, (x) => (x % 2 ? 220 : 85));
  const summary = summarizeImage(art);
  expect(summary.edgeDensity).toBe(127 / 128);
  const auto = recommendMaterial(summary);
  expect(auto.portraitDetected).toBe(false);
  expect(auto.defaultFinish.normalStrength).toBeGreaterThan(0);
});
