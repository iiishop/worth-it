import { z } from "zod";

export type VisionErrorCode =
  | "VISION_NOT_CONFIGURED"
  | "VISION_INVALID_INPUT"
  | "VISION_NETWORK"
  | "VISION_TIMEOUT"
  | "VISION_AUTH"
  | "VISION_RATE_LIMIT"
  | "VISION_SERVER"
  | "VISION_BAD_RESPONSE"
  | "VISION_CANCELLED";

export class VisionError extends Error {
  constructor(readonly code: VisionErrorCode) {
    super(code);
  }
}

export interface VisionConfig {
  baseUrl: string;
  model: string;
  apiKey: string;
}
export interface VisionInput {
  requestDataUrl: string;
}
export interface VisionMeta {
  taskId: string;
  model: string;
}
export interface VisionTask<TOutput, Raw = unknown> {
  id: string;
  instruction: string;
  outputSchema: z.ZodType<Raw>;
  regionMode: "none" | "optional";
  parseOutput(raw: Raw, meta: VisionMeta): TOutput;
}

export interface VisionRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}
export interface VisionResponse {
  status: number;
  body: string;
}
export type VisionTransport = (
  request: VisionRequest,
  signal: AbortSignal,
) => Promise<VisionResponse>;
export type VisionAdapter = (options: {
  config: VisionConfig;
  prompt: string;
  image: string;
  transport: VisionTransport;
  signal: AbortSignal;
}) => Promise<unknown>;

const box = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});
export type NormalizedBox = z.infer<typeof box>;
export function validBox({ x, y, width, height }: NormalizedBox) {
  return (
    x >= 0 &&
    y >= 0 &&
    width > 0 &&
    height > 0 &&
    x + width <= 1 + Number.EPSILON &&
    y + height <= 1 + Number.EPSILON
  );
}

// The same schema describes the wire format and normalizes nested regions.
const edges = z
  .tuple([z.number(), z.number(), z.number(), z.number()])
  .describe("[ymin,xmin,ymax,xmax]");
export const region = z.union([box, edges]).transform((value) => {
  const [x, y, w, h] = Array.isArray(value)
    ? [value[1], value[0], value[3] - value[1], value[2] - value[0]]
    : [value.x, value.y, value.width, value.height];
  const scale = Math.max(x, y, w, h) > 1 ? 1000 : 1;
  const normalized = {
    x: x / scale,
    y: y / scale,
    width: w / scale,
    height: h / scale,
  };
  return validBox(normalized) ? normalized : null;
});
