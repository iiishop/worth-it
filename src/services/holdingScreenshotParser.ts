import type { EodRequest } from "./eodProvider";
import { isPrivateOrderText, privateRows } from "./orderScreenshotPrivacy";
import type { OcrLine, OcrResult } from "./orderScreenshotTypes";

export interface HoldingCandidate {
  market: EodRequest["market"];
  symbol: string;
  name?: string;
  shares?: string;
  avgCost?: string;
}

const personal =
  /账|帐|户名|客户|持有人|股东|投资者|用户名|会员|证件|实名|姓名|昵称|密码|证号|联系方式|手机|(?:account|client|user|email|owner|identity|name|id)[:#\d]|account|[＊*×•●@]/i;

// Order OCR boxes geometrically. Only coalesce non-overlapping columns
// on the same baseline, never two vertically adjacent values.
function visualRows(lines: OcrLine[], blocked: Set<OcrLine>) {
  const rows: OcrLine[][] = [];
  for (const line of [...lines].sort((a, b) => a.box.y - b.box.y)) {
    const row = rows.at(-1);
    const top = row?.[0].box;
    if (
      row &&
      top &&
      line.box.y - top.y < Math.min(top.height, line.box.height) / 2 &&
      row.every(
        ({ box }) =>
          box.x + box.width <= line.box.x ||
          line.box.x + line.box.width <= box.x,
      )
    )
      row.push(line);
    else rows.push([line]);
  }
  return rows.flatMap((row) =>
    row
      .sort((a, b) => a.box.x - b.box.x)
      .map((l) => l.text)
      .join("\t")
      .split(/[\r\n]+/)
      .map((line) => ({
        line,
        height: Math.max(...row.map((l) => l.box.height)),
        excluded: row.some((l) => blocked.has(l)),
      })),
  );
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
const quantityHeader = /^(?:持仓数量|持股数|持有份额|持仓份额|份额)$/;
const costHeader = /^(?:成本价|成本均价|单位成本|平均成本)$/;
const position =
  /持仓数量|持有数量|持股数量|持股数|持有份额|持仓份额|份额|持仓|持有|持股/;
const price = /成本价|成本均价|单位成本|平均成本价?|每股成本|每份成本/;
const code =
  /^(A股|港股|美股|基金)?\s*((?:证券|股票|基金)?代码)?[:\s]*([A-Z]{1,6}(?:\.[A-Z])?|\d{5,6})(?=\s|[\p{Script=Han}]|$)/u;
const title = /(?:^|\s)(?:证券|股票|基金)?名称[:\s]*([^\s]+)/;
const nameToken =
  /^(?=.*[\p{Script=Han}A-Za-z])[\p{Script=Han}A-Za-z0-9().-]{2,32}$/u;

function instrument(
  symbol: string,
  hint: string,
): HoldingCandidate | undefined {
  if (hint === "基金") {
    if (/^\d{6}$/.test(symbol)) return { market: "CN_FUND", symbol };
    return;
  }
  if ((!hint || hint === "A股") && /^(?:[03468]\d{5}|92\d{4})$/.test(symbol))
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
  if (raw && !/[股份]$/.test(raw)) return decimal(raw);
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
  const name = body[0].match(title)?.[1];
  if (name && nameToken.test(name)) row.name = name;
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
  if (explicit || row.shares || row.avgCost) return row;
}

// An unknown run could represent several joined columns. Counting it as
// one can cancel out a missing value and shift market value into cost.
function tableHeaders(text: string) {
  const compact = text.replaceAll("咸本价", "成本价");
  const cells = compact.match(
    /(?:证券|股票|基金)代码|(?:证券|股票|基金)?名称|持仓数量|持股数|持有份额|持仓份额|份额|成本价|成本均价|单位成本|平均成本|可用数量|可卖数量|最新价|现价|市值|盈亏|累计收益/g,
  );
  if (
    !cells ||
    cells.join("") !== compact ||
    !/^(证券|股票|基金)代码$/.test(cells[0]) ||
    !/^(证券|股票|基金)?名称$/.test(cells[1])
  )
    return;
  const fields = cells.slice(2);
  const quantities = fields.filter((c) => quantityHeader.test(c)).length;
  const costs = fields.filter((c) => costHeader.test(c)).length;
  if (
    fields.some((c) => /代码|名称/.test(c)) ||
    new Set(fields).size !== fields.length ||
    quantities > 1 ||
    costs > 1 ||
    !(quantities || costs)
  )
    return;
  return cells;
}

// A missing column is ambiguous: never shift a current price into unit cost.
function tableRow(headers: string[], cells: string[]) {
  if (cells.length !== headers.length || !nameToken.test(cells[1])) return;
  // A split name can also hide a missing numeric field.
  const numericCell =
    /^(?:--?|—|[-+]?(?:HK\$|[$¥])?\d[\d,]*(?:\.\d+)?(?:股|份|元|%)?)$/;
  if (!cells.slice(2).every((c) => numericCell.test(c))) return;
  const value = (field: RegExp) =>
    cells[headers.findIndex((h) => field.test(h))];
  const row = instrument(cells[0], headers[0] === "基金代码" ? "基金" : "");
  if (!row) return;
  row.name = cells[1];
  const shares = quantity(value(quantityHeader) ?? "", row.market);
  const cost = unitCost(value(costHeader));
  if (shares) row.shares = shares;
  if (cost) row.avgCost = cost;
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
  const blocked = privateRows(lines);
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
      if (row) record(row);
      current = undefined;
    }
  }
  let headers: string[] | undefined;
  let privateSection = false;
  let inScope = true;
  const rows = visualRows(lines, blocked);
  for (const [i, { line, excluded, height }] of rows.entries()) {
    const text = line
      .normalize("NFKC")
      .replace(/\p{Cf}/gu, "")
      .trim();
    const compact = text.replace(/\s/g, "");
    if (personal.test(compact)) {
      // An unfilled private label owns subsequent ambiguous rows. Only an
      // explicit instrument or column header can start a new section.
      privateSection ||= incompleteIdentity(text);
      finish();
      list.flush(result);
      headers = undefined;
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
      headers = undefined;
      if (scope !== "neutral") inScope = scope === "current";
      continue;
    }
    // Suppress out-of-scope observations before either reader can add
    // values (including invalid markers) to per-instrument evidence.
    if (!inScope) continue;
    if (/^(证券|股票|基金)代码(?:证券|股票|基金)?名称/.test(compact)) {
      headers = tableHeaders(compact);
      if (headers) privateSection = false;
      finish();
      list.flush(result);
      continue;
    }
    if (headers && /^[A-Z0-9]/.test(text)) {
      // Numeric columns are distinct. Joining the row would resemble a phone number.
      const cells = text.split(/\s+/);
      if (cells.some(isPrivateOrderText)) continue;
      const row = tableRow(headers, cells);
      if (row) record(row);
      continue;
    }

    if (excluded || isPrivateOrderText(text)) {
      finish();
      list.flush(result);
      headers = undefined;
      continue;
    }
    const match = text.match(code);
    if (match) {
      finish();
      headers = undefined;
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
          explicit: !!(market || label),
          body: [text.slice(match[0].length)],
        };
      }
    } else if (/^(?:(?:证券|股票|基金)?代码|A股|港股|美股|\d{5,})/.test(text)) {
      finish();
    } else if (current) current.body.push(text);
  }
  finish();
  list.flush(result);
  for (const row of result) {
    if (evidence(row).size > 1) {
      delete row.shares;
      delete row.avgCost;
    }
  }
  return result;
}
