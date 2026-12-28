import { SessionFile } from "../components/PrivateSurface";
import { useLayoutEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { ScanLine, PenLine } from "lucide-react";
import { Choice, Money } from "../components/Parts";
import { Unit } from "../components/Exchange";
import { type HoldingRecord } from "../domain/holdings";
import { decimal } from "../domain/currency";
import {
  uprightSource,
  normalizeOcr,
  ocrInput,
  scanFailure,
} from "../services/photo";
import { recognizeText } from "../services/nativeScreenshot";
import { SourceFields } from "./Scanner";
import {
  parseHoldingScreenshot,
  type HoldingCandidate,
} from "../services/holdingScreenshotParser";
import { pulse } from "../services/haptics";
import {
  unit,
  markets,
  draft,
  preview,
  endDate,
  savePosition,
  PositionError,
  inputError,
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
  const [fromScan, source] = useState<{
    url: string;
    rows: Map<string, HoldingCandidate>;
  }>();
  const [error, warn] = useState(""),
    [scanning, scan] = useState(false),
    [busy, lock] = useState(false);
  const [failures, report] = useState(new Map<string, Error>());
  const [savedCount, setSavedCount] = useState(0);
  const focusError = useRef(false);
  const group = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!focusError.current || busy) return;
    focusError.current = false;
    const target = group.current?.querySelector<HTMLElement>(
      '[aria-invalid="true"], [role="alert"][tabindex]',
    );
    target?.focus({ preventScroll: true });
    (target?.closest(".positionField") ?? target)?.scrollIntoView({
      block: "center",
      behavior: "instant",
    });
  }, [busy, failures]);
  const active = useRef<AbortController | null>(null);
  const file = useRef<HTMLInputElement>(null),
    job = useRef(0);
  useLayoutEffect(
    () => () => {
      active.current?.abort();
      job.current++;
    },
    [],
  );
  async function read(image: File) {
    active.current?.abort();
    const task = new AbortController();
    active.current = task;
    const ticket = ++job.current;
    scan(true);
    warn("");
    try {
      const dataUrl = await ocrInput(image, task.signal);
      if (ticket !== job.current) return;
      const result = await recognizeText({ dataUrl }, undefined, task.signal);
      if (ticket !== job.current) return;
      if (!result) throw { code: "OCR_BRIDGE" };
      const url = await uprightSource(dataUrl, result);
      if (ticket !== job.current) return;
      const clues = parseHoldingScreenshot(normalizeOcr(result));
      if (!clues?.length)
        return warn("未读到持仓，请在 Android 上换图或手动填写");
      const next = clues.map((c) => draft(undefined, c));
      source({
        url,
        rows: new Map(next.map((d, i) => [d.id, clues[i]])),
      });
      set(next);
      pulse();
    } catch (error) {
      if (ticket === job.current) warn(scanFailure(error));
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
    const failed = new Map<string, Error>();
    for (const d of rows) {
      if (!d.selected) continue;
      try {
        await savePosition(d, old, remove);
        saved.add(d.id);
      } catch (e) {
        failed.set(
          d.id,
          e instanceof Error &&
            !e.name.includes("Zod") &&
            /^[\u4e00-\u9fff]/.test(e.message)
            ? e
            : Error("未保存，请核对金额后重试"),
        );
      }
      if (ticket !== job.current) return;
    }
    if (!failed.size) {
      saving.current = false;
      pulse("Success");
      done(
        remove
          ? "已删除持仓"
          : manual
            ? "已保存收盘价"
            : "已保存 " + (savedCount + saved.size) + " 项持仓",
      );
      return;
    }
    set(rows.filter((d) => !saved.has(d.id)));
    setSavedCount(savedCount + saved.size);
    focusError.current = true;
    report(failed);
    pulse("Warning");
    saving.current = false;
    lock(false);
  }
  const review = fromScan;
  const selectedCount = rows.filter((d) => d.selected).length;
  return (
    <>
      {!rows.length && (
        <>
          <small>
            只在本机识别，不上传截图。仅提取持仓线索，核对后才保存。
          </small>
          <SessionFile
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
                active.current?.abort();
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
              active.current?.abort();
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
      {savedCount > 0 && <small role="status">已保存 {savedCount} 项</small>}
      {!!rows.length && (
        <div ref={group}>
          {rows.map((d, i) => {
            const clue = fromScan?.rows.get(d.id);
            const failure = failures.get(d.id);
            const issue =
              failure instanceof PositionError &&
              (!manual || failure.field === "price" || failure.field === "date")
                ? failure
                : undefined;
            const fieldError = (field: PositionError["field"]) =>
              issue?.field === field && (
                <em id={d.id + "-error"} role="alert">
                  {issue.message}
                </em>
              );
            const validation = (field: PositionError["field"]) =>
              issue?.field === field
                ? ({
                    "aria-invalid": true,
                    "aria-describedby": d.id + "-error",
                  } as const)
                : {};

            const patch = (value: Partial<Draft>) => {
              set((all) =>
                all.map((r) => (r.id === d.id ? { ...r, ...value } : r)),
              );
              if (failure) {
                const next = new Map(failures);
                const remaining =
                  value.selected === false
                    ? undefined
                    : issue
                      ? inputError({ ...d, ...value }, old)
                      : failure;
                if (remaining) next.set(d.id, remaining);
                else next.delete(d.id);
                report(next);
              }
            };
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
                    {!decimal.safeParse(d.shares).success && "· 待补份额 "}
                    {d.avgCost ? "" : "· 缺成本，不计算盈亏"}
                  </label>
                )}
                {clue && fromScan && (
                  <div>
                    {clue.marketValue && (
                      <small>
                        原图市值 · {clue.currency} {clue.marketValue}
                      </small>
                    )}
                    {clue.reviewNotes?.map((note) => (
                      <small key={note}>
                        {note === "请核对持仓数量" &&
                        !clue.shares &&
                        decimal.safeParse(d.shares).success &&
                        Number(d.shares) > 0
                          ? "份额已手填"
                          : note}
                      </small>
                    ))}
                    <SourceFields
                      url={fromScan.url}
                      boxes={clue.sourceBoxes}
                      label={"核对第 " + (i + 1) + " 行来源"}
                    />
                  </div>
                )}
                {failure && !issue && (
                  <em role="alert" tabIndex={-1}>
                    {d.symbol || "当前持仓"} · {failure.message}
                  </em>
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
                        <div className="positionField">
                          <label>
                            代码
                            <input
                              {...validation("symbol")}
                              value={d.symbol}
                              onChange={(e) =>
                                patch({ symbol: e.target.value })
                              }
                            />
                          </label>
                          {fieldError("symbol")}
                        </div>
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
                        <div className="positionField">
                          <label>
                            份额
                            <input
                              inputMode="decimal"
                              {...validation("shares")}
                              value={d.shares}
                              onChange={(e) =>
                                patch({ shares: e.target.value })
                              }
                            />
                          </label>
                          {fieldError("shares")}
                        </div>
                        <div className="positionField">
                          <label>
                            平均成本单价 · 每股 / 每份
                            <input
                              inputMode="decimal"
                              placeholder="选填，留空不计算盈亏"
                              {...validation("avgCost")}
                              value={d.avgCost}
                              onChange={(e) =>
                                patch({ avgCost: e.target.value })
                              }
                            />
                          </label>
                          {fieldError("avgCost")}
                        </div>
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
                        <div className="positionField">
                          <label>
                            收盘价{!manual && " · 选填"}
                            <input
                              inputMode="decimal"
                              {...validation("price")}
                              value={d.price}
                              onChange={(e) => patch({ price: e.target.value })}
                            />
                          </label>
                          {fieldError("price")}
                        </div>
                        <div className="positionField">
                          <label>
                            交易日
                            <input
                              type="date"
                              required={manual || !!d.price}
                              max={endDate(d.market)}
                              {...validation("date")}
                              value={d.date}
                              onChange={(e) => patch({ date: e.target.value })}
                            />
                          </label>
                          {fieldError("date")}
                        </div>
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
        </div>
      )}
      {error && <em role="alert">{error}</em>}
      {!!rows.length && (
        <button
          className="primary"
          disabled={busy || !selectedCount}
          onClick={save}
        >
          {remove
            ? "确认删除"
            : manual
              ? "保存收盘价"
              : review
                ? selectedCount
                  ? "确认保存 " + selectedCount + " 项"
                  : "请先勾选持仓"
                : "保存持仓"}
        </button>
      )}
    </>
  );
}
