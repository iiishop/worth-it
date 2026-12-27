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

export function receiptLayout(
  rows: OcrLine[],
  blocked: ReadonlySet<OcrLine>,
  head: RegExp,
  startsField: (text: string) => boolean,
) {
  const fields: Field[] = [];
  let column: OcrLine | undefined;
  let previous: OcrLine | undefined;
  let detail = false;
  // The first two cells can be a label and its value. A further
  // independent action or fact on that baseline starts a new field.
  for (const baseline of baselines(rows)) {
    const boundary = baseline.findIndex(
      (cell, index) => index >= 2 && startsField(cell.text),
    );
    const group = boundary < 0 ? baseline : baseline.slice(0, boundary);
    const [left, right] = group;
    const masked = group.some((line) => blocked.has(line));
    const last = fields.at(-1);
    const text = left.text;
    const match = text.match(head) ?? text.match(/^[^:\d]{1,16}:/);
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
      !startsField(text)
    ) {
      last.value += text;
      last.masked ||= masked;
      continue;
    }
    column = pair ? right : undefined;
    const key = (match?.[0] ?? (pair ? text : "")).replace(/[:\s]+$/, "");
    const rest = text.slice(key.length).replace(/^[:\s]+/, "");
    const value = [rest, ...group.slice(1).map((r) => r.text)].join("").trim();
    if (key && (value || !/成功$/.test(key))) detail = true;
    fields.push({
      key,
      value,
      zone: footer ? "footer" : detail ? "detail" : "hero",
      masked,
    });
    for (const cell of baseline.slice(group.length)) {
      column = undefined;
      fields.push({
        key: "",
        value: cell.text,
        zone: "detail",
        masked: blocked.has(cell),
      });
    }
  }
  return fields;
}
