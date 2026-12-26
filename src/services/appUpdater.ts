import { z } from "zod";
import { library } from "../data/library";
import { stableVersion, type AppSettings } from "../domain/model";
import {
  nativeUpdater,
  type NativeUpdater,
  type DownloadProgress,
} from "./nativeUpdater";
import { assetUrl, releaseHttp, ReleaseError } from "./releaseHttp";

const latest = "https://api.github.com/repos/iiishop/worth-it/releases/latest";
export const releaseHtmlUrl =
  "https://github.com/iiishop/worth-it/releases/latest";
const asset = z.object({
  name: z.string(),
  browser_download_url: z.string(),
  digest: z.string().nullish(),
  size: z.int().nonnegative().optional(),
});
const metadata = z.object({
  draft: z.boolean(),
  prerelease: z.boolean(),
  tag_name: z.string(),
  body: z.string().nullish(),
  assets: z.array(asset),
});

function parts(version: string) {
  const match = stableVersion.exec(version);
  if (!match) throw new ReleaseError("invalid_release");
  return match.slice(1);
}
// Compare numeric identifiers without rounding large versions. Build metadata has no precedence.
export function compareVersions(a: string, b: string) {
  const left = parts(a),
    right = parts(b);
  for (let i = 0; i < 3; i++) {
    const delta = BigInt(left[i]) - BigInt(right[i]);
    if (delta !== 0n) return delta > 0n ? 1 : -1;
  }
  return 0;
}

async function checksum(
  apk: z.infer<typeof asset>,
  assets: z.infer<typeof asset>[],
  get: typeof releaseHttp,
) {
  if (apk.digest != null) {
    const digest = /^sha256:([a-f0-9]{64})$/i.exec(apk.digest);
    if (!digest) throw new ReleaseError("checksum");
    return digest[1].toLowerCase();
  }
  const sums = assets.filter((a) => a.name === "SHA256SUMS");
  if (sums.length !== 1) throw new ReleaseError("checksum");
  const text = await get(assetUrl(sums[0].browser_download_url));
  const matches = String(text)
    .split(/\r?\n/)
    .map((line) => /^([a-f0-9]{64})[ \t]+\*?(.+)$/i.exec(line))
    .filter((m) => m?.[2] === apk.name);
  if (matches.length !== 1) throw new ReleaseError("checksum");
  return matches[0]![1].toLowerCase();
}

async function checkRelease(
  installed: string,
  ignored: string | undefined,
  get: typeof releaseHttp,
) {
  const raw = await get(latest);
  const release = metadata.parse(
    typeof raw === "string" ? JSON.parse(raw) : raw,
  );
  if (
    release.draft ||
    release.prerelease ||
    compareVersions(release.tag_name, installed) <= 0
  )
    return { status: "up_to_date" } as const;
  const version = release.tag_name.replace(/^v/, "");
  if (ignored && compareVersions(version, ignored) === 0)
    return { status: "idle" } as const;
  const fileName = "WorthIt-v" + version + "-release.apk";
  const files = release.assets.filter((a) => a.name === fileName);
  if (files.length !== 1) throw new ReleaseError("no_apk");
  const apk = files[0];
  const url = assetUrl(apk.browser_download_url);
  const expectedSha256 = await checksum(apk, release.assets, get);
  return {
    status: "available",
    release: {
      version,
      fileName,
      url,
      expectedSha256,
      notes: release.body,
      size: apk.size,
    },
  } as const;
}

type Available = Extract<
  Awaited<ReturnType<typeof checkRelease>>,
  { status: "available" }
>;
export type UpdateState =
  | { status: "idle" | "checking" | "up_to_date" }
  | Available
  | {
      status: "downloading" | "verifying";
      release: Available["release"];
      progress?: DownloadProgress;
    }
  | {
      status: "ready_to_install" | "needs_permission";
      release: Available["release"];
      filePath: string;
    }
  | {
      status: "error";
      reason: ReleaseError["reason"] | "download" | "install" | "settings";
      releaseHtmlUrl: string;
    };

