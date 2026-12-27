import { isCurrencyMarker } from "../screenshotPrice";
import type { OcrLine } from "../orderScreenshotTypes";
export const identityLabel =
  /(?:开户|持有|投资|交易|所有|委托|申请|联系|收件|收货|受益)人|(?:客户|用户|账户|资金|实|姓|户|会员|投资者)(?:名|姓名|称|号|代码)/;
// An issuer name may contain a bank or a building. Use identity and
// contact evidence here, leaving address heuristics to the order reader.
export function privateHolding(text: string) {
  const compact = text.normalize("NFKC").replace(/[\s\p{Cf}]/gu, "");
  // Preserve separators between different numeric table columns.
  return (
    identityLabel.test(compact) ||
    /\d{11,}/.test(text.normalize("NFKC")) ||
    /^1\d{10}$/.test(compact.replace(/[.\p{Pd}()]/gu, "")) ||
    /[账帐]户|[账帐]号|姓名|持有人|户名|股东代码|银行卡|卡号|尾号|客户号|证件|身份证|收货|地址|电话|手机|联系|邮箱|@|\d{3}[*×•]+\d{2}/u.test(
      compact,
    )
  );
}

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
    /^(?:币种|可用|可卖|冻结|可取)(?:数量|股数|份额)?|^(?:累计|持仓|当日|今日|浮动)?(?:涨跌幅?|占比|操作|盈亏|收益)(?:率|额)?|^总成本/,
  ],
  [
    "shares",
    /^(?:当前|目前)?(?:(?:持仓|持有|持股)(?:数?量|股数|数|份额)?|数量|股数|份额|shares|qty)/i,
  ],
  [
    "cost",
    /^(?:(?:每股|每份|持仓|单位|平均|建仓|摊薄|参考)?成本(?:均价|价)?|买入价|(?:买入|持仓|开仓)?均价|cost)/i,
  ],
  ["value", /^(?:(?:持有|持仓|参考|当前|总)?市值|市场价值|marketvalue)/i],
  ["quote", /^(?:现价|最新价|当前价|单位净值|净值|price)/i],
];
export function startsMetric(text: string) {
  const key = measure(text);
  return key && key.role !== "symbol" && key.role !== "name";
}
function measure(text: string) {
  return grammar
    .flatMap(([role, re]) => {
      const word = text.match(re)?.[0];
      return word ? [{ role, text: word }] : [];
    })
    .sort((a, b) => b.text.length - a.text.length)[0];
}

// A mini-grid has a row of keys followed by a row of values. In
// contrast, independently labelled cells each own their entire suffix.
export function cardProperties(body: string[], symbol: string) {
  const values = new Map<Role, string>([["symbol", symbol]]);
  for (let i = 0; i < body.length; i++) {
    const line = body[i].normalize("NFKC").trim();
    if (!line) continue;
    const cells = line.split("\t").map((c) =>
      c
        .normalize("NFKC")
        .replace(/\([^()]*\)$/, "")
        .trim(),
    );
    const heads = cells.map((c) => measure(c));
    if (cells.length > 1 && heads.every((h, j) => h?.text === cells[j])) {
      const row = body[i + 1]?.split("\t");
      if (row?.length !== cells.length) return;
      for (const [j, h] of heads.entries()) {
        if (h.role === "other") continue;
        if (values.has(h.role)) return;
        values.set(h.role, row[j]);
      }
      i++;
      continue;
    }
    if (
      cells.length > 1 &&
      heads.every((h, j) => h && h.text.length < cells[j].length)
    ) {
      for (const [j, key] of heads.entries()) {
        if (key.role === "other") continue;
        const value = propertyValue(cells[j], key.text);
        if (
          !value ||
          values.has(key.role) ||
          key.role === "symbol" ||
          key.role === "name"
        )
          return;
        values.set(key.role, value);
      }
      continue;
    }
    const key = measure(line);
    if (key?.role === "other") continue;
    if (
      !key &&
      values.has("name") &&
      values.size === 2 &&
      /^\([\p{L}\d .-]+\)$/u.test(line)
    ) {
      values.set("name", values.get("name") + " " + line);
      continue;
    }
    if (!key || values.has(key.role)) return;
    const value = propertyValue(line, key.text);
    if (!value) return;
    if (key.role === "name" && !/^(?:证券|基金|股票)/.test(key.text)) return;
    values.set(key.role, value);
  }
  if (values.has("name") && values.size > 2) return values;
}

