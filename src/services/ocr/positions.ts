import type { OcrLine } from "../orderScreenshotTypes";
import { isPrivateOrderText } from "../orderScreenshotPrivacy";

// Header words describe measures, never an instrument. Repeated columns of
// the same measure are ambiguous (available shares are a different measure).
type Role = "symbol" | "name" | "shares" | "cost" | "value" | "quote" | "other";
type Column = {
  role: Role;
  x: number;
  width: number;
  level: number;
  text: string;
};
export interface Band {
  cells: OcrLine[];
  line: string;
  excluded: boolean;
  height: number;
}
const grammar: [Role, RegExp][] = [
  ["symbol", /^(?:证券|股票|基金|标的)?(?:代码|代号|symbol|ticker)/i],
  ["name", /^(?:证券|股票|基金|标的)?(?:名称|简称|名字|name)/i],
  [
    "other",
    /^(?:可用|可卖|冻结|可取)(?:数量|股数|份额)?|^(?:累计|持仓|当日|今日|浮动)?(?:盈亏|收益)(?:率|额)?|^总成本/,
  ],
  [
    "shares",
    /^(?:当前|目前)?(?:(?:持仓|持有|持股)(?:数?量|股数|数|份额)?|数量|股数|份额|shares|qty)/i,
  ],
  ["cost", /^(?:(?:每股|每份|持仓|单位|平均)?成本(?:均价|价)?|均价|cost)/i],
  ["value", /^(?:(?:持有|持仓|参考|当前|总)?市值|市场价值|marketvalue)/i],
  ["quote", /^(?:现价|最新价|当前价|单位净值|净值|price)/i],
];
function measure(text: string) {
  return grammar
    .flatMap(([role, re]) => {
      const word = text.match(re)?.[0];
      return word ? [{ role, text: word }] : [];
    })
    .sort((a, b) => b.text.length - a.text.length)[0];
}

// A single key/value per line can use the same column schema as a
// transposed grid. A line with multiple measures belongs to the card reader.
export function cardProperties(body: string[], symbol: string) {
  const values = new Map<Role, string>([["symbol", symbol]]);
  for (const line of body.map((t) => t.trim()).filter(Boolean)) {
    const key = measure(line);
    if (!key || key.role === "other" || values.has(key.role)) return;
    const value = line
      .slice(key.text.length)
      .replace(/^[:\s]*/, "")
      .replace(/\s+(股|份)$/, "$1");
    if (
      !value ||
      value
        .split(/\s+/)
        .slice(1)
        .some((t) => measure(t))
    )
      return;
    if (key.role === "name" && !/^(?:证券|基金|股票)/.test(key.text)) return;
    values.set(key.role, value);
  }
  if (values.has("name") && values.size > 2) return values;
}

