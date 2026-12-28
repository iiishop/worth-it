import { Capacitor, registerPlugin } from "@capacitor/core";
import { SessionFile } from "../components/PrivateSurface";
import { scanFailure } from "../services/photo";
import { maxVisionBytes } from "../services/vision/imagePrep";
import { useState, useLayoutEffect, useRef } from "react";
import {
  clearVisionConfig,
  loadVisionConfig,
  saveVisionConfig,
} from "../services/vision/config";
import type { VisionConfig } from "../services/vision/types";

function destination(config: VisionConfig) {
  return new URL(config.baseUrl).origin + " · " + config.model;
}

export function VisionSettings({
  saved,
}: {
  saved?: (value: VisionConfig | null) => void;
}) {
  const [config, set] = useState(loadVisionConfig);
  const [editing, edit] = useState(!config);
  const [message, tell] = useState("");
  function update(form?: HTMLFormElement) {
    try {
      if (form) {
        const data = new FormData(form);
        saveVisionConfig({
          baseUrl: String(data.get("baseUrl")),
          model: String(data.get("model")),
          apiKey: String(data.get("apiKey")),
        });
        form.reset();
      } else clearVisionConfig();
      const value = loadVisionConfig();
      set(value);
      saved?.(value);
      edit(!value);
      tell(value ? "已保存到本机" : "已清除");
    } catch {
      tell("操作失败，请检查三项配置、地址格式和本机存储");
    }
  }
  return (
    <section className="paper stack">
      <h2>视觉服务</h2>
      <small>
        配置仅存于本机，凭据未加密，不随备份导出。仅在确认发送时上传整张图片，请先遮挡敏感内容。
      </small>
      {config && (
        <strong style={{ overflowWrap: "anywhere" }}>
          {destination(config)}
        </strong>
      )}
      {editing ? (
        <form
          className="stack"
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault();
            e.stopPropagation();
            update(e.currentTarget);
          }}
        >
          <small>
            使用兼容 OpenAI 的视觉模型，填写含版本路径的 HTTPS 地址。HTTP
            无加密保护，Android 仅支持本机回环和模拟器宿主 10.0.2.2。
          </small>
          <label>
            服务地址
            <input
              required
              type="url"
              name="baseUrl"
              placeholder="https://example.com/v1"
            />
          </label>
          <label>
            模型
            <input required name="model" />
          </label>
          <label>
            API 密钥
            <input
              required
              name="apiKey"
              type="password"
              autoComplete="new-password"
            />
          </label>
          <button className="primary" type="submit">
            保存视觉配置
          </button>
          {config && (
            <button type="button" onClick={() => edit(false)}>
              取消修改
            </button>
          )}
        </form>
      ) : (
        <div className="row wrap">
          <button type="button" onClick={() => edit(true)}>
            更换视觉服务
          </button>
          <button type="button" onClick={() => update()}>
            清除视觉配置
          </button>
        </div>
      )}
      {message && <small role="status">{message}</small>}
    </section>
  );
}

export function VisionPrompt({
  input,
  busy,
  send,
  cancel,
  dismiss,
}: {
  input: File | string;
  busy: boolean;
  send: (config: VisionConfig, selected: File | string) => void;
  cancel: () => void;
  dismiss: () => void;
}) {
  const [config, set] = useState(loadVisionConfig);
  // Picker URLs can expire while the user configures the service. Preview
  // and submit the same bounded local snapshot, including on retry.
  const [picture, preview] = useState<{
    original: File | string;
    selected: File | string;
    url: string;
  }>();
  useLayoutEffect(() => {
    if (typeof input === "string") {
      preview({
        original: input,
        selected: input,
        url: input.startsWith("data:image/") ? input : "",
      });
      return;
    }
    let active = true;
    let url: string | undefined;
    function show(selected: File) {
      if (!active) return;
      url = URL.createObjectURL(selected);
      preview({ original: input, selected, url });
    }
    if (input.size > maxVisionBytes) show(input);
    else
      void input.arrayBuffer().then(
        (bytes) => show(new File([bytes], "image", { type: input.type })),
        () => show(input),
      );
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [input]);
  const current = picture?.original === input ? picture : undefined;
  const url = current?.url;
  useLayoutEffect(() => {
    const refresh = () => {
      if (!busy) set(loadVisionConfig());
    };
    refresh();
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, [busy, input]);
  return (
    <div className="stack visionPrompt">
      {url && (
        <img
          src={url}
          alt="待识别图片"
          style={{ maxHeight: 128, maxWidth: "100%", objectFit: "contain" }}
        />
      )}
      {config ? (
        <small style={{ overflowWrap: "anywhere" }}>
          {busy ? "正在发送整张图片至 " : "将整张图片发送至 "}
          {destination(config)}
          {config.baseUrl.startsWith("http:") && "（明文传输）"}
          ，请注意隐私。结果需手动核对。
        </small>
      ) : (
        <>
          <small>未配置视觉服务，图片尚未发送。可直接手填。</small>
          <VisionSettings saved={set} />
        </>
      )}
      <div className="row wrap">
        {busy ? (
          <button type="button" onClick={cancel}>
            停止识别
          </button>
        ) : (
          <>
            {config && (
              <button
                type="button"
                className="primary"
                disabled={!current}
                onClick={() => current && send(config, current.selected)}
              >
                发送并识别
              </button>
            )}
            <button type="button" onClick={dismiss}>
              放弃此图
            </button>
          </>
        )}
      </div>
    </div>
  );
}

const picker = registerPlugin<{ select(): Promise<{ dataUrl?: string }> }>(
  "VisionPicker",
);
export function VisionPicker({
  label,
  children,
  disabled,
  className,
  begin,
  select,
  fail,
}: {
  label: string;
  children: React.ReactNode;
  disabled?: boolean;
  className?: string;
  begin: () => void;
  select: (file: File | string) => void;
  fail: (error: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const active = useRef(false);
  useLayoutEffect(
    () => () => {
      active.current = false;
    },
    [],
  );
  const native = Capacitor.isPluginAvailable("VisionPicker");
  async function open() {
    if (active.current) return;
    begin();
    if (!native) {
      input.current?.click();
      return;
    }
    active.current = true;
    try {
      const { dataUrl } = await picker.select();
      if (active.current && dataUrl) select(dataUrl);
    } catch (error) {
      if (active.current) fail(scanFailure(error));
    } finally {
      active.current = false;
    }
  }
  return (
    <>
      <button
        type="button"
        className={className}
        disabled={disabled}
        onClick={open}
      >
        {children}
      </button>
      {!native && (
        <SessionFile
          hidden
          ref={input}
          type="file"
          accept="image/*"
          aria-label={label}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) select(file);
          }}
        />
      )}
    </>
  );
}
