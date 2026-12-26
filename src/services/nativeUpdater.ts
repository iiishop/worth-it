import {
  Capacitor,
  registerPlugin,
  type PluginListenerHandle,
} from "@capacitor/core";
import type { AppSettings } from "../domain/model";
import { version } from "../../package.json";

export type DownloadProgress = {
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  speedBytesPerSec: number;
  activeLanes: number;
  peakLanes: number;
  fellBack: boolean;
};

export interface NativeUpdater {
  getInstalledVersion(): Promise<{ versionName: string; versionCode: number }>;
  downloadApk(options: {
    url: string;
    fileName: string;
    expectedSha256: string;
    lanes?: AppSettings["downloadLanes"];
  }): Promise<{ filePath: string }>;
  addListener(
    event: "downloadProgress",
    listener: (progress: DownloadProgress) => void,
  ): Promise<PluginListenerHandle>;
  cancelDownload(): Promise<void>;
  installApk(options: {
    filePath: string;
  }): Promise<{ needsPermission: boolean }>;
  canInstallPackages(): Promise<{ allowed: boolean }>;
  openInstallPermissionSettings(): Promise<void>;
}
async function unsupported(): Promise<never> {
  throw new Error("仅 Android 客户端支持安装更新");
}
const preview: NativeUpdater = {
  async getInstalledVersion() {
    return { versionName: version, versionCode: 0 };
  },
  downloadApk: unsupported,
  addListener: unsupported,
  cancelDownload: unsupported,
  installApk: unsupported,
  async canInstallPackages() {
    return { allowed: false };
  },
  openInstallPermissionSettings: unsupported,
};
export const nativeUpdater =
  Capacitor.getPlatform() === "android"
    ? registerPlugin<NativeUpdater>("AppUpdater")
    : preview;
