import { fetchPage, timeoutMs } from "./publicPage";

type Failure =
  "invalid_request" | "invalid_response" | "blocked" | "network" | "timeout";
type PartialQuote = { status: "partial"; reason: Failure };
export function unavailable(reason: Failure): PartialQuote {
  return { status: "partial", reason };
}

export function positiveDecimal(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value) &&
    /[1-9]/.test(value)
  );
}

// Bound the entire lookup, including exchange resolution. Native GETs may
// outlive our deadline, so never continue a lookup after cancellation.
export async function marketRequest<T extends object>(
  read: (get: (url: string) => Promise<string>) => Promise<T | undefined>,
  parent?: AbortSignal,
): Promise<({ status: "ok" } & T) | PartialQuote> {
  if (parent?.aborted) return unavailable("network");
  const controller = new AbortController();
  const { signal } = controller;
  let failure: Failure = "invalid_response";
  async function get(url: string) {
    signal.throwIfAborted();
    const page = await fetchPage(url, signal).catch(() => "network" as const);
    signal.throwIfAborted();
    if (typeof page === "string" || page.url !== url) {
      if (page === "network" || page === "blocked") failure = page;
      throw Error();
    }
    return page.html;
  }
  // A native GET cannot be recalled. Resolve the caller immediately and
  // stop both redirect handling and subsequent exchange lookups.
  let cancel: () => void;
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<PartialQuote>((resolve) => {
    cancel = () => {
      controller.abort();
      resolve(unavailable("network"));
    };
    parent?.addEventListener("abort", cancel, { once: true });
    timer = setTimeout(() => {
      controller.abort();
      resolve(unavailable("timeout"));
    }, timeoutMs);
  });
  try {
    const lookup = read(get).then((data) =>
      data
        ? { status: "ok" as const, ...data }
        : unavailable("invalid_response"),
    );
    return await Promise.race([lookup, deadline]);
  } catch {
    return unavailable(failure);
  } finally {
    parent?.removeEventListener("abort", cancel!);
    clearTimeout(timer!);
  }
}
