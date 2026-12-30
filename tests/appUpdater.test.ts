import "fake-indexeddb/auto";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import {
  AppUpdater,
  compareVersions,
  releaseHtmlUrl,
} from "../src/services/appUpdater";
import {
  type DownloadProgress,
  type NativeUpdater,
} from "../src/services/nativeUpdater";
import { Library } from "../src/data/library";
import { Capacitor, CapacitorHttp } from "@capacitor/core";
vi.mock("@capacitor/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@capacitor/core")>()),
  CapacitorHttp: { get: vi.fn() },
}));

const sha = "ab".repeat(32),
  name = "WorthIt-v1.10.0-release.apk",
  url = "https://github.com/iiishop/worth-it/releases/download/v1.10.0/" + name;
const apk = {
  name,
  browser_download_url: url,
  digest: "sha256:" + sha.toUpperCase(),
  size: 123,
};
const sums = {
  name: "SHA256SUMS",
  browser_download_url: "https://objects.githubusercontent.com/sums",
};
const latest = {
  draft: false,
  prerelease: false,
  tag_name: "v1.10.0",
  assets: [apk, sums],
  body: "changes",
};
const progress = {
  downloadedBytes: 40,
  totalBytes: 100,
  percent: 40,
  speedBytesPerSec: 20,
  activeLanes: 4,
  peakLanes: 4,
  fellBack: false,
};
let db: Library;
function fixture() {
  let emit: (p: DownloadProgress) => void;
  const remove = vi.fn(async () => {});
  const native = {
    getInstalledVersion: vi.fn(async () => ({
      versionName: "1.9.0",
      versionCode: 1,
    })),
    addListener: vi.fn<NativeUpdater["addListener"]>(async (_, listener) => {
      emit = listener;
      return { remove };
    }),
    downloadApk: vi.fn(async () => ({ filePath: "verified" })),
    cancelDownload: vi.fn(async () => {}),
    installApk: vi.fn(async () => ({ needsPermission: true })),
    canInstallPackages: vi.fn(async () => ({ allowed: true })),
    openInstallPermissionSettings: vi.fn(async () => {}),
  };
  const get = vi.fn<() => Promise<unknown>>(async () => latest);
  const app = new AppUpdater(native, get, db);
  const seen: string[] = [];
  const unsubscribe = app.subscribe(() => seen.push(app.getSnapshot().status));
  return { app, native, get, remove, listener: () => emit, seen, unsubscribe };
}
beforeEach(async () => {
  db = new Library("update");
  await db.initialize();
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.mocked(CapacitorHttp.get).mockReset();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  await db.delete();
});

