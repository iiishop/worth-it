import { z } from "zod";

const unit = z.number().min(0).max(1);
export const cardFinishSchema = z.object({
  preset: z.enum([
    "matte_silk",
    "brushed_metal",
    "holo_lines",
    "spot_uv",
    "emboss_normal",
  ]),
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
  matte_silk: finish("matte_silk", 0.31, 0.06, 0, 28),
  brushed_metal: finish("brushed_metal", 0.74, 0.04, 0.12, 86),
  holo_lines: finish("holo_lines", 0.55, 0.84, 0, 34),
  spot_uv: finish("spot_uv", 0.94, 0.12, 0, 42),
  emboss_normal: finish("emboss_normal", 0.7, 0.08, 0.72, 25),
} satisfies Record<CardPreset, CardFinishConfig>;

export function parseFinish(value: unknown): CardFinishConfig {
  const parsed = cardFinishSchema.safeParse(value);
  return parsed.success ? parsed.data : { ...presets.matte_silk };
}