export class AppUpdater {
  private state: UpdateState = { status: "idle" };
  private listeners = new Set<() => void>();
  private busy = false;
  private transfer?: { started: boolean; cancel?: Promise<void> };
  constructor(
    private native: NativeUpdater = nativeUpdater,
    private get = releaseHttp,
    private db = library,
  ) {}
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private set(state: UpdateState) {
    this.state = state;
    this.listeners.forEach((listener) => listener());
  }
  private async run(
    reason: "network" | "download" | "install" | "settings",
    action: () => Promise<UpdateState | undefined>,
  ) {
    if (this.busy) return;
    this.busy = true;
    let result: UpdateState | undefined;
    try {
      result = await action();
    } catch (error) {
      result = {
        status: "error",
        reason: error instanceof ReleaseError ? error.reason : reason,
        releaseHtmlUrl,
      };
    } finally {
      this.busy = false;
    }
    if (result) this.set(result);
  }
  private patch(change: Partial<AppSettings>) {
    return this.db.transaction("rw", this.db.settings, async () =>
      this.db.saveSettings({ ...(await this.db.preferences()), ...change }),
    );
  }
  setLanes(downloadLanes: AppSettings["downloadLanes"]) {
    return this.patch({ downloadLanes });
  }
  check(manual = false) {
    return this.run("network", async () => {
      // Claim the interval atomically across WebViews, including failed requests.
      const settings = await this.db.transaction(
        "rw",
        this.db.settings,
        async () => {
          const current = await this.db.preferences();
          const now = Date.now();
          const last = current.lastUpdateCheckAt;
          if (
            !manual &&
            last !== undefined &&
            now >= last &&
            now - last < 12 * 60 * 60 * 1000
          )
            return;
          await this.db.saveSettings({ ...current, lastUpdateCheckAt: now });
          return current;
        },
      );
      if (!settings) return;
      this.set({ status: "checking" });
      const installed = await this.native.getInstalledVersion();
      return checkRelease(
        installed.versionName,
        manual ? undefined : settings.ignoredUpdateVersion,
        this.get,
      );
    });
  }
  ignore() {
    return this.run("settings", async () => {
      if (this.state.status !== "available") return;
      await this.patch({ ignoredUpdateVersion: this.state.release.version });
      return { status: "idle" };
    });
  }
  download() {
    return this.run("download", async () => {
      const previous = this.state;
      if (previous.status !== "available") return;
      const { release } = previous;
      const task: NonNullable<AppUpdater["transfer"]> = { started: false };
      this.transfer = task;
      this.set({ status: "downloading", release });
      let handle: Awaited<ReturnType<NativeUpdater["addListener"]>> | undefined;
      let filePath: string;
      try {
        const { downloadLanes: lanes } = await this.db.preferences();
        handle = await this.native.addListener(
          "downloadProgress",
          (progress) => {
            if (
              this.transfer !== task ||
              task.cancel ||
              this.state.status !== "downloading"
            )
              return;
            this.set({
              status: progress.percent >= 100 ? "verifying" : "downloading",
              release,
              progress,
            });
          },
        );
        if (task.cancel) return previous;
        task.started = true;
        const { url, fileName, expectedSha256 } = release;
        ({ filePath } = await this.native.downloadApk({
          url,
          fileName,
          expectedSha256,
          lanes,
        }));
        if (!filePath) throw new Error();
        if (this.state.status === "downloading")
          this.set({ status: "verifying", release });
      } catch (error) {
        if (task.cancel) return previous;
        throw error;
      } finally {
        task.started = false;
        await handle
          ?.remove()
          .catch(() => console.warn("AppUpdater: listener cleanup failed"));
        await task.cancel;
        this.transfer = undefined;
      }
      return task.cancel
        ? previous
        : { status: "ready_to_install", filePath, release };
    });
  }
  cancel() {
    const task = this.transfer;
    if (task) {
      task.cancel ??= task.started
        ? this.native
            .cancelDownload()
            .catch(() => console.warn("AppUpdater: cancellation failed"))
        : Promise.resolve();
    }
  }
  install() {
    return this.run("install", async () => {
      const state = this.state;
      if (
        state.status !== "ready_to_install" &&
        state.status !== "needs_permission"
      )
        return;
      const { needsPermission } = await this.native.installApk({
        filePath: state.filePath,
      });
      return {
        ...state,
        status: needsPermission ? "needs_permission" : "ready_to_install",
      };
    });
  }
  openPermissionSettings() {
    return this.run("install", async () => {
      if (this.state.status === "needs_permission")
        await this.native.openInstallPermissionSettings();
      return undefined;
    });
  }
}