it.each([
  ["1.7.0", 8, "1.7.1"],
  ["1.8.0", 10, "1.9.0"],
] as const)("offers %s (code %i) the matching %s APK and checksum", async (versionName, versionCode, version) => {
  const { app, native, get } = fixture();
  native.getInstalledVersion.mockResolvedValue({
    versionName,
    versionCode,
  });
  const fileName = `WorthIt-v${version}-release.apk`;
  const base = `https://github.com/iiishop/worth-it/releases/download/v${version}/`;
  get.mockResolvedValueOnce({
    ...latest,
    tag_name: `v${version}`,
    assets: [
      { name: fileName, browser_download_url: base + fileName, size: 123 },
      { ...sums, browser_download_url: base + sums.name },
    ],
  }).mockResolvedValueOnce(sha + "  " + fileName);
  await app.check();
  expect(app.getSnapshot()).toMatchObject({
    status: "available",
    release: { version, fileName, expectedSha256: sha },
  });
});
it("compares stable SemVer exactly", () => {
  expect(compareVersions("v1.10.0", "1.9.99")).toBe(1);
  expect(compareVersions("v1.0.0+a", "1.0.0+b")).toBe(0);
  expect(compareVersions("1.9.9", "2.0.0")).toBe(-1);
  expect(compareVersions("0.0.9007199254740993", "0.0.9007199254740992")).toBe(
    1,
  );
  for (const bad of ["01.2.0", "1.2", "1.2.3-rc.1", "x1.1.0"])
    expect(() => compareVersions(bad, "1.0.0")).toThrow();
});
it.each([
  { draft: true },
  { prerelease: true, tag_name: "v2.0.0-rc.1" },
  { tag_name: "1.9.0" },
  { tag_name: "v1.8.9" },
])("does not offer %j", async (change) => {
  const { app, get, seen } = fixture();
  get.mockResolvedValueOnce({ ...latest, ...change });
  await app.check();
  expect(seen).toEqual(["checking", "up_to_date"]);
});
it("claims 12h across clients and permits manual checks and clock rollback", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(1000);
  const { app, native, get } = fixture();
  const another = new AppUpdater(native, get, db);
  await Promise.all([app.check(), another.check(), app.check(true)]);
  expect(get).toHaveBeenCalledTimes(1);
  vi.setSystemTime(43200999);
  await app.check();
  expect(get).toHaveBeenCalledTimes(1);
  vi.setSystemTime(43201000);
  await app.check();
  vi.setSystemTime(0);
  await app.check();
  await app.check(true);
  expect(get).toHaveBeenCalledTimes(4);
});
it("persists lane changes and ignores only the selected version on automatic checks", async () => {
  const { app, get } = fixture();
  await app.ignore();
  await app.check();
  await Promise.all([app.ignore(), app.setLanes(8)]);
  expect(app.getSnapshot().status).toBe("idle");
  expect(await db.preferences()).toMatchObject({
    downloadLanes: 8,
    ignoredUpdateVersion: "1.10.0",
  });
  await db.saveSettings({ ...(await db.preferences()), lastUpdateCheckAt: 0 });
  await app.check();
  expect(app.getSnapshot().status).toBe("idle");
  await app.check(true);
  expect(app.getSnapshot().status).toBe("available");
  await db.saveSettings({
    ...(await db.preferences()),
    ignoredUpdateVersion: "1.8.0",
    lastUpdateCheckAt: 0,
  });
  await app.check();
  expect(app.getSnapshot().status).toBe("available");
  expect(get).toHaveBeenCalledTimes(4);
  await app.setLanes(1);
  expect((await db.preferences()).downloadLanes).toBe(1);
});

