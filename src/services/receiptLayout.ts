import type { OcrLine } from "./orderScreenshotTypes";

export function sameBaseline(a: OcrLine, b: OcrLine) {
  const l = a.box,
    r = b.box;
  const overlap = Math.min(l.y + l.height, r.y + r.height) - Math.max(l.y, r.y);
  return overlap > 0 && overlap >= 0.4 * Math.min(l.height, r.height);
}

// Keep original lines for mask identity. Compare with a fixed baseline so
// that a tall fragment cannot bridge two rows of the value column.
export function baselines(lines: OcrLine[]) {
  const groups: OcrLine[][] = [];
  for (const line of [...lines].sort(
    (a, b) => a.box.y - b.box.y || a.box.x - b.box.x,
  )) {
    const group = groups.at(-1);
    if (group && sameBaseline(group[0], line)) group.push(line);
    else groups.push([line]);
  }
  return groups.map((group) => group.sort((a, b) => a.box.x - b.box.x));
}

export interface Field {
  key: string;
  value: string;
  zone: "hero" | "detail" | "footer";
  masked: boolean;
}

// OCR boundaries can fall inside a field or between two fields. Use
// the same segmentation for spaces inside a box and for neighbouring boxes.
// Each fragment retains its original mask, including after a split.
interface Grammar {
  head: RegExp;
  startsField: (text: string) => boolean;
  action: (text: string) => boolean;
}
function label(text: string, head: RegExp) {
  return (text.match(head) ?? text.match(/^[^:\d]{1,16}:/))?.[0];
}
function* segments(row: OcrLine[], { head, startsField, action }: Grammar) {
  let cells: OcrLine[] = [];
  let text = "";
  for (const cell of row) {
    for (const token of cell.text.split(/\s+/)) {
      const pending = label(text, head);
      const complete = text && pending !== text;
      if (
        text &&
        (action(token) ||
          action(text) ||
          (complete && (startsField(token) || head.test(token))))
      ) {
        yield { cells, text };
        cells = [];
        text = "";
      }
      if (cells.at(-1) !== cell) cells.push(cell);
      else text += " ";
      text += token;
    }
  }
  yield { cells, text };
}

export function receiptLayout(
  rows: OcrLine[],
  blocked: ReadonlySet<OcrLine>,
  grammar: Grammar,
) {
  const fields: Field[] = [];
  let column: OcrLine | undefined;
  let previous: OcrLine | undefined;
  let detail = false;
  for (const baseline of baselines(rows)) {
    for (const { cells, text } of segments(baseline, grammar)) {
      const [left, right] = cells;
      const masked = cells.some((line) => blocked.has(line));
      const last = fields.at(-1);
      const match = label(text, grammar.head);
      const pair = right && right.box.x >= left.box.x + left.box.width - 0.02;
      const gap = previous
        ? left.box.y - previous.box.y - previous.box.height
        : 0;
      previous = left;
      const footer =
        !match &&
        !right &&
        left.box.y > 0.78 &&
        (gap > 2 * left.box.height || last?.zone === "footer");
      if (
        last &&
        !footer &&
        !match &&
        !right &&
        column &&
        !/\d$/.test(last.value) &&
        gap < 1.25 * left.box.height &&
        Math.abs(left.box.x - column.box.x) < 0.055 &&
        !grammar.startsField(text)
      ) {
        last.value += text;
        last.masked ||= masked;
        continue;
      }
      column = pair ? right : undefined;
      const key = (match ?? (pair ? left.text : "")).replace(/[:\s]+$/, "");
      const value = text.slice(key.length).replace(/^[:\s]+/, "");
      if (key && (value || !/成功$/.test(key))) detail = true;
      fields.push({
        key,
        value,
        zone: footer ? "footer" : detail ? "detail" : "hero",
        masked,
      });
    }
  }
  return fields;
}
