import { sameBaseline } from "./receiptLayout";
import {
  identityLabel,
  privateHolding,
  startsMetric,
  cardProperties,
  readGrid,
  type RecordCells,
} from "./ocr/positions";
import type { Currency } from "../domain/currency";
import { orderCurrency } from "./screenshotPrice";
import { priceParts } from "./priceLayout";
import type { EodRequest } from "./eodProvider";
import { privateRows } from "./orderScreenshotPrivacy";
import type { OcrLine, OcrResult } from "./orderScreenshotTypes";

export interface HoldingCandidate {
  market: EodRequest["market"];
  symbol: string;
  name?: string;
  shares?: string;
  avgCost?: string;
  currency?: Currency;
  marketValue?: string;
  reviewNotes?: string[];
  sourceBoxes?: OcrLine["box"][];
}

const personal = new RegExp(
  identityLabel.source +
    "|" +
    /账|帐|户名|客户|持有人|股东|投资者|用户名|会员|证件|实名|姓名|昵称|密码|证号|联系方式|手机|(?:account|client|user|email|owner|identity|name|id)[:#\d]|account|[＊*×•●@]/
      .source,
  "i",
);

// Order OCR boxes geometrically. Only coalesce non-overlapping columns
// on the same baseline, never two vertically adjacent values.
function visualRows(lines: OcrLine[], blocked: Set<OcrLine>) {
  const rows: OcrLine[][] = [];
  for (const line of [...lines].sort(
    (a, b) =>
      a.box.y + a.box.height / 2 - b.box.y - b.box.height / 2 ||
      a.box.x - b.box.x,
  )) {
    const row = rows.at(-1);

    if (
      row &&
      sameBaseline(row[0], line) &&
      row.every(
        ({ box }) =>
          Math.abs(box.x + box.width / 2 - line.box.x - line.box.width / 2) >=
          Math.max(box.width, line.box.width) / 2,
      )
    )
      row.push(line);
    else rows.push([line]);
  }
  return rows.flatMap((row) => {
    const sorted = row.sort((a, b) => a.box.x - b.box.x);
    const columns = sorted.map((c) => c.text.split(/\r?\n/));
    const depth = Math.max(...columns.map((c) => c.length));
    return Array.from({ length: depth }, (_, level) => {
      const cells = sorted.flatMap((cell, j) => {
        const text = columns[j][level];
        if (!text) return [];
        const height = cell.box.height / depth;
        return [
          {
            text,
            box: { ...cell.box, height, y: cell.box.y + height * level },
          },
        ];
      });
      return {
        cells,
        line: cells.map((c) => c.text).join("\t"),
        height: Math.max(...sorted.map((c) => c.box.height)) / depth,
        excluded: sorted.some((l) => blocked.has(l)),
      };
    });
  });
}

// A value belongs only to its preceding label. A separator or another
// label cannot stand in for the value of an unfinished identity field.
function incompleteIdentity(text: string) {
  const fields = text.split(/[,，;；|]+/u);
  for (const field of fields) {
    // A contiguous label is one field regardless of how many identity
    // words it contains. A split label with no clear boundary stays private.
    if (!personal.test(field.replace(/\s/g, ""))) continue;
    const tokens = field.match(/[\p{L}]+|\d+|[^\s]/gu)!;
    let start = 0;
    for (const [index, label] of tokens.entries()) {
      if (!personal.test(label + ":")) continue;
      if (personal.test(tokens.slice(start, index).join(""))) return true;
      let next = index + 1;
      if (/^[:#]$/.test(tokens[next])) next++;
      const value = tokens[next];
      if (
        !value ||
        personal.test(value + ":") ||
        /^[:#]$/.test(tokens[next + 1])
      )
        return true;
      // A free-form word after an account label might itself be the next
      // field. Only a name field may own an unmarked Han name.
      if (
        !/^[a-z0-9]+$/i.test(value) &&
        !(
          /名|持有人|股东|投资者/.test(label) &&
          nameToken.test(value) &&
          !position.test(value) &&
          !price.test(value)
        )
      )
        return true;
      start = next + 1;
    }
    if (personal.test(tokens.slice(start).join(""))) return true;
  }
  return false;
}
const position =
  /持仓数量|持有数量|持股数量|持股数|持有份额|持仓份额|份额|持仓|持有|持股/;
const price = /(?:单位|平均|每股|每份)?成本(?:均价|价)?/;
const code =
  /^(A股|港股|美股|基金)?\s*((?:证券|股票|基金)?代码)?[:\s]*((?:(?:SH|SZ|HK|BJ)[.:-]?)?\d{5,6}(?:[.:-](?:SH|SZ|HK|BJ))?|(?:US[.:-])?[A-Z]{1,6}(?:\.[A-Z])?(?:\.US)?)(?=\s|[\p{Script=Han}]|$)/u;
const title = /(?:^|\s)(?:证券|股票|基金)?名称[:\s]*([^\s]+)/;
const nameToken =
  /^(?=.*[\p{Script=Han}A-Za-z])[\p{Script=Han}A-Za-z0-9().-]{2,32}$/u;

function securityName(name: string) {
  return (
    /^(?=.*\p{L})[\p{L}\d().&·+\- ]+$/u.test(name) &&
    !personal.test(name) &&
    !privateHolding(name) &&
    !/(?:持仓|持有|数量|代码|份额|市值|成本|推荐|自选|历史|关注)/.test(name)
  );
}

// Resolve the two identity axes before reading labelled measures. The
// identity may be a single line, two boxes or a vertical stack.
function cardIdentity(rows: ReturnType<typeof visualRows>, i: number) {
  const row = rows[i];
  const next = rows[i + 1];
  if (!next || next.excluded || row.excluded) return;
  const line = row.line.normalize("NFKC").trim();
  const isSymbol = (text: string) => !!instrument(text, "");
  const words = line
    .replace(/^((?:(?:SH|SZ|BJ|HK)[.:-]?)?\d{5,6})(?=\p{L})/u, "$1 ")
    .replace(/([\p{L})])(?<!SH|SZ|BJ|HK)(\d{5,6})$/u, "$1 $2")
    .split(/\s+/);
  const second = next.line
    .normalize("NFKC")
    .trim()
    .replace(/^(?:证券|股票|基金|标的)?代码[:\s]*/, "");
  const vertical = isSymbol(second) || (isSymbol(line) && securityName(second));
  const parts = vertical ? [line, second] : words;
  const last = parts.at(-1)!;
  const reverse = isSymbol(last) && (!isSymbol(parts[0]) || /^\d/.test(last));
  const symbol = reverse ? last : parts[0];
  const name = (reverse ? parts.slice(0, -1) : parts.slice(1))
    .join(" ")
    .replace(/^(?:证券|股票|基金)名称[:\s]*/, "");
  const rowEnd = vertical ? i + 1 : i;
  const measure = rows[rowEnd + 1];
  if (
    !measure ||
    measure.excluded ||
    !isSymbol(symbol) ||
    !securityName(name) ||
    !startsMetric(measure.line)
  )
    return;
  const item = instrument(
    symbol,
    /基金/.test(line + (vertical ? next.line : "")) ? "基金" : "",
  );
  if (!item) return;
  return { item, name, rowEnd };
}

function instrument(
  symbol: string,
  hint: string,
): HoldingCandidate | undefined {
  const qualified = symbol.match(
    /^(?:(?:(SH|SZ|BJ|HK)[.:-]?(?=\d))|(?:US[.:-]))?([0-9]{5,6}|[A-Z]{1,6}(?:\.[A-Z])?)(?:[.:-](SH|SZ|BJ|HK|US))?$/i,
  );
  if (!qualified) return;
  const venue =
    qualified[1] ??
    qualified[3] ??
    (/^US[.:-]/i.test(symbol) ? "US" : undefined);
  if (venue) {
    const market = /^HK$/i.test(venue)
      ? "港股"
      : /^US$/i.test(venue)
        ? "美股"
        : "A股";
    if (hint && hint !== market && hint !== "基金") return;
    hint = market;
    symbol = qualified[2];
  }
  if (hint === "基金" || (!hint && /^(?:5\d|1[56])\d{4}$/.test(symbol))) {
    if (/^\d{6}$/.test(symbol)) return { market: "CN_FUND", symbol };
    return;
  }
  if ((!hint || hint === "A股") && /^(?:[034568]\d{5}|92\d{4})$/.test(symbol))
    return { market: "CN_A", symbol };
  if ((!hint || hint === "港股") && /^\d{5}$/.test(symbol))
    return { market: "HK", symbol };
  if (
    (!hint || hint === "美股") &&
    /^[A-Z]{1,6}(?:\.[A-Z])?$/.test(symbol) &&
    !/^(CNY|USD|HKD|GBP|EUR|JPY)$/.test(symbol)
  )
    return { market: "US", symbol };
}

function decimal(token: string) {
  const number = token.match(
    /^(?:HK\$|[$¥])?((?:\d{1,10}|\d{1,3}(?:,\d{3}){1,2})(?:\.\d{1,10})?)(?:股|份|元)?$/,
  )?.[1];
  if (number && /[1-9]/.test(number)) return number.replaceAll(",", "");
}

// Tabs preserve box breaks, newlines preserve wrapped lines. Neither
// terminates a qualifier. Match the whole quantity including its unit.
const field = new RegExp(
  "(?:(当前|目前)\\s*)?(" +
    position.source +
    ")[:\\s]*" +
    "([+\\-\\d,.]+)(?:\\s*(股|份|shares))?(?=$|[;|]|\\s*(?:可用|当前|目前|持仓|持有)|\\s)",
  "gu",
);
const costField = new RegExp(
  "(?:^|\\s)(?:" + price.source + ")[:\\s]*(?:(?:HK\\$|[$¥])\\s*)?(\\S+)",
);
const nextField = new RegExp(
  "^(?:" +
    [
      position.source,
      price.source,
      "现价|当前价|最新价|净值|市值|可用|目前|当前",
    ].join("|") +
    ")",
);

function quantity(raw: string, market: HoldingCandidate["market"]) {
  const match = raw.match(/^([\d,.]+)(股|份|shares)?$/);
  if (!match) return;
  const unit = match[2];
  if (
    unit &&
    (market === "CN_FUND" ? unit !== "份" : unit !== "股" && unit !== "shares")
  )
    return;
  return decimal(match[1]);
}

function unitCost(raw?: string) {
  if (raw && !/[^/][股份]$/.test(raw))
    return decimal(raw.replace(/\/[股份]$/, ""));
}

// Only complete preceding fields establish the start of a bare label.
// An unknown prefix might be historical, even on the previous line.
function fieldBoundary(prefix: string) {
  return /^(?:(?:证券|股票|基金)?名称[:\s]*[^\s]+\s+)?(?:(?:可用(?:数量)?|可卖数量|成本价|平均成本|现价|最新价|市值|单位净值)[:\s]*[\d,.]+\s*(?:股|份|元)?\s*)*$/u.test(
    prefix.trimStart(),
  );
}

interface PositionBlock {
  row: HoldingCandidate;
  body: string[];
  explicit: boolean;
  cells: OcrLine[];
}

// A list with an explicit current-period column selects that period.
// Otherwise offer safe, unqualified codes for manual review only.
class ReviewList {
  hasCurrent = false;
  unqualified = new Set<HoldingCandidate>();
  rows: HoldingCandidate[] = [];

  flush(result: HoldingCandidate[]) {
    for (const row of this.rows) {
      if (!this.hasCurrent || !this.unqualified.has(row)) result.push(row);
    }
    this.rows = [];
    this.unqualified.clear();
    this.hasCurrent = false;
  }
}

function readBlock(
  { row, body, explicit }: PositionBlock,
  evidence: Set<string>,
  list: ReviewList,
) {
  const text = body.join("\n").trim();
  // Independent, labelled properties stay bound even if the quantity
  // cell is missing. Never rescue a historical or qualified observation.
  const properties = cardProperties(body, row.symbol);
  if (properties)
    return tableRow({
      values: properties,
      fund: row.market === "CN_FUND",
      cells: [],
    });
  const name =
    body[0].match(title)?.[1] ??
    text.match(/(?:^|\n)(?:证券|股票|基金)名称[:\s]*([^\s]+)/)?.[1];
  if (name && securityName(name)) row.name = name;
  const costMatch = text.match(costField);
  let costStart = 0;

  let offset = 0;
  let invalid = false;
  let ambiguous = false;
  let currentLabel = false;
  for (const match of text.matchAll(field)) {
    const prefix = text.slice(offset, match.index);
    offset = match.index + match[0].length;
    const [, present, , amount, unit] = match;
    if (!present && !fieldBoundary(prefix)) {
      ambiguous = true;
      continue;
    }
    if (costMatch && offset <= costMatch.index!) costStart = offset;
    currentLabel ||= !!present;
    // A unitless amount must end the record or meet another field.
    // In particular whitespace cannot separate a number from its currency.
    const rest = text.slice(offset).trimStart();
    const value = quantity(amount + (unit ?? ""), row.market);
    if (
      !value ||
      (!unit && rest && !nextField.test(rest)) ||
      (row.shares && row.shares !== value)
    )
      invalid = true;
    else row.shares = value;
  }
  // The cost may carry a different qualifier from the quantity.
  if (
    costMatch &&
    !ambiguous &&
    fieldBoundary(text.slice(costStart, costMatch.index) + " ")
  ) {
    const cost = unitCost(costMatch[1]);
    if (cost) row.avgCost = cost;
  }
  if (ambiguous && !currentLabel) {
    // The unknown prefix may qualify the cost too. Keep no guesses.
    delete row.shares;
    delete row.name;
    if (!explicit) list.unqualified.add(row);
    return row;
  }
  if (currentLabel && !invalid && row.shares) list.hasCurrent = true;
  if (invalid) {
    evidence.add("");
    delete row.shares;
    delete row.avgCost;
  }
  const us = row.market === "US" && text.match(/^([\d,.]+)\s+shares$/i);
  if (us && decimal(us[1])) row.shares = us[1];
  const value = text.match(/(?:^|\s)(?:持有|持仓)?市值[:\s]*([\d,.]+)/)?.[1];
  const quote = text.match(
    /(?:^|\s)(?:现价|最新价|当前价|单位净值)[:\s]*([\d,.]+)/,
  )?.[1];
  if (!invalid && value && row.shares)
    checkValue(row, decimal(value), quote && decimal(quote));
  if (explicit || row.shares || row.avgCost) return row;
}

function note(row: HoldingCandidate, message: string) {
  (row.reviewNotes ??= []).push(message);
}
function checkValue(row: HoldingCandidate, value?: string, quote?: string) {
  if (!value) return;
  if (row.shares && quote) {
    const calculated = Number(row.shares) * Number(quote);
    const precision = value.split(".")[1]?.length ?? 0;
    if (
      Math.abs(calculated - Number(value)) >
      0.5 * 10 ** -precision + Number.EPSILON * calculated
    ) {
      note(row, "份额与现价乘积不符，请核对市值");
      return;
    }
  }
  row.marketValue = value;
}
function tableRow({ values, fund, cells }: RecordCells) {
  const row = instrument(values.get("symbol") ?? "", fund ? "基金" : "");
  if (!row) return;
  const name = values.get("name");
  if (name && securityName(name)) row.name = name;
  else note(row, "请核对证券名称");
  const units = new Set<Currency>();
  const number = (key: "cost" | "quote" | "value") => {
    const raw = values.get(key);
    if (!raw) return;
    const parts = priceParts(
      key === "cost" ? raw.replace(/\s*\/\s*(?:股|份)$/, "") : raw,
    );
    const currency = orderCurrency(parts);
    if (currency) units.add(currency);
    return unitCost(parts.digits);
  };
  const shares = quantity(
    (values.get("shares") ?? "").replace(/\s+(股|份|shares)$/, "$1"),
    row.market,
  );
  if (shares) row.shares = shares;
  else note(row, "请核对持仓数量");
  const cost = number("cost");
  if (cost) row.avgCost = cost;
  else note(row, "请核对单位成本");
  checkValue(row, number("value"), number("quote"));
  if (units.size === 1) row.currency = [...units][0];
  if (units.size > 1) {
    delete row.avgCost;
    delete row.marketValue;
    note(row, "金额币种冲突，请核对");
  }
  row.sourceBoxes = cells.map((c) => c.box);
  return row;
}

// Only standalone headings set scope. Bare labels can be wrapped quantity
// fields. A neutral heading cannot release a preceding time restriction.
function sectionScope(text: string, prominent: boolean) {
  const heading = text
    .replace(/:$/, "")
    .replace(/^【|】$/g, "")
    .replace(/\(\d+\)$/, "");
  const match = heading.match(
    /^(.*?)(?:持仓|持股|持有)(?:明细|列表|记录|情况)?(?:\((.+)\))?$/u,
  );
  if (code.test(heading)) return;
  if (
    /推荐|自选|关注|排行|历史|计划|已清仓/.test(heading) &&
    !/[0-9]/.test(heading)
  )
    return "unknown";
  if (!match) {
    // OCR can mangle the heading noun. Only a prominent title directly
    // above an identity may use the intact period and final 仓 as anchors.
    if (!prominent || !/^\p{Script=Han}+$/u.test(heading)) return;
    return /^(?:当前|目前)(?:\p{Script=Han}仓)?$/u.test(heading)
      ? "current"
      : "unknown";
  }
  const period = match[1] + (match[2] ?? "");
  if (!period) return;
  if (period === "我的") return "neutral";
  return /^(?:当前|目前)$/.test(period) ? "current" : "unknown";
}

/** Pure, unconfirmed clues only. No source text, account data or image references. */
export function parseHoldingScreenshot({
  lines,
}: Pick<OcrResult, "lines">): HoldingCandidate[] {
  const blocked = privateRows(
    [...lines].sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x),
    privateHolding,
    // A decimal separator in a quote is not a telephone separator.
    (text) => text.normalize("NFKC").replace(/[\s\p{Cf}\p{Pd}()]/gu, ""),
  );
  const result: HoldingCandidate[] = [];
  // Resolve once per instrument, across wrapped fields and repeated rows.
  // An invalid observation cannot be repaired by a second, looser path.
  const quantities = new Map<string, Set<string>>();
  function evidence(row: HoldingCandidate) {
    const key = row.market + ":" + row.symbol;
    let values = quantities.get(key);
    if (!values) {
      values = new Set<string>();
      quantities.set(key, values);
    }
    return values;
  }
  const list = new ReviewList();
  function record(row: HoldingCandidate) {
    if (row.shares) evidence(row).add(row.shares);
    list.rows.push(row);
  }
  let current: PositionBlock | undefined;
  function finish() {
    if (current) {
      const row = readBlock(current, evidence(current.row), list);
      if (row) {
        row.sourceBoxes = current.cells.map((c) => c.box);
        record(row);
      }
      current = undefined;
    }
  }

  let privateSection = false;
  let inScope = true;
  const rows = visualRows(lines, blocked);
  for (let i = 0; i < rows.length; i++) {
    const { line, excluded, height, cells } = rows[i];
    const text = line
      .normalize("NFKC")
      .replace(/\p{Cf}/gu, "")
      .trim();
    const compact = text.replace(/\s/g, "");
    if (privateHolding(compact) && /地址|收货/.test(compact))
      privateSection = true;
    if (personal.test(compact)) {
      // An unfilled private label owns subsequent ambiguous rows. Only an
      // explicit instrument or column header can start a new section.
      privateSection ||= incompleteIdentity(text);
      finish();
      list.flush(result);

      continue;
    }
    const next = rows[i + 1];
    const prominent =
      next &&
      height > next.height * 1.2 &&
      /^(?:证券|股票|基金)代码/.test(next.line.replace(/\s/g, ""));
    const scope = sectionScope(compact, prominent);
    if (scope) {
      finish();
      list.flush(result);

      if (scope !== "neutral") inScope = scope === "current";
      continue;
    }
    // Suppress out-of-scope observations before either reader can add
    // values (including invalid markers) to per-instrument evidence.
    if (!inScope) continue;
    const grid = readGrid(
      rows,
      i,
      (r) =>
        personal.test(r.line.replace(/\s/g, "")) ||
        !!sectionScope(r.line.replace(/\s/g, ""), false),
    );
    if (grid) {
      finish();
      list.flush(result);
      privateSection = false;
      for (const rec of grid.records) {
        const parsed = tableRow(rec);
        if (parsed) record(parsed);
      }
      i = grid.end - 1;
      continue;
    }

    if (excluded || privateHolding(text)) {
      finish();
      list.flush(result);

      continue;
    }
    const identity = !privateSection && cardIdentity(rows, i);
    if (identity) {
      finish();
      current = {
        row: identity.item,
        cells: rows.slice(i, identity.rowEnd + 1).flatMap((r) => r.cells),
        explicit: true,
        body: ["证券名称 " + identity.name],
      };
      i = identity.rowEnd;
      continue;
    }
    const match = text.match(code);
    if (match) {
      finish();

      const [, market, label, symbol] = match;
      if (privateSection && !market && (!label || label === "代码")) continue;
      const hint =
        market ||
        (label === "基金代码" || /(?:持有|持仓)份额/.test(text) ? "基金" : "");
      const row = instrument(symbol, hint);
      if (row) {
        privateSection = false;
        current = {
          row,
          cells: [...cells],
          explicit: !!(market || label),
          body: [text.slice(match[0].length)],
        };
      }
    } else if (/^(?:(?:证券|股票|基金)?代码|A股|港股|美股|\d{5,})/.test(text)) {
      finish();
    } else if (current) {
      current.body.push(text);
      current.cells.push(...cells);
    }
  }
  finish();
  list.flush(result);
  for (const row of result) {
    if (evidence(row).size > 1) {
      delete row.shares;
      delete row.avgCost;
      note(row, "同一代码的持仓数量有冲突");
    }
  }
  return result;
}