it("uses only the exact sums entry, including binary marker and CRLF", async () => {
  const { app, get } = fixture();
  get
    .mockResolvedValueOnce(
      JSON.stringify({ ...latest, assets: [{ ...apk, digest: null }, sums] }),
    )
    .mockResolvedValueOnce(
      sha + "  " + name + ".bak\r\n" + sha + " *" + name + "\r\n",
    );
  await app.check();
  expect(get).toHaveBeenLastCalledWith(sums.browser_download_url);
  expect(app.getSnapshot()).toMatchObject({
    status: "available",
    release: {
      expectedSha256: sha,
      size: 123,
      notes: "changes",
      version: "1.10.0",
    },
  });
});
it.each([
  [[], "no_apk"],
  [[{ ...apk, name: "WorthIt-v1.1.0-release.apk" }], "no_apk"],
  [[{ ...apk, digest: "sha256:bad" }, sums], "checksum"],
  [[{ ...apk, digest: null }], "checksum"],
  [[{ ...apk, digest: null }, sums], "checksum"],
  [
    [
      { ...apk, digest: null },
      { ...sums, browser_download_url: "https://example.com/sums" },
    ],
    "unsafe_url",
  ],
] as const)("fails closed on %j", async (assets, reason) => {
  const { app, get } = fixture();
  get
    .mockResolvedValueOnce({ ...latest, assets })
    .mockResolvedValueOnce((sha + "  " + name + "\n").repeat(2));
  await app.check();
  expect(app.getSnapshot()).toEqual({
    status: "error",
    reason,
    releaseHtmlUrl,
  });
});
it.each([
  "http://github.com/a",
  "https://github.com.evil.test/",
  "https://github.com@evil.test",
  "https://user@github.com",
  "https://github.com:9000/x",
  "https://github.com/a#x",
  "https://github.com/ a",
  "https://api.github.com/a",
])("blocks %s", async (browser_download_url) => {
  const { app, get } = fixture();
  get.mockResolvedValueOnce({
    ...latest,
    assets: [{ ...apk, browser_download_url }],
  });
  await app.check();
  expect(app.getSnapshot()).toMatchObject({ reason: "unsafe_url" });
});
it("requires native verification, locks duplicate taps and retries after permission", async () => {
  const { app, native, listener, seen, remove, get, unsubscribe } = fixture();
  await app.download();
  await app.install();
  await app.openPermissionSettings();
  await app.check();
  native.downloadApk.mockImplementationOnce(async () => {
    listener()(progress);
    expect(app.getSnapshot()).toMatchObject({ progress });
    listener()({ ...progress, percent: 100 });
    listener()(progress);
    return { filePath: "verified" };
  });
  await Promise.all([app.download(), app.download(), app.install()]);
  expect(get).toHaveBeenCalledTimes(1);
  expect(native.downloadApk).toHaveBeenCalledExactlyOnceWith({
    url,
    fileName: name,
    expectedSha256: sha,
    lanes: 16,
  });
  expect(remove).toHaveBeenCalledTimes(1);
  expect(native.installApk).not.toHaveBeenCalled();
  await Promise.all([app.install(), app.install()]);
  expect(native.installApk).toHaveBeenCalledExactlyOnceWith({
    filePath: "verified",
  });
  await app.openPermissionSettings();
  expect(native.openInstallPermissionSettings).toHaveBeenCalledTimes(1);
  native.installApk.mockResolvedValueOnce({ needsPermission: false });
  await app.install();
  unsubscribe();
  await app.check(true);
  expect(seen).toEqual([
    "checking",
    "available",
    "downloading",
    "downloading",
    "verifying",
    "ready_to_install",
    "needs_permission",
    "ready_to_install",
  ]);
});
it("cancels while subscribing, discards late callbacks and retries", async () => {
  const { app, native, listener, remove } = fixture();
  await app.check();
  const downloading = app.download();
  app.cancel();
  await downloading;
  expect(native.downloadApk).not.toHaveBeenCalled();
  expect(remove).toHaveBeenCalledOnce();
  const stale = listener();
  native.downloadApk.mockImplementationOnce(async () => {
    stale(progress);
    expect(app.getSnapshot()).not.toHaveProperty("progress");
    app.cancel();
    app.cancel();
    listener()(progress);
    return { filePath: "late" };
  });
  await app.download();
  expect(native.cancelDownload).toHaveBeenCalledOnce();
  expect(app.getSnapshot().status).toBe("available");
  await app.setLanes(4);
  await app.download();
  expect(app.getSnapshot().status).toBe("ready_to_install");
  expect(native.downloadApk).toHaveBeenLastCalledWith(
    expect.objectContaining({ lanes: 4 }),
  );
  app.cancel();
});
it("never installs after failed verification or empty path", async () => {
  const { app, native } = fixture();
  native.downloadApk
    .mockRejectedValueOnce(new Error("private path"))
    .mockResolvedValueOnce({ filePath: "" });
  for (let i = 0; i < 2; i++) {
    await app.check(true);
    await app.download();
    await app.install();
    expect(app.getSnapshot()).toEqual({
      status: "error",
      reason: "download",
      releaseHtmlUrl,
    });
    expect(native.installApk).not.toHaveBeenCalled();
  }
});

