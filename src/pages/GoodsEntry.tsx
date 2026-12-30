import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { motion } from "motion/react";
import { ItemDaily } from "../components/Parts";
import type { cost } from "../domain/cost";
import { useQuiet } from "../theme/motion";
import "./goodsEntry.css";

function group(raw: string) {
  if (raw.length > 24) return raw;
  return raw.replace(/^\d+/, (integer) =>
    integer.replace(/\B(?=(\d{3})+$)/g, ","),
  );
}

// Map the caret through the ungrouped amount, including a trailing decimal.
function offset(text: string, count: number) {
  let i = 0;
  while (i < text.length && count > 0) if (text[i++] !== ",") count--;
  return i;
}
export function GoodsAmount({
  input,
  value,
  prefix,
  placeholder,
  disabled,
  change,
}: {
  input: RefObject<HTMLInputElement | null>;
  value: string;
  prefix: React.ReactNode;
  placeholder: string;
  disabled: boolean;
  change: (value: string) => void;
}) {
  const quiet = useQuiet();
  const [entry, setEntry] = useState({ index: -1, id: 0 });
  const caret = useRef<number | null>(null);
  const [composing, compose] = useState<string>();
  const text = composing ?? group(value);
  const native =
    quiet || composing !== undefined || text.length > 15 || entry.index < 0;
  useLayoutEffect(() => {
    if (caret.current === null) return;
    const pos = caret.current;
    input.current?.setSelectionRange(pos, pos);
    caret.current = null;
  });
  function update(el: HTMLInputElement, event?: InputEvent) {
    // Decimal keyboards can emit a comma. Only the newly typed character
    // is a decimal mark, the existing commas are visual group separators.
    const cursor = el.selectionStart ?? 0;
    const display =
      event?.data === "," && cursor > 0
        ? el.value.slice(0, cursor - 1) + "." + el.value.slice(cursor)
        : el.value;
    const before = display.slice(0, cursor);
    let pos = before.replaceAll(",", "").length;
    let raw = display.replaceAll(",", "");
    // Deleting just a separator would put it straight back.
    if (
      raw === value &&
      el.value.length < text.length &&
      event?.inputType?.startsWith("delete")
    ) {
      if (event.inputType === "deleteContentBackward") pos--;
      raw = raw.slice(0, pos) + raw.slice(pos + 1);
    }
    const end = offset(group(raw), pos);
    caret.current = end;
    setEntry((old) => ({
      index: !quiet && /^\d$/.test(event?.data ?? "") ? end - 1 : -1,
      id: old.id + 1,
    }));
    change(raw);
  }
  return (
    <div className="goodsNumber" data-empty={!text}>
      <span>{prefix}</span>
      <div
        style={{
          fontSize: Math.min(38, Math.max(16, 290 / Math.max(text.length, 1))),
        }}
      >
        <input
          id="paid"
          name="paid"
          ref={input}
          inputMode="decimal"
          value={text}
          disabled={disabled}
          data-native={native}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData("text").trim();
            if (
              pasted.includes(",") &&
              !/^\d{1,3}(,\d{3})+(\.\d*)?$/.test(pasted)
            ) {
              e.preventDefault();
              e.currentTarget.select();
            }
          }}
          placeholder={placeholder}
          onScroll={(e) => {
            if (e.currentTarget.scrollLeft)
              setEntry((old) => ({ ...old, index: -1 }));
          }}
          onCompositionStart={(e) => compose(e.currentTarget.value)}
          onCompositionEnd={(e) => {
            compose(undefined);
            update(e.currentTarget);
          }}
          onChange={(e) =>
            composing !== undefined
              ? compose(e.target.value)
              : update(e.target, e.nativeEvent as InputEvent)
          }
          onBlur={() => setEntry((old) => ({ ...old, index: -1 }))}
        />
        <span aria-hidden="true">
          {text
            ? native
              ? text
              : Array.from(text, (char, i) =>
                  i === entry.index && composing === undefined ? (
                    <motion.span
                      key={entry.id}
                      initial={{ y: 7, scale: 0.86, opacity: 0.5 }}
                      animate={{ y: 0, scale: 1, opacity: 1 }}
                      transition={{
                        type: "spring",
                        stiffness: 520,
                        damping: 38,
                      }}
                    >
                      {char}
                    </motion.span>
                  ) : (
                    char
                  ),
                )
            : placeholder}
        </span>
      </div>
    </div>
  );
}

export function GoodsEstimate({
  computed,
  previewDays,
}: {
  computed?: ReturnType<typeof cost>;
  previewDays?: number;
}) {
  const days = computed?.days ?? previewDays ?? 0;
  const n = computed ? Math.min(90, days) : 0;
  const points = Array.from({ length: n }, (_, i) => {
    const t = n === 1 ? 1 : i / (n - 1);
    const y = n === 1 || !computed?.net ? 20 : 35 - 29 / (1 + t * (days - 1));
    return [6 + 85 * t, computed && computed.net < 0 ? 41 - y : y];
  });
  const end = points.at(-1);
  return (
    <div className="goodsEstimate">
      <div>
        预计日均
        <small>
          {days ? "陪伴 " + days + " 天" : computed ? "待生效" : "—"}
        </small>
      </div>
      <svg viewBox="0 0 100 44" aria-hidden="true">
        <defs>
          <linearGradient id="goodsShade" x2="0" y2="1">
            <stop stopColor="currentColor" stopOpacity=".35" />
            <stop offset="1" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        {end && (
          <>
            {n > 1 && (
              <path
                fill="url(#goodsShade)"
                d={"M" + points.join(" L") + " V44 H6Z"}
              />
            )}
            <polyline
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              points={n === 1 ? "6,20 91,20" : points.join(" ")}
            />
            {n < 8 &&
              points.map(([x, y]) => (
                <circle key={x} cx={x} cy={y} r="2.5" fill="currentColor" />
              ))}
            <circle
              cx={91}
              cy={end[1]}
              r="9"
              fill="currentColor"
              opacity=".18"
            />
            <circle cx={91} cy={end[1]} r="4" fill="currentColor" />
          </>
        )}
      </svg>
      <div>{computed && days ? <ItemDaily {...computed} /> : "—/天"}</div>
    </div>
  );
}
