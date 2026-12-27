import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Capacitor } from "@capacitor/core";
import { AppUpdater, releaseHtmlUrl } from "../services/appUpdater";
import { nativeUpdater } from "../services/nativeUpdater";
import { version } from "../../package.json";
import { Choice, Original } from "../components/Parts";
import { downloadLanes, type AppSettings } from "../domain/model";
import { Layer } from "../components/Layer";
import { pulse } from "../services/haptics";
const updater = new AppUpdater();
const android = Capacitor.getPlatform() === "android";
const size = (n: number) => (n / 1048576).toFixed(2) + " MB";
function useUpdate() {
  return useSyncExternalStore(updater.subscribe, updater.getSnapshot);
}
const link = (
  <Original url={releaseHtmlUrl} label="在浏览器打开 GitHub Release" />
);
export function UpdateSettings({
  settings,
  change,
  open,
}: {
  settings: AppSettings;
  change: (v: Partial<AppSettings>) => void;
  open: () => void;
}) {
  const state = useUpdate();
  const [manual, set] = useState(false);
  const [installed, show] = useState(version);
  useEffect(() => {
    if (android)
      void nativeUpdater.getInstalledVersion().then(
        (r) => show(r.versionName || version),
        () => {},
      );
  }, []);
  return (
    <div className="stack">
      <div className="between">
        <b>应用更新 · v{installed}</b>
        {android &&
          ("release" in state ? (
            <button onClick={open}>查看更新 · v{state.release.version}</button>
          ) : (
            <button
              className="soft"
              disabled={state.status === "checking"}
              onClick={() => {
                set(true);
                pulse();
                void updater.check(true);
              }}
            >
              {state.status === "checking" ? "正在检查" : "检查更新"}
            </button>
          ))}
      </div>
      {android && (
        <>
          {settings.lastUpdateCheckAt && (
            <small>
              上次检查 {new Date(settings.lastUpdateCheckAt).toLocaleString()}
            </small>
          )}
          {manual && state.status === "up_to_date" && (
            <p className="hint" role="status">
              已是最新版本
            </p>
          )}
          {manual && state.status === "error" && (
            <Failure reason={state.reason} />
          )}
          {"progress" in state && <Progress />}
          <div>
            <b>并行下载路数</b>
            <Choice
              feedback={false}
              style="sort"
              label="并行下载路数"
              options={downloadLanes.map((n) => [String(n), n])}
              value={String(settings.downloadLanes)}
              select={(n) => {
                if (+n !== settings.downloadLanes)
                  change({ downloadLanes: +n as AppSettings["downloadLanes"] });
              }}
            />
            <small>下次下载生效，实际路数取决于文件和网络</small>
          </div>
        </>
      )}
      {link}
    </div>
  );
}
function Failure({ reason }: { reason: string }) {
  const labels: Record<string, string> = {
    network: "网络不可用",
    timeout: "检查超时",
    rate_limit: "检查过于频繁",
    no_apk: "没有可用安装包",
    checksum: "无法验证安装包",
    download: "下载或校验失败",
    install: "无法启动安装器",
    settings: "偏好未保存",
  };
  return <em role="alert">{labels[reason] ?? "版本信息不可用"}，请稍后重试</em>;
}
function Progress() {
  const s = useUpdate();
  if (s.status === "verifying") return <p role="status">正在校验安装包</p>;
  if (!("progress" in s) || !s.progress) return <p>正在准备下载</p>;
  const p = s.progress;
  return (
    <>
      <div className="between">
        <b>{p.fellBack ? "已转单路下载" : p.activeLanes + " 线程加速"}</b>
        <span>{size(p.speedBytesPerSec)}/s</span>
      </div>
      <progress max="100" value={p.totalBytes > 0 ? p.percent : undefined} />
      <small>
        {size(p.downloadedBytes)}
        {p.totalBytes > 0 &&
          " / " + size(p.totalBytes) + " · " + p.percent + "%"}
      </small>
    </>
  );
}
export function Updates({
  idle,
  show,
  close,
  open,
  drafts,
}: {
  idle: boolean;
  show: boolean;
  close: () => void;
  open: () => void;
  drafts: boolean;
}) {
  const state = useUpdate();
  const [later, hide] = useState(false),
    [cancelled, cancel] = useState(false);
  const auto = useRef(false);
  useEffect(() => {
    if (android) void updater.check();
  }, []);
  useEffect(() => {
    if (!show) {
      auto.current = false;
      return;
    }
    if (
      state.status === "ready_to_install" &&
      auto.current &&
      !drafts &&
      !document.hidden
    ) {
      auto.current = false;
      pulse("Success");
      void updater.install();
    }
    if (state.status !== "needs_permission") return;
    let active = true;
    function revisit() {
      if (!document.hidden)
        void nativeUpdater.canInstallPackages().then(
          ({ allowed }) => {
            if (allowed && active && !document.hidden && !drafts)
              void updater.install();
          },
          () => {},
        );
    }
    document.addEventListener("visibilitychange", revisit);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", revisit);
    };
  }, [show, state, drafts]);
  if (!android) return null;
  if (!show)
    return state.status === "available" && idle && !later ? (
      <aside className="receipts">
        <div className="toast">
          <b className="grow">发现 v{state.release.version}</b>
          <button onClick={open}>查看</button>
          <button onClick={() => hide(true)}>稍后</button>
        </div>
      </aside>
    ) : null;
  function dismiss() {
    hide(true);
    close();
  }
  const notes =
    "release" in state ? (state.release.notes?.trim().split("\n") ?? []) : [];
  return (
    <Layer label="应用更新" close={dismiss}>
      <header>
        <h2>应用更新</h2>
        <button onClick={dismiss}>收起</button>
      </header>
      <div className="body stack">
        {"release" in state && (
          <>
            <b>
              v{state.release.version} · GitHub{" "}
              {state.release.size ? size(state.release.size) : ""}
            </b>
            <p className="note">{notes.slice(0, 3).join("\n")}</p>
            {notes.length > 3 && (
              <details>
                <summary>展开全文</summary>
                <p className="note">{notes.slice(3).join("\n")}</p>
              </details>
            )}
          </>
        )}
        {state.status === "available" && (
          <>
            {cancelled && <small>已取消下载</small>}
            <button
              className="primary"
              onClick={() => {
                pulse("Medium");
                cancel(false);
                auto.current = true;
                void updater.download();
              }}
            >
              立即更新
            </button>
            <div className="between">
              <button onClick={dismiss}>稍后</button>
              <button
                onClick={async () => {
                  await updater.ignore();
                  if (updater.getSnapshot().status === "idle") dismiss();
                }}
              >
                忽略此版本
              </button>
            </div>
          </>
        )}
        {(state.status === "downloading" || state.status === "verifying") && (
          <>
            <button
              className="soft downloadButton"
              onClick={() => {
                auto.current = false;
                cancel(true);
                updater.cancel();
                pulse();
              }}
            >
              <i
                aria-hidden
                style={{
                  transform:
                    "scaleX(" +
                    ("progress" in state && state.progress
                      ? state.progress.percent / 100
                      : 1) +
                    ")",
                }}
              />
              {cancelled ? "正在取消" : "取消下载"}
            </button>
            <Progress />
          </>
        )}
        {state.status === "error" && (
          <>
            <Failure reason={state.reason} />
            <button onClick={() => updater.check(true)}>重新检查</button>
          </>
        )}
        {state.status === "checking" && "正在检查"}
        {state.status === "up_to_date" && "已是最新版本"}
        {"filePath" in state && (
          <>
            <b>完整性已校验 · SHA-256</b>
            {drafts ? (
              <p>请先保存或放弃草稿，再继续安装</p>
            ) : state.status === "needs_permission" ? (
              <>
                <p>需要允许记物安装这次下载的应用</p>
                <button
                  className="primary"
                  onClick={() => updater.openPermissionSettings()}
                >
                  去系统设置
                </button>
                <button onClick={dismiss}>暂不安装</button>
              </>
            ) : (
              <button className="primary" onClick={() => updater.install()}>
                继续安装
              </button>
            )}
          </>
        )}
        {link}
      </div>
    </Layer>
  );
}