// Recover a damaged measure label only inside header parsing. Compare
// whole labels, require a unique role at edit distance one, and never
// correct the contents of a data cell (including an issuer's name).
const measures: Partial<Record<Role, string[]>> = {
  shares: ["持仓数量", "持有数量", "持有份额", "持仓份额"],
  cost: ["成本价", "单位成本", "平均成本", "成本均价"],
  quote: ["最新价", "单位净值"],
  value: ["持有市值", "参考市值"],
};
function tokenize(text: string) {
  const parts: { role: Role; text: string }[] = [];
  for (let i = 0; i < text.length;) {
    const best = measure(text.slice(i));
    if (best) {
      parts.push(best);
      i += best.text.length;
      continue;
    }
    const previous = parts.at(-1);
    const start = i - (previous?.text.length ?? 0);
    const choices = Object.entries(measures).flatMap(([role, words]) =>
      words.flatMap((word) => {
        const index =
          previous && role === previous.role && word.startsWith(previous.text)
            ? start
            : i;
        const token = text.slice(index, index + word.length);
        if (token.length !== word.length || !/^[\p{Script=Han}]+$/u.test(token))
          return [];
        if ([...token].filter((c, k) => c !== word[k]).length !== 1) return [];
        return [{ role: role as Role, text: token, index }];
      }),
    );
    const unique = new Set(choices.map((c) => c.role + c.index + c.text));
    if (unique.size !== 1) return [];
    const match = choices[0];
    if (match.index < i) parts.pop();
    parts.push(match);
    i = match.index + match.text.length;
  }
  return parts;
}
function columns(cells: OcrLine[], level: number, retainUnknown = false) {
  return cells.flatMap<Column>(({ text, box }) => {
    const labels = text
      .normalize("NFKC")
      .replace(/\s|\([^()]*\)/g, "")
      .split(/[\/|\n]/);
    return labels.flatMap((label, index) => {
      const parts = tokenize(label);
      if (!parts.length && retainUnknown)
        return [
          {
            role: "other" as const,
            text: label,
            level: level + index,
            x: box.x,
            width: box.width,
          },
        ];
      return parts.map((p, j) => ({
        ...p,
        level: level + index,
        x: box.x + (j * box.width) / parts.length,
        width: box.width / parts.length,
      }));
    });
  });
}
function valid(cols: Column[]) {
  const roles = cols.map((c) => c.role).filter((r) => r !== "other");
  return (
    roles.includes("symbol") &&
    roles.some((r) => ["shares", "cost", "value"].includes(r)) &&
    roles.length === new Set(roles).size
  );
}
function tokens(cells: OcrLine[]) {
  return cells.flatMap((c) =>
    c.text
      .normalize("NFKC")
      .trim()
      .split(/\s+/)
      .map((text) => ({ text, box: c.box })),
  );
}
// With left-, centre- or right-aligned columns, a value should share
// an edge or centre with its header. Ties leave the cell unassigned.
function nearest<T extends { x: number; width: number }>(
  columns: T[],
  box: OcrLine["box"],
) {
  const ranked = columns
    .map((c) => ({
      c,
      distance: Math.min(
        ...[0, 0.5, 1].map((k) =>
          Math.abs(c.x - box.x + k * (c.width - box.width)),
        ),
      ),
    }))
    .sort((a, b) => a.distance - b.distance);
  if (ranked[0].distance === ranked[1]?.distance) return;
  return ranked[0].c;
}