it("handles cancellation rejection and listener cleanup failure without leaking paths", async () => {
  const { app, native, remove } = fixture();
  await app.check();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  native.cancelDownload.mockRejectedValueOnce(
    new Error("/private/cache/a.apk"),
  );
  remove.mockRejectedValueOnce(new Error("sensitive bridge error"));
  native.downloadApk.mockImplementationOnce(async () => {
    app.cancel();
    throw new Error("aborted");
  });
  await app.download();
  expect(app.getSnapshot().status).toBe("available");
  app.subscribe(() => {
    if (app.getSnapshot().status === "ready_to_install") app.cancel();
  });
  await app.download();
  expect(app.getSnapshot().status).toBe("ready_to_install");
  expect(native.cancelDownload).toHaveBeenCalledOnce();
  expect(warn.mock.calls).toEqual(
    expect.arrayContaining([
      ["AppUpdater: cancellation failed"],
      ["AppUpdater: listener cleanup failed"],
    ]),
  );
  expect(warn).toHaveBeenCalledTimes(2);
});

it.each([
  [403, "rate_limit"],
  [429, "rate_limit"],
  [503, "network"],
] as const)(
  "surfaces HTTP %i with a trusted fallback",
  async (status, reason) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("failed", { status })),
    );
    const app = new AppUpdater(undefined, undefined, db);
    await app.check();
    expect(app.getSnapshot()).toEqual({
      status: "error",
      reason,
      releaseHtmlUrl,
    });
  },
);
it("uses anonymous Web fetch, supports offline recovery and disables native actions", async () => {
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(Response.json(latest));
  vi.stubGlobal("fetch", fetch);
  const app = new AppUpdater(undefined, undefined, db);
  await app.check();
  expect(app.getSnapshot()).toMatchObject({ reason: "network" });
  await app.check(true);
  expect(fetch).toHaveBeenCalledWith(
    "https://api.github.com/repos/iiishop/worth-it/releases/latest",
    expect.objectContaining({
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
    }),
  );
  expect(app.getSnapshot().status).toBe("available");
  await app.download();
  expect(app.getSnapshot()).toMatchObject({ reason: "download" });
});
it("bounds slow requests even when the underlying bridge cannot abort", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let resolve!: () => void;
  const started = new Promise<void>((done) => {
    resolve = done;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      resolve();
      return new Promise(() => {});
    }),
  );
  const app = new AppUpdater(undefined, undefined, db);
  const pending = app.check();
  await started;
  await vi.advanceTimersByTimeAsync(10001);
  await pending;
  expect(app.getSnapshot()).toMatchObject({ reason: "timeout" });
});
it("validates each Android checksum redirect before contacting the CDN", async () => {
  vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
  const get = vi.spyOn(CapacitorHttp, "get");
  const app = new AppUpdater(fixture().native, undefined, db);
  for (const target of [
    "https://release-assets.githubusercontent.com/a",
    "https://example.org/sums",
  ]) {
    get
      .mockResolvedValueOnce({
        status: 200,
        data: { ...latest, assets: [{ ...apk, digest: null }, sums] },
        headers: {},
        url: "",
      })
      .mockResolvedValueOnce({
        status: 302,
        data: "",
        headers: { Location: target },
        url: sums.browser_download_url,
      });
    if (target.includes("example")) {
      await app.check(true);
      expect(app.getSnapshot()).toMatchObject({ reason: "unsafe_url" });
      expect(get).toHaveBeenCalledTimes(2);
    } else {
      get.mockResolvedValueOnce({
        status: 200,
        data: sha + "  " + name,
        headers: {},
        url: target,
      });
      await app.check();
      expect(app.getSnapshot().status).toBe("available");
      expect(get).toHaveBeenLastCalledWith(
        expect.objectContaining({ url: target, disableRedirects: true }),
      );
      get.mockClear();
    }
  }
});

it("stops Android redirect loops before making a fifth request", async () => {
  vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
  const get = vi.spyOn(CapacitorHttp, "get").mockResolvedValue({
    status: 302,
    data: "",
    headers: { location: url },
    url,
  });
  const app = new AppUpdater(fixture().native, undefined, db);
  await app.check();
  expect(get).toHaveBeenCalledTimes(4);
  expect(app.getSnapshot()).toMatchObject({ reason: "unsafe_url" });
});
