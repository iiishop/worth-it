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
  sources: OcrLine[];
  guidance: boolean;
}

// OCR boundaries can fall inside a field or between two fields. Use
// the same segmentation for spaces inside a box and for neighbouring boxes.
// Each fragment retains its original mask, including after a split.
interface Grammar {
  head: RegExp;
  startsField: (text: string) => boolean;
  action: (text: string) => boolean;
  ownsValue: (key: string, value: string) => boolean;
}
function label(text: string, head: RegExp) {
  return (text.match(head) ?? text.match(/^[^:\d]{1,16}:/))?.[0];
}
// Compare horizontal whitespace to local type size. Only siblings on a
// single baseline may form a title, never cells in another column or row.
function neighbours(left: OcrLine, right: OcrLine) {
  const gap = right.box.x - left.box.x - left.box.width;
  return gap <= Math.min(left.box.height, right.box.height);
}

// A footer can contain multiple controls and real settlement fields.
// Only compact a continuous title, preserving the other cells for KV parsing.
function* segments(row: OcrLine[], grammar: Grammar, footerRow: boolean) {
  let start = 0;
  if (footerRow) {
    for (let i = 0; i < row.length;) {
      const first = i++;
      while (
        i < row.length &&
        neighbours(row[i - 1], row[i]) &&
        !label(row[i].text, grammar.head)
      )
        i++;
      const cells = row.slice(first, i);
      const text = cells
        .map((c) => c.text)
        .join("")
        .replace(/\s/g, "");
      if (label(text, grammar.head) || !grammar.action(text)) continue;
      if (start < first) yield* splitFields(row.slice(start, first), grammar);
      yield { cells, text };
      start = i;
    }
  }
  if (start < row.length) yield* splitFields(row.slice(start), grammar);
}

function* splitFields(row: OcrLine[], grammar: Grammar) {
  let cells: OcrLine[] = [];
  let text = "";
  for (const cell of row) {
    for (const token of cell.text.split(/\s+/)) {
      if (text) {
        const pending = label(text, grammar.head);
        const open = pending === text;
        const value = open && grammar.ownsValue(text, token);
        const last = cells[cells.length - 1];
        const title =
          !pending &&
          last !== cell &&
          neighbours(last, cell) &&
          grammar.action(token);
        if (
          !value &&
          !title &&
          (grammar.action(token) ||
            grammar.action(text) ||
            (!open &&
              (grammar.startsField(token) ||
                label(token, grammar.head) ||
                (pending && !neighbours(last, cell)))))
        ) {
          yield { cells, text };
          cells = [];
          text = "";
        }
      }
      if (cells.at(-1) !== cell) cells.push(cell);
      else text += " ";
      text += token;
    }
  }
  yield { cells, text };
}

// Some OCR bridges emit one evenly spaced box per line. A repeated
// pitch in a single column distinguishes wide leading from a section gap.
export function regularColumn(rows: OcrLine[]) {
  if (rows.length < 4) return false;
  const first = rows[0].box;
  const pitch = rows[1].box.y - first.y;
  return (
    pitch > 0 &&
    rows.every(({ box }, i) => {
      const tolerance = Math.min(box.height, first.height);
      return (
        pitch <= 4 * tolerance + Number.EPSILON &&
        Math.abs(box.x - first.x) < tolerance &&
        Math.abs(box.y - first.y - i * pitch) < tolerance / 2
      );
    })
  );
}

// Text-only rows have zero height and preserve adjacency by input order.
// A section gap ends an empty label's claim on the following baseline.
export function follows(
  field: Pick<Field, "sources">,
  next: Pick<Field, "sources">,
) {
  const a = field.sources[field.sources.length - 1].box;
  const b = next.sources[0].box;
  const height = Math.max(a.height, b.height);
  return height === 0 || b.y - a.y - a.height <= 2 * height;
}

// A key may bind a distant value. Once bound, continuation belongs to
// the value column, using the most recent source (also for inline KVs).
export function continuesValue(
  field: Pick<Field, "sources">,
  next: Pick<Field, "sources">,
) {
  const a = field.sources[field.sources.length - 1];
  const b = next.sources[0];
  return follows(field, next) && neighbours(a, b) && neighbours(b, a);
}

export function bindValue(
  field: Field,
  value: string,
  sources: OcrLine[],
  masked: boolean,
) {
  field.value += value;
  field.sources.push(...sources);
  field.masked ||= masked;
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
  const aligned = regularColumn(rows);
  const bands = baselines(rows);
  // A footer is a detached cluster. Compare spacing with the observed
  // line pitch, so sparse forms do not lose their final merchant/status.
  const gaps = bands
    .slice(1)
    .map((b, i) => b[0].box.y - bands[i][0].box.y)
    .sort((a, b) => a - b);
  const pitch = gaps[Math.floor(gaps.length / 2)];
  for (const baseline of bands) {
    const top = baseline[0].box;
    const footerRow =
      top.height > 0 &&
      detail &&
      !aligned &&
      (fields.at(-1)?.zone === "footer" ||
        (!!previous &&
          top.y - previous.box.y > 2 * Math.max(pitch, top.height)));
    for (const { cells, text } of segments(
      baseline,
      grammar,
      footerRow && !label(baseline[0].text, grammar.head),
    )) {
      const [left, right] = cells;
      const masked = cells.some((line) => blocked.has(line));
      const last = fields.at(-1);
      const match = label(text, grammar.head);
      const title = !match && grammar.action(text);
      const pair =
        right &&
        !title &&
        right.box.x >= left.box.x + left.box.width - left.box.height / 2;
      const gap = previous
        ? left.box.y - previous.box.y - previous.box.height
        : 0;
      previous = left;
      const footer = !match && !pair && footerRow;
      if (
        last &&
        !footer &&
        !match &&
        !right &&
        column &&
        !/\d$/.test(last.value) &&
        gap < 1.25 * left.box.height &&
        Math.abs(left.box.x - column.box.x) < 2 * left.box.height &&
        !grammar.startsField(text)
      ) {
        bindValue(last, text, cells, masked);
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
        sources: cells,
        guidance:
          title && (footer || (right !== undefined && neighbours(left, right))),
      });
    }
  }
  return fields;
}

// Call only for consecutive cells. A sibling on the same baseline can
// occupy the far edge of the page. Vertical continuation must overlap.
export function linked(a: OcrLine, b: OcrLine) {
  return (
    sameBaseline(a, b) ||
    continuesValue({ sources: [a] }, { sources: [b] }) ||
    (Math.abs(a.box.x - b.box.x) < Math.max(a.box.height, b.box.height) &&
      b.box.y - a.box.y <=
        4 * Math.max(a.box.height, b.box.height) + Number.EPSILON)
  );
}
