import { useEffect, useState, useRef } from "react";
import { useIsPresent } from "motion/react";
import { Actions } from "../components/Actions";
import { useWorkspacePaused } from "../components/PrivateSurface";
import { pulse } from "../services/haptics";
import { CardMaterialCanvas } from "./CardMaterialCanvas";
import { materialPixels, suggestFinish } from "./materialImage";
import {
  presets,
  type CardFinishConfig,
  type CardPreset,
} from "./cardMaterialPreset";
import {
  protectFinish,
  recommendMaterial,
  summarizeImage,
} from "./portraitGuard";
import type { Pixels } from "./textureGenerator";

const names: Record<CardPreset, string> = {
  champagne_foil_emboss: "香槟浮雕烫金",
  holo_cold_foil: "镭射冷烫描边",
  spot_uv_matte: "局部 UV 哑光细闪",
  satin_ice_prism: "珠光冰晶幻彩",
  brushed_gilded: "拉丝鎏金微雕",
};
const sliders = {
  gloss: "光泽",
  holoIntensity: "幻彩",
  normalStrength: "浮雕",
  foilAngleDeg: "箔纹角度",
};
type Save = (finish: CardFinishConfig) => Promise<boolean>;
type Sample = {
  image?: string;
  theme?: string;
  pixels: Pixels;
  auto: CardFinishConfig;
  portrait: boolean;
};

export function useMaterial(
  enabled: boolean,
  image: string | undefined,
  theme: string | undefined,
  finish: CardFinishConfig | undefined,
  save: Save,
  presentation?: "detail",
) {
  const paused = useWorkspacePaused();
  const present = useIsPresent();
  const [sample, setSample] = useState<Sample>();
  // A closing detail may finish fading its mounted canvas, but must not
  // start or resume work for an image that has not arrived yet.
  const detail = presentation === "detail";
  const ready = sample && sample.image === image && sample.theme === theme;
  const active = enabled && !paused && (present || (detail && !!ready));
  const [edit, setEdit] = useState<{
    sample: Sample;
    value: CardFinishConfig;
    save: Save;
  }>();
  const saving = useRef(false);
  const [error, report] = useState("");
  const classify = !finish;
  useEffect(() => {
    let stale = false;
    setEdit(undefined);
    setSample(undefined);
    if (!active) return;
    void (async () => {
      const pixels = await materialPixels(image, theme);
      if (stale) return;
      const summary = recommendMaterial(summarizeImage(pixels));
      const auto: CardFinishConfig = !image
        ? presets.brushed_gilded
        : classify
          ? await suggestFinish(image, pixels)
          : summary.defaultFinish;
      if (!stale)
        setSample({
          pixels,
          image,
          theme,
          auto,
          portrait: summary.portraitDetected || !!auto.portraitProtected,
        });
    })().catch(() => {
      /* Cover stays visible for unreadable images. */
    });
    return () => {
      stale = true;
    };
  }, [active, image, theme, classify]);
  if (!active || !ready) return {};
  const portrait = sample.portrait || !!finish?.portraitProtected;
  function guard(value: CardFinishConfig) {
    const next = protectFinish(value, portrait);
    if (portrait) next.portraitProtected = true;
    return next;
  }
  const draft = edit?.sample === sample ? edit : undefined;
  const value = guard(draft?.value ?? finish ?? sample.auto);
  const { width, height } = sample.pixels;
  const canvas = (
    <span
      style={{
        position: "absolute",
        inset: 0,
        margin: "auto",
        width: theme ? "100%" : Math.min(100, (100 * width) / height) + "%",
        height: theme ? "100%" : Math.min(100, (100 * height) / width) + "%",
        borderRadius: "inherit",
      }}
    >
      <CardMaterialCanvas
        className={detail ? "detailFinish" : undefined}
        focused
        label="卡面材质"
        image={sample.pixels}
        finish={value}
      />
    </span>
  );
  async function submit() {
    if (!draft || saving.current) return;
    saving.current = true;
    try {
      if (!(await draft.save(value))) throw Error();
      pulse("Success");
      setEdit(undefined);
    } catch {
      report("未保存，请关闭后重新打开核对");
      pulse("Warning");
    } finally {
      saving.current = false;
    }
  }
  const controls = (
    <>
      <button
        className={detail ? "detailFinish" : undefined}
        onClick={() => {
          pulse();
          report("");
          setEdit({ sample, value, save });
        }}
      >
        卡面工艺
      </button>
      {draft && (
        <Actions
          title="卡面工艺"
          dismissLabel="取消"
          close={() => {
            if (!saving.current) setEdit(undefined);
          }}
        >
          <div className="row wrap">
            {(Object.keys(names) as CardPreset[]).map((key) => (
              <button
                key={key}
                aria-pressed={key === value.preset}
                onClick={() => {
                  pulse();
                  setEdit({ ...draft, value: guard(presets[key]) });
                }}
              >
                {names[key]}
              </button>
            ))}
          </div>
          {portrait && <small>人像保护已开启，浮雕已关闭</small>}
          {(Object.keys(sliders) as (keyof typeof sliders)[]).map((key) => {
            const angle = key === "foilAngleDeg";
            return (
              <label key={key} className="between">
                {sliders[key]}
                <input
                  aria-label={sliders[key]}
                  type="range"
                  min={0}
                  max={angle ? 360 : 1}
                  step={angle ? 1 : 0.01}
                  disabled={
                    key === "normalStrength" &&
                    (portrait || value.preset === "spot_uv_matte")
                  }
                  value={value[key]}
                  onChange={(e) =>
                    setEdit({
                      ...draft,
                      value: { ...value, [key]: e.currentTarget.valueAsNumber },
                    })
                  }
                />
                {angle ? value[key] + "°" : Math.round(100 * value[key]) + "%"}
              </label>
            );
          })}
          {error && <em>{error}</em>}
          <button className="primary" onClick={submit}>
            保存工艺
          </button>
        </Actions>
      )}
    </>
  );
  return { canvas, controls };
}
