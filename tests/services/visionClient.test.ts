import "fake-indexeddb/auto";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { Library } from "../../src/data/library";
import { runVisionTask } from "../../src/services/vision/client";
import {
  saveVisionConfig,
  loadVisionConfig,
  clearVisionConfig,
  validateVisionConfig,
} from "../../src/services/vision/config";
import {
  region,
  type VisionTask,
  type VisionTransport,
} from "../../src/services/vision/types";
import { nativeTransport } from "../../src/services/vision/transport";

const config = {
  baseUrl: "https://example.invalid/v1",
  model: "synthetic",
  apiKey: "test-only",
};
const input = {
  requestDataUrl:
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
};
const schema = z.object({
  cards: z.array(z.object({ months: z.int(), stamp: region })),
});
const warranty: VisionTask<number, z.infer<typeof schema>> = {
  id: "warranty",
  instruction: "保修月数和印章位置",
  regionMode: "optional",
  outputSchema: schema,
  parseOutput({ cards }) {
    return cards.reduce((sum, c) => sum + (c.stamp?.width ?? 0) * c.months, 0);
  },
};
const content = JSON.stringify({
  cards: [{ months: 12, stamp: [100, 250, 400, 750] }],
});
function ok(value = content) {
  return {
    status: 200,
    body: JSON.stringify({ choices: [{ message: { content: value } }] }),
  };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("runs a new nested task through fetch, projecting only the request image", async () => {
  const fetch = vi.fn(
    async (_url: string, _options: RequestInit) =>
      new Response(ok("```json\n" + content + "\n```").body),
  );
  vi.stubGlobal("fetch", fetch);
  const prepared = {
    ...input,
    sourceDataUrl: "private original",
    accounts: ["local-only"],
  };
  expect(await runVisionTask(warranty, prepared, { config })).toBe(6);
  const [url, options] = fetch.mock.calls[0];
  expect(url).toBe(config.baseUrl + "/chat/completions");
  expect(options).toMatchObject({
    credentials: "omit",
    redirect: "error",
    method: "POST",
    headers: { Authorization: "Bearer test-only" },
  });
  const body = JSON.parse(String(options.body));
  expect(body.messages[0].content[0].text).toContain("months");
  expect(body.messages[0].content[1]).toEqual({
    type: "image_url",
    image_url: { url: input.requestDataUrl },
  });
  expect(String(options.body)).not.toMatch(
    /private original|local-only|test-only/,
  );
});
it("retries once only on explicit unsupported response_format", async () => {
  const bodies: string[] = [];
  const transport: VisionTransport = async (req) => {
    bodies.push(req.body);
    return bodies.length === 1
      ? { status: 400, body: '{"error":{"param":"response_format"}}' }
      : ok();
  };
  expect(await runVisionTask(warranty, input, { config, transport })).toBe(6);
  expect(JSON.parse(bodies[0]).response_format).toEqual({
    type: "json_object",
  });
  expect(JSON.parse(bodies[1])).not.toHaveProperty("response_format");
});
it.each([
  [400, "BAD_RESPONSE"],
  [401, "AUTH"],
  [403, "AUTH"],
  [429, "RATE_LIMIT"],
  [503, "SERVER"],
  [408, "TIMEOUT"],
] as const)("maps %i without leaking diagnostics", async (status, code) => {
  const transport = vi.fn(async () => ({
    status,
    body: config.apiKey + input.requestDataUrl,
  }));
  await expect(
    runVisionTask(warranty, input, { config, transport }),
  ).rejects.toMatchObject({
    code: "VISION_" + code,
    message: "VISION_" + code,
  });
  expect(transport).toHaveBeenCalledTimes(1);
});
it.each(["no json", '{"cards":false}', "null", "{}"])(
  "rejects malformed responses %s",
  async (value) => {
    await expect(
      runVisionTask(warranty, input, {
        config,
        transport: async () => ok(value),
      }),
    ).rejects.toThrow("VISION_BAD_RESPONSE");
  },
);
it("sanitizes provider and parser exceptions", async () => {
  const fail = () => {
    throw Error(config.apiKey);
  };
  await expect(
    runVisionTask(warranty, input, { config, transport: fail }),
  ).rejects.toThrow(/^VISION_NETWORK$/);
  await expect(
    runVisionTask({ ...warranty, parseOutput: fail }, input, {
      config,
      transport: async () => ok(),
    }),
  ).rejects.toThrow(/^VISION_BAD_RESPONSE$/);
});
it("blocks unconfigured, remote input and already cancelled calls before dispatch", async () => {
  vi.stubGlobal("localStorage", undefined);
  const transport = vi.fn(async () => ok());
  await expect(runVisionTask(warranty, input, { transport })).rejects.toThrow(
    "VISION_NOT_CONFIGURED",
  );
  await expect(
    runVisionTask(
      warranty,
      { requestDataUrl: "https://example.invalid/image" },
      { config, transport },
    ),
  ).rejects.toThrow("VISION_INVALID_INPUT");
  await expect(
    runVisionTask(warranty, input, {
      config,
      transport,
      signal: AbortSignal.abort(),
    }),
  ).rejects.toThrow("VISION_CANCELLED");
  expect(transport).not.toHaveBeenCalled();
});
it("cancels the same native request and ignores late success", async () => {
  const controller = new AbortController();
  let resolve!: (value: ReturnType<typeof ok>) => void;
  const late = new Promise<ReturnType<typeof ok>>((done) => {
    resolve = done;
  });
  const request = vi.fn((_req: { requestId: string }) => late);
  const cancel = vi.fn(async () => {});
  const parseOutput = vi.fn(warranty.parseOutput);
  const result = runVisionTask({ ...warranty, parseOutput }, input, {
    config,
    transport: nativeTransport({ request, cancel }),
    signal: controller.signal,
  });
  controller.abort();
  await expect(result).rejects.toThrow("VISION_CANCELLED");
  expect(cancel).toHaveBeenCalledWith({
    requestId: request.mock.calls[0][0].requestId,
  });
  resolve(ok());
  await late;
  expect(parseOutput).not.toHaveBeenCalled();
});
it("times out even when transport ignores abort", async () => {
  vi.useFakeTimers();
  let aborted = false;
  const transport: VisionTransport = (_req, signal) =>
    new Promise(() =>
      signal.addEventListener("abort", () => {
        aborted = true;
      }),
    );
  const check = expect(
    runVisionTask(warranty, input, { config, transport, timeoutMs: 20 }),
  ).rejects.toThrow("VISION_TIMEOUT");
  await vi.advanceTimersByTimeAsync(21);
  await check;
  expect(aborted).toBe(true);
});
it.each([
  "http://example.invalid",
  "http://10.example.invalid",
  "http://127.0.0.1.example.invalid",
  "http://172.32.1.1",
  "https://a:b@example.invalid",
  "https://example.invalid/?key=x",
  "file:///etc",
])("rejects unsafe base %s", (baseUrl) => {
  expect(() => validateVisionConfig({ ...config, baseUrl })).toThrow(
    "VISION_INVALID_INPUT",
  );
});
it.each([
  "localhost",
  "127.0.0.1",
  "[::1]",
  "10.0.2.2",
  "192.168.1.2",
  "172.31.255.254",
])("accepts private HTTP %s", (host) => {
  const baseUrl = "http://" + host + ":8081/v1";
  expect(
    validateVisionConfig({ ...config, baseUrl: baseUrl + "/" }).baseUrl,
  ).toBe(baseUrl);
});
it("isolates config from both real backup paths and supports removal", async () => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k),
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  });
  const db = new Library(crypto.randomUUID());
  try {
    await db.initialize();
    saveVisionConfig(config);
    expect(loadVisionConfig()).toEqual(config);
    for (const value of [
      JSON.stringify(await db.preferences()),
      await db.exportBackup(),
      await (await db.prepareFullBackup()).export(true),
    ]) {
      for (const token of Object.values(config))
        expect(value).not.toContain(token);
    }
    clearVisionConfig();
    expect(loadVisionConfig()).toBeNull();
  } finally {
    await db.delete();
  }
});
