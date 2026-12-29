import { VisionError, type VisionAdapter, type VisionResponse } from "../types";

function checkStatus(status: number) {
  if (status === 401 || status === 403) throw new VisionError("VISION_AUTH");
  if (status === 429) throw new VisionError("VISION_RATE_LIMIT");
  if (status === 408 || status === 504) throw new VisionError("VISION_TIMEOUT");
  if (status >= 500) throw new VisionError("VISION_SERVER");
  if (!Number.isInteger(status) || status < 200 || status >= 300)
    throw new VisionError("VISION_BAD_RESPONSE");
}
function unsupportedFormat({ status, body }: VisionResponse) {
  if (status !== 400 && status !== 422) return false;
  try {
    const error = JSON.parse(body)?.error;
    return (
      error?.param === "response_format" ||
      (typeof error?.message === "string" &&
        /\bresponse_format\b/i.test(error.message))
    );
  } catch {
    return false;
  }
}
export const openaiCompatible: VisionAdapter = async ({
  config,
  prompt,
  image,
  transport,
  signal,
}) => {
  const send = async (jsonMode: boolean) => {
    signal.throwIfAborted();
    const body = JSON.stringify({
      model: config.model,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            { type: "image_url", image_url: { url: image } },
          ],
        },
      ],
      ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
    });
    try {
      return await transport(
        {
          url: config.baseUrl + "/chat/completions",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + config.apiKey,
          },
          body,
        },
        signal,
      );
    } catch (error) {
      if (error instanceof VisionError) throw error;
      throw new VisionError("VISION_NETWORK");
    }
  };
  let response = await send(true);
  if (unsupportedFormat(response)) response = await send(false);
  signal.throwIfAborted();
  checkStatus(response.status);
  const choice = JSON.parse(response.body)?.choices?.[0];
  const content = choice?.message?.content;
  if (
    typeof content !== "string" ||
    choice.message.refusal ||
    (choice.finish_reason && choice.finish_reason !== "stop")
  )
    throw new VisionError("VISION_BAD_RESPONSE");
  const text = content.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  // Never project a proxy's accidental echo of request secrets into a task.
  return JSON.parse(fenced?.[1] ?? text, (_key, value: unknown) => {
    if (
      typeof value === "string" &&
      (value === config.apiKey ||
        (config.apiKey.length >= 8 && value.includes(config.apiKey)) ||
        value.includes(image))
    )
      throw new VisionError("VISION_BAD_RESPONSE");
    return value;
  });
};
