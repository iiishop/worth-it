import { useLayoutEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { ScanLine, PenLine } from "lucide-react";
import { Choice, Money } from "../components/Parts";
import { Unit } from "../components/Exchange";
import { type HoldingRecord } from "../domain/holdings";
import { compress } from "../services/photo";
import { recognizeText } from "../services/nativeScreenshot";
import { parseHoldingScreenshot } from "../services/holdingScreenshotParser";
import { pulse } from "../services/haptics";
import {
  unit,
  markets,
  draft,
  preview,
  endDate,
  savePosition,
  type Draft,
} from "./position";
import { useQuiet, controlSpring } from "../theme/motion";

export function PositionForm({
  old,
  mode,
  done,
  saving,
}: {
  saving: React.RefObject<boolean>;
  old?: HoldingRecord;
  mode: string;
  done: (message: string) => void;
}) {
  const manual = mode === "手动改收盘价",
    remove = mode === "删除持仓";
  const quiet = useQuiet();
  const [rows, set] = useState<Draft[]>(() =>
    old || mode === "手动填写" ? [draft(old)] : [],
  );
  const [fromScan, source] = useState(false);
  const [error, warn] = useState(""),
    [scanning, scan] = useState(false),
    [busy, lock] = useState(false);
  const file = useRef<HTMLInputElement>(null),
    job = useRef(0);
  useLayoutEffect(
    () => () => {
      job.current++;
    },
    [],
  );
  async function read(image: File) {
    const ticket = ++job.current;
    scan(true);
    warn("");
    try {
      const dataUrl = await compress(image);
      if (ticket !== job.current) return;
      const result = await recognizeText({ dataUrl });
      if (ticket !== job.current) return;
      const clues = result && parseHoldingScreenshot(result);
      if (!clues?.length) throw Error();
      source(true);
      set(clues.map((c) => draft(undefined, c)));
      pulse();
    } catch {
      if (ticket === job.current)
        warn("未读到持仓，请在 Android 上换图或手动填写");
    } finally {
      if (ticket === job.current) scan(false);
    }
  }
  async function save() {
    if (saving.current) return;
    saving.current = true;
    lock(true);
    pulse("Medium");
    const ticket = job.current;
    const saved = new Set<string>();
    const failures: string[] = [];
    for (const d of rows) {
      if (!d.selected) continue;
      try {
        await savePosition(d, old, remove);
        saved.add(d.id);
      } catch (e) {
        failures.push(
          (d.symbol || "当前持仓") +
            " · " +
            (e instanceof Error &&
            !e.name.includes("Zod") &&
            /^[\u4e00-\u9fff]/.test(e.message)
              ? e.message
              : "未保存，请核对金额后重试"),
        );
      }
      if (ticket !== job.current) return;
    }
    if (!failures.length) {
      saving.current = false;
      pulse("Success");
      done(
        remove
          ? "已删除持仓"
          : manual
            ? "已保存收盘价"
            : "已保存 " + saved.size + " 项持仓",
      );
      return;
    }
    set(rows.filter((d) => !saved.has(d.id)));
    warn(
      (saved.size ? "已保存 " + saved.size + " 项 · " : "") +
        failures.join("；"),
    );
    pulse("Warning");
    saving.current = false;
    lock(false);
  }
  const review = fromScan;
  return (
    <>
      {!rows.length && (
        <>
          <small>
            只在本机识别，不上传截图。仅提取持仓线索，核对后才保存。
          </small>
          <input
            hidden
            ref={file}
            type="file"
            accept="image/*"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void read(f);
            }}
          />
          {scanning ? (
            <button
              className="soft assetScan"
              onClick={() => {
                job.current++;
                scan(false);
                pulse();
              }}
            >
              本机识别中 · 停止
            </button>
          ) : (
            <button
              className="primary"
              onClick={() => {
                pulse();
                file.current?.click();
              }}
            >
              <ScanLine />
              {error ? "换图" : "选择持仓截图"}
            </button>
          )}
          <button
            className="soft"
            onClick={() => {
              pulse();
              job.current++;
              scan(false);
              warn("");
              set([draft()]);
            }}
          >
            <PenLine />
            手动填写
          </button>
        </>
      )}
      {rows.map((d, i) => {
        const patch = (value: Partial<Draft>) =>
          set((all) =>
            all.map((r) => (r.id === d.id ? { ...r, ...value } : r)),
          );
        const changed =
          old &&
          (old.market !== d.market ||
            old.symbol !== d.symbol.trim().toUpperCase() ||
            old.currency !== d.currency);
        return (
          <motion.fieldset
            key={d.id}
            className="stack"
            disabled={busy}
            initial={quiet ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ ...controlSpring, delay: Math.min(i, 5) * 0.038 }}
          >
            {review && (
              <label className="row">
                <input
                  type="checkbox"
                  checked={d.selected}
                  onChange={(e) => {
                    pulse();
                    patch({ selected: e.target.checked });
                  }}
                />
                核对 {i + 1} · {d.symbol}{" "}
                {d.avgCost ? "" : "· 缺成本，不计算盈亏"}
              </label>
            )}
            {old && (manual || remove) && (
              <p>
                {old.name} · {old.symbol} · {old.shares} 份<br />
                {old.currency} {old.latestClose ?? "待补价"}{" "}
                {old.latestCloseDate}
              </p>
            )}
            {remove ? (
              <p>删除后无法撤销，历史快照保留。</p>
            ) : (
              <>
                {!manual && (
                  <>
                    <Choice
                      label="市场"
                      value={d.market}
                      options={Object.entries(markets).map(([m, label]) => [
                        m,
                        label,
                      ])}
                      select={(v) => {
                        const market = v as Draft["market"];
                        patch({ market, currency: unit(market) });
                      }}
                    />
                    <label>
                      代码
                      <input
                        value={d.symbol}
                        onChange={(e) => patch({ symbol: e.target.value })}
                      />
                    </label>
                    <label>
                      名称
                      <input
                        placeholder="留空使用代码"
                        value={d.name}
                        onChange={(e) => patch({ name: e.target.value })}
                      />
                    </label>
                    <Unit
                      full
                      label="计价币种"
                      currency={d.currency}
                      select={(currency) => patch({ currency })}
                    />
                    <label>
                      份额
                      <input
                        inputMode="decimal"
                        value={d.shares}
                        onChange={(e) => patch({ shares: e.target.value })}
                      />
                    </label>
                    <label>
                      平均成本单价 · 每股 / 每份
                      <input
                        inputMode="decimal"
                        placeholder="选填，留空不计算盈亏"
                        value={d.avgCost}
                        onChange={(e) => patch({ avgCost: e.target.value })}
                      />
                    </label>
                    {d.avgCost && (
                      <small>
                        总成本{" "}
                        <Money
                          currency={d.currency}
                          value={preview(d.avgCost, d)}
                        />
                      </small>
                    )}
                    {changed && (
                      <em>修改市场、代码或币种将清空原报价，请核对成本</em>
                    )}
                  </>
                )}
                {(!old || manual) && (
                  <>
                    <label>
                      收盘价{!manual && " · 选填"}
                      <input
                        inputMode="decimal"
                        value={d.price}
                        onChange={(e) => patch({ price: e.target.value })}
                      />
                    </label>
                    <label>
                      交易日
                      <input
                        type="date"
                        required={manual || !!d.price}
                        max={endDate(d.market)}
                        value={d.date}
                        onChange={(e) => patch({ date: e.target.value })}
                      />
                    </label>
                    {d.price && (
                      <small>
                        {!d.date && "请填写已结束的交易日 · "}
                        新市值{" "}
                        <Money
                          currency={d.currency}
                          value={preview(d.price, d)}
                        />
                      </small>
                    )}
                  </>
                )}
                {!manual && (
                  <label>
                    备注
                    <input
                      value={d.note}
                      onChange={(e) => patch({ note: e.target.value })}
                    />
                  </label>
                )}
              </>
            )}
          </motion.fieldset>
        );
      })}
      {error && <em role="alert">{error}</em>}
      {!!rows.length && (
        <button
          className="primary"
          disabled={busy || !rows.some((d) => d.selected)}
          onClick={save}
        >
          {remove
            ? "确认删除"
            : manual
              ? "保存收盘价"
              : review
                ? "确认保存所选"
                : "保存持仓"}
        </button>
      )}
    </>
  );
}