function propertyValue(line: string, label: string) {
  const value = line
    .slice(label.length)
    .replace(/^\s*\((?:元|股|份|[A-Z]{3})(?:\/[股份])?\)/, "")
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
  return value;
}

// Recover a damaged measure label only inside header parsing. Compare
// whole labels, require a unique role at edit distance one, and never
// correct the contents of a data cell (including an issuer's name).
const measures: Partial<Record<Role, string[]>> = {
  name: ["证券名称", "股票名称", "基金名称"],
  symbol: ["证券代码", "股票代码", "基金代码"],
  shares: ["持仓数量", "持有数量", "持有份额", "持仓份额"],
  cost: [
    "成本价",
    "单位成本",
    "平均成本",
    "成本均价",
    "持仓成本",
    "参考成本",
    "买入均价",
  ],
  quote: ["最新价", "单位净值"],
  value: ["持有市值", "参考市值", "持仓市值"],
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
        const index = previous && word.startsWith(previous.text) ? start : i;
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

// Columns covered by a merged box are an ordered interval. Bind only if
// token boundaries account for every column. Never split a digit run into
// two numeric measures by length, even if one of them looks like a code.
function unpack(span: Column[], text: string) {
  if (span.length < 2) return;
  const identity = span.findIndex((c) => c.role === "name");
  const code = span.findIndex((c) => c.role === "symbol");
  const words = text
    .replace(/\s*([|｜])\s*/g, " ")
    .replace(/([股份]|\d)(?=(?:[A-Z]{3}|\p{Sc})\s*\d)/gu, "$1 ")
    .replace(/(\d)\s+(股|份|元)(?=\s|$)/g, "$1$2")
    .replace(/(\p{Sc}|[A-Z]{3})\s+(?=\d)/gu, (s, k) =>
      code < 0 || isCurrencyMarker(k) ? k : s,
    )
    .split(/\s+/);
  if (identity >= 0 && code >= 0 && Math.abs(identity - code) === 1) {
    // A name may span many tokens. Locate the code from the outer
    // boundary of the identity pair, before coalescing name fragments.
    const index = code < identity ? code : words.length - (span.length - code);
    const match = words[index]?.match(
      code < identity ? /^(\d{5,6})(\p{L}.*)$/u : /^(.*[\p{L})])(\d{5,6})$/u,
    );
    if (match) words.splice(index, 1, match[1], match[2]);
  }
  if (words.length > span.length && identity >= 0) {
    const size = words.length - span.length + 1;
    words.splice(
      identity,
      size,
      words.slice(identity, identity + size).join(" "),
    );
  }
  if (words.length !== span.length) return;
  if (
    span.some(({ role }, i) => {
      const w = words[i];
      if (role === "name") return !/\p{L}/u.test(w);
      if (role === "symbol")
        return !/^(?:(?:SH|SZ|BJ|HK)[.:-]?)?\d{5,6}(?:[.:-][A-Z]{2})?$|^[A-Z]{1,6}(?:\.[A-Z]+)?$/.test(
          w,
        );
      return role !== "other" && !/[\d—-]/.test(w);
    })
  )
    return;
  return words;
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
    values.some((c) => privateHolding(c.text))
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
    const split = unpack(cols, values.map((v) => v.text).join(" "));
    if (split) {
      split.forEach((v, i) => map.set(cols[i].role, v));
      return map;
    }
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
    const fragments = new Map<Column, string[]>();
    for (const { text, box } of values) {
      const span = cols.filter(
        (c) =>
          c.x + c.width / 2 >= box.x && c.x + c.width / 2 <= box.x + box.width,
      );
      const split = unpack(span, text);
      if (split) {
        span.forEach((c, i) =>
          fragments.set(c, [...(fragments.get(c) ?? []), split[i]]),
        );
        continue;
      }
      const col = nearest(cols, box);
      if (!col || col.role === "other") continue;
      const words = fragments.get(col) ?? [];
      words.push(text);
      fragments.set(col, words);
    }
    for (const [col, words] of fragments) {
      // Several boxes can spell a single measure. A second numeric
      // fragment is ambiguous and must not be concatenated into a value.
      if (
        col.role === "symbol" &&
        words.length > 1 &&
        words.every((w) => /^\d+$/.test(w)) &&
        /^\d{5,6}$/.test(words.join(""))
      ) {
        map.set(col.role, words.join(""));
        continue;
      }
      if (
        words.length === 2 &&
        /^\d+$/.test(words[0]) &&
        /^\.\d+$/.test(words[1]) &&
        ["shares", "cost", "value", "quote"].includes(col.role)
      ) {
        map.set(col.role, words.join(""));
        continue;
      }
      if (col.role !== "name" && words.filter((t) => /\d/.test(t)).length > 1)
        continue;
      map.set(col.role, words.join(" "));
    }
  }
  return map;
}
// Each parent owns the interval between the neighbouring column
// midpoints. Children replace their parent, leaving independent identity
// columns and unknown leaf intervals in place. A stacked header instead
// has one data level per header band, with repeated horizontal centres.
function headerTree(rows: Band[], start: number, stop: (row: Band) => boolean) {
  let leaves = columns(rows[start].cells, 0, true);
  let end = start + 1;
  while (end < rows.length) {
    const row = rows[end];
    if (
      row.excluded ||
      stop(row) ||
      !columns(row.cells, 0).length ||
      /\d/.test(row.line)
    )
      break;
    const children = columns(row.cells, 0, true);
    const centre = (c: Column) => c.x + c.width / 2;
    const branches = leaves.map((c) => ({
      parent: c,
      children: [] as Column[],
    }));
    for (const child of children) {
      const x = centre(child);
      let i = 0;
      while (
        i + 1 < leaves.length &&
        x > (centre(leaves[i]) + centre(leaves[i + 1])) / 2
      )
        i++;
      branches[i].children.push(child);
    }
    // A category over a code denotes the display name only when the
    // column has a single code child in a stacked record.
    for (const { parent, children } of branches) {
      if (
        children.length === 1 &&
        children[0].role === "symbol" &&
        /^(?:证券|股票|基金|标的)$/.test(parent.text) &&
        !leaves.some((c) => c.role === "name")
      )
        parent.role = "name";
    }
    const merged = branches.flatMap((b) =>
      b.children.length ? b.children : [b.parent],
    );
    const stacked = [
      ...leaves,
      ...children.map((c) => ({ ...c, level: c.level + 1 })),
    ];
    const aligned = branches.every((b) => b.children.length <= 1);
    if (
      aligned &&
      valid(stacked) &&
      (leaves.length >= children.length ||
        !valid(merged) ||
        rows[end + 1]?.cells.length < merged.length)
    ) {
      leaves = stacked;
      end++;
      break;
    }
    if (valid(merged) || !valid(leaves)) leaves = merged;
    else break;
    end++;
  }
  return { cols: leaves, end };
}
export interface RecordCells {
  values: Map<Role, string>;
  fund: boolean;
  cells: OcrLine[];
}
// In a two-level table a single-level column can sit between the
// upper and lower baselines. Reattach it by its unique horizontal slot.
// Require a lower band in a stacked column, never consume a new record.
function dataBands(
  rows: Band[],
  start: number,
  levels: number,
  cols: Column[],
  stop: (row: Band) => boolean,
) {
  const bands = rows.slice(start, start + levels);
  const next = rows[start + 2];
  if (
    levels !== 2 ||
    !next ||
    next.excluded ||
    stop(next) ||
    bands.some((b) => b.excluded || stop(b))
  )
    return { bands, used: levels };
  const [top, middle] = bands;
  const upper = cols.filter((c) => !c.level);
  const lower = cols.filter((c) => c.level);
  const single = upper.filter(
    (c) =>
      !lower.some((k) => Math.abs(k.x - c.x) < Math.max(k.width, c.width) / 2),
  );
  const middleOnly =
    middle.cells.length &&
    middle.cells.every((c) => single.includes(nearest(upper, c.box)!));
  const stacked = next.cells.some(
    (c) => !single.includes(nearest(upper, c.box)!),
  );
  const gap = next.cells[0]?.box.y - top.cells[0]?.box.y;
  if (!middleOnly || !stacked || gap > 4 * Math.max(next.height, top.height))
    return { bands, used: levels };
  const cells = [...top.cells, ...middle.cells].sort(
    (a, b) => a.box.x - b.box.x,
  );
  return { bands: [{ ...top, cells }, next], used: 3 };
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
      vertical.length > 0 && /^[\p{L}%()（）\s]+$/u.test(cells[0].text),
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
    const metricCount = matrix.length;
    const anchors = symbols.map((cell) => cell.box);
    const positioned = new Set(anchors.map((b) => b.x)).size === symbols.length;
    // A corner caption has no measure. Accept an implicit name row
    // only when every instrument has its own header along the same
    // column axis. Multiple text fragments can share that column.
    const corner = rows[start - 1];
    if (
      positioned &&
      !vertical.some((c) => c.role === "name") &&
      corner &&
      !corner.excluded &&
      !stop(corner) &&
      !privateHolding(rows[start - 2]?.line ?? "") &&
      corner.cells.length > symbols.length
    ) {
      const [caption, ...names] = corner.cells;
      const gap = first.cells[0].box.y - caption.box.y;
      const adjacent =
        gap > 0 && gap <= 4 * Math.max(corner.height, first.height);
      const headings = names.map((c) => nearest(anchors, c.box));
      if (
        adjacent &&
        !columns([caption], 0).length &&
        Math.abs(caption.box.x - first.cells[0].box.x) <=
          Math.max(caption.box.width, first.cells[0].box.width) &&
        anchors.every((box) => headings.includes(box)) &&
        names.every(
          (c, j) =>
            headings[j] &&
            !privateHolding(c.text) &&
            /\p{L}/u.test(c.text) &&
            !startsMetric(c.text),
        )
      ) {
        vertical.push({
          role: "name",
          level: 0,
          text: caption.text,
          ...caption.box,
        });
        matrix.push(names);
      }
    }
    for (const [j, symbol] of symbols.entries()) {
      const cells: OcrLine[] = [];
      const values = new Map<Role, string>();
      for (const [i, band] of matrix.entries()) {
        const aligned = positioned
          ? band.filter((c) => nearest(anchors, c.box) === symbol.box)
          : [];
        // Fall back to ordinal ownership only for equal-length rows
        // where the original character boxes are unavailable.
        const fragments = positioned
          ? aligned
          : band.length === symbols.length
            ? [band[j]]
            : [];
        if (fragments.length) {
          cells.push(...fragments);
          values.set(vertical[i].role, fragments.map((c) => c.text).join(" "));
        }
      }
      if (cells.some((c) => privateHolding(c.text))) continue;
      records.push({
        values,
        fund: vertical.some((c) => c.text.includes("基金")),
        cells,
      });
    }
    return { records, end: start + metricCount };
  }
  const header = headerTree(rows, start, stop);
  let { cols } = header;
  // A stacked identity header can also describe a single delimited
  // data cell. Require a complete name/code pair at that column.
  const secondary = cols.filter((c) => c.level);
  if (secondary.length === 1 && secondary[0].level === 1) {
    const child = secondary[0];
    const parent = cols.find(
      (c) => !c.level && c.x === child.x && c.width === child.width,
    );
    const pair = parent && [parent, child];
    if (
      pair?.some((c) => c.role === "symbol") &&
      pair.some((c) => c.role === "name") &&
      rows[header.end]?.cells.some(
        (r) =>
          nearest(
            cols.filter((c) => !c.level),
            r.box,
          ) === parent && unpack(pair, r.text),
      )
    ) {
      cols = cols
        .map((c) =>
          pair.includes(c)
            ? {
                ...c,
                level: 0,
                x: c.x + (c === child ? c.width / 2 : 0),
                width: c.width / 2,
              }
            : c,
        )
        .sort((a, b) => a.x - b.x);
    }
  }
  let end = header.end;
  if (!valid(cols)) return;
  const levels = Math.max(...cols.map((c) => c.level)) + 1;
  const fund = cols.some((c) => c.text.includes("基金"));
  while (end < rows.length) {
    const { bands, used } = dataBands(rows, end, levels, cols, stop);
    if (
      bands.length !== levels ||
      bands.some(
        (r) =>
          stop(r) ||
          (!/\d/.test(r.line) &&
            columns(r.cells, 0).some(
              (c) => c.role === "symbol" || c.role === "name",
            )),
      )
    )
      break;
    if (bands.some((r) => r.excluded)) {
      end += used;
      continue;
    }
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
    const cells = bands.flatMap((r) => r.cells);
    end += used;
    if (!values.has("symbol")) continue;
    const next = rows[end];
    if (
      levels === 1 &&
      values.has("name") &&
      next &&
      !stop(next) &&
      !next.excluded &&
      next.cells.length &&
      next.cells.every(
        (c) =>
          nearest(cols, c.box)?.role === "name" &&
          !/\d{5,}|\d\s+\d/.test(c.text) &&
          !privateHolding(c.text) &&
          /\p{L}/u.test(c.text) &&
          !measure(c.text),
      ) &&
      next.cells[0].box.y - cells[0].box.y <=
        3 * Math.max(next.height, bands[0].height)
    ) {
      values.set(
        "name",
        [values.get("name"), ...next.cells.map((c) => c.text)].join(" "),
      );
      cells.push(...next.cells);
      end++;
    }
    records.push({ values, fund, cells });
  }
  return { records, end };
}
