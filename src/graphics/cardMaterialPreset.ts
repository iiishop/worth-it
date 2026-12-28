import { z } from "zod";

const unit = z.number().min(0).max(1);
export const cardFinishSchema = z.object({
  preset: z.enum([
    "spot_uv_matte",
    "brushed_gilded",
    "holo_cold_foil",
    "satin_ice_prism",
    "champagne_foil_emboss",
  ]),
  portraitProtected: z.boolean().optional(),
  gloss: unit,
  holoIntensity: unit,
  normalStrength: unit,
  foilAngleDeg: z.number().min(0).max(360),
});
export type CardFinishConfig = z.infer<typeof cardFinishSchema>;
export type CardPreset = CardFinishConfig["preset"];

function finish(
  preset: CardPreset,
  gloss: number,
  holoIntensity: number,
  normalStrength: number,
  foilAngleDeg: number,
) {
  return Object.freeze({
    preset,
    gloss,
    holoIntensity,
    normalStrength,
    foilAngleDeg,
  });
}
export const presets = {
  spot_uv_matte: finish("spot_uv_matte", 0.78, 0, 0, 28),
  brushed_gilded: finish("brushed_gilded", 0.74, 0.14, 0.52, 86),
  holo_cold_foil: finish("holo_cold_foil", 0.55, 0.84, 0.65, 34),
  satin_ice_prism: finish("satin_ice_prism", 0.54, 0.42, 0, 42),
  champagne_foil_emboss: finish("champagne_foil_emboss", 0.7, 0.08, 0.72, 25),
} satisfies Record<CardPreset, CardFinishConfig>;

export function parseFinish(value: unknown): CardFinishConfig {
  const parsed = cardFinishSchema.safeParse(value);
  return parsed.success ? parsed.data : { ...presets.spot_uv_matte };
}

export function sameFinish(a?: CardFinishConfig, b?: CardFinishConfig) {
  return (
    a === b ||
    (!!a &&
      !!b &&
      (Object.keys(cardFinishSchema.shape) as (keyof CardFinishConfig)[]).every(
        (key) => a[key] === b[key],
      ))
  );
}