function mapCells(cols: Column[], cells: OcrLine[]) {
  const values =
    cells.length === cols.length ||
    (cells.length > 1 && cols.at(-1)!.x >= cells[1].box.x)
      ? cells.map((c) => ({ ...c, text: c.text.normalize("NFKC").trim() }))
      : tokens(cells);
  const map = new Map<Role, string>();
  if (
    !cols.length ||
    !values.length ||
    values.some((c) => isPrivateOrderText(c.text))
  )
    return;
  // Use geometry when both axes are observable. With only one joined
  // box, ordinal binding is safe only for a complete, delimited record.
  if (
    new Set(cols.map((c) => c.x)).size === 1 ||
    cells.length === 1 ||
    values.length !== cells.length ||
    cols.some((c) => c.width === 0) ||
    (cols.length > 1 && cols.at(-1)!.x + cols.at(-1)!.width <= cells[1]?.box.x)
  ) {
    if (values.length !== cols.length) {
      // Without observable gaps only the leading identity pair survives.
      const prefix = cols.slice(0, 2);
      if (
        values.length >= 2 &&
        prefix.some((c) => c.role === "name") &&
        prefix.some((c) => c.role === "symbol")
      ) {
        for (const [i, col] of prefix.entries())
          map.set(col.role, values[i].text);
        return map;
      }
      return;
    }
    if (
      values.some(
        (v, i) =>
          !["name", "symbol"].includes(cols[i].role) && /^\p{L}$/u.test(v.text),
      )
    )
      return;
    values.forEach((v, i) => map.set(cols[i].role, v.text));
  } else {
    const occupied = new Set<Column>();
    for (const { text, box } of values) {
      const col = nearest(cols, box);
      if (!col || col.role === "other") continue;
      if (occupied.has(col)) {
        // A split issuer name may occupy several boxes in one column.
        // Ambiguous measures invalidate that cell only.
        const prior = map.get(col.role);
        if (col.role === "name" && prior) map.set(col.role, prior + " " + text);
        else map.delete(col.role);
        continue;
      }
      occupied.add(col);
      map.set(col.role, text);
    }
  }
  return map;
}
export interface RecordCells {
  values: Map<Role, string>;
  fund: boolean;
  cells: OcrLine[];
}
export function readGrid(
  rows: Band[],
  start: number,
  stop: (row: Band) => boolean,
) {
  const first = rows[start];
  const raw = columns(first.cells, 0);
  if (!raw.length) return;
  const records: RecordCells[] = [];
  let end = start;
  // Vertical labels, one instrument per value column. Never bridge a
  // section heading, masked label or gap in a transposed table.
  const vertical: Column[] = [];
  const matrix: OcrLine[][] = [];
  for (let i = start; i < rows.length; i++) {
    const row = rows[i];
    if (stop(row) || row.excluded || !row.cells.length) break;
    const cells =
      row.cells.length > 1
        ? [...row.cells]
        : row.line
            .trim()
            .split(/[:\s]+/)
            .map((text) => ({ text, box: row.cells[0].box }));
    if (
      cells.length === 3 &&
      ["value", "cost", "quote"].includes(measure(cells[0].text)?.role ?? "") &&
      /^[A-Z]{3}$/.test(cells[1].text) &&
      /^\d/.test(cells[2].text)
    ) {
      cells.splice(1, 2, {
        text: cells[1].text + cells[2].text,
        box: cells[1].box,
      });
    }
    const key = columns(
      cells.slice(0, 1),
      0,
      vertical.length > 0 &&
        cells.length === matrix[0]?.length + 1 &&
        /^\p{L}+$/u.test(cells[0].text),
    );
    if (
      key.length !== 1 ||
      cells.length < 2 ||
      columns(cells.slice(1), 0).length
    )
      break;
    vertical.push(key[0]);
    matrix.push(cells.slice(1));
  }
  if (valid(vertical)) {
    const symbols = matrix[vertical.findIndex((c) => c.role === "symbol")];
    const anchors = symbols.map((cell) => cell.box);
    const positioned = new Set(anchors.map((b) => b.x)).size === symbols.length;
    for (const [j, symbol] of symbols.entries()) {
      const cells: OcrLine[] = [];
      const values = new Map<Role, string>();
      for (const [i, band] of matrix.entries()) {
        const aligned = positioned
          ? band.filter((c) => nearest(anchors, c.box) === symbol.box)
          : [];
        // Fall back to ordinal ownership only for equal-length rows
        // where the original character boxes are unavailable.
        const cell = positioned
          ? aligned.length === 1
            ? aligned[0]
            : undefined
          : band.length === symbols.length
            ? band[j]
            : undefined;
        if (cell) {
          cells.push(cell);
          values.set(vertical[i].role, cell.text);
        }
      }
      if (cells.some((c) => isPrivateOrderText(c.text))) continue;
      records.push({
        values,
        fund: vertical.some((c) => c.text.includes("基金")),
        cells,
      });
    }
    return { records, end: start + matrix.length };
  }
  let cols = columns(first.cells, 0, true);
  end++;
  const second = rows[end];
  if (second && !stop(second)) {
    const children = columns(second.cells, 0);
    // In a grouped header, more specific leaf labels replace a parent
    // spanning their x interval. In a stacked header, each level owns a
    // separate data baseline. Distinguish them by the next body row.
    if (children.length) {
      const leaves = [
        ...cols.filter(
          (c) =>
            !children.some(
              (d) =>
                Math.abs(c.x - d.x) < Math.min(c.width, d.width) / 2 ||
                (d.x > c.x && d.x + d.width <= c.x + c.width),
            ),
        ),
        ...children,
      ].sort((a, b) => a.x - b.x);
      const body = rows[end + 1]?.cells ?? [];
      const stacked = [...cols, ...children.map((c) => ({ ...c, level: 1 }))];
      if (
        valid(leaves) &&
        (!valid(stacked) ||
          (body.length >= leaves.length &&
            leaves.length > Math.max(cols.length, children.length)))
      ) {
        cols = leaves;
        end++;
      } else if (valid(stacked)) {
        cols = stacked;
        end++;
      }
    }
  }
  if (!valid(cols)) return;
  const levels = Math.max(...cols.map((c) => c.level)) + 1;
  const fund = cols.some((c) => c.text.includes("基金"));
  while (end < rows.length) {
    const bands = rows.slice(end, end + levels);
    if (
      bands.length !== levels ||
      bands.some(
        (r) =>
          stop(r) ||
          columns(r.cells, 0).some(
            (c) => c.role === "symbol" || c.role === "name",
          ),
      )
    )
      break;
    const values = new Map<Role, string>();
    for (let l = 0; l < levels; l++) {
      const local = cols.filter((c) => c.level === l);
      const mapped = mapCells(local, bands[l].cells);
      if (!mapped) {
        values.clear();
        break;
      }
      for (const [k, v] of mapped) values.set(k, v);
    }
    if (values.has("symbol"))
      records.push({ values, fund, cells: bands.flatMap((r) => r.cells) });
    end += levels;
  }
  return { records, end };
}
