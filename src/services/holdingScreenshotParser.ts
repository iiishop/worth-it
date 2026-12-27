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
      .join(" ")
      .split(/[\r\n]+/)
      .map((line) => ({ line, excluded: row.some((l) => blocked.has(l)) })),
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
  /持仓数量|持有数量|持股数量|持股数|持有份额|持仓份额|份额|持仓|持有/;
const price = /成本价|成本均价|单位成本|平均成本价?|每股成本|每份成本/;
const code =
  /^(A股|港股|美股|基金)?\s*((?:证券|股票|基金)?代码)?[:\s]*([A-Z]{1,6}(?:\.[A-Z])?|\d{5,6})(?=\s|$)/;
const title = /(?:^(?:证券|股票|基金)|\s(?:证券|股票|基金)?)名称[:\s]*([^\s]+)/;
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

function labelled(label: RegExp) {
  return new RegExp(
    "(?:^|\\s)(?:" + label.source + ")[:\\s]*(?:(?:HK\\$|[$¥])\\s*)?(\\S+)",
  );
}
const sharesField = labelled(position);
const costField = labelled(price);

function fill(
  row: HoldingCandidate,
  name?: string,
  shares?: string,
  cost?: string,
) {
  if (name && nameToken.test(name)) row.name ??= name;
  const quantity = shares && decimal(shares);
  const avgCost = cost && decimal(cost);
  if (quantity) row.shares ??= quantity;
  if (avgCost) row.avgCost ??= avgCost;
}

// ML Kit can return several adjacent headings as one line. Split only
// fully recognized runs, keeping unknown columns in their original slot.
function tableHeaders(text: string) {
  if (!/^(证券|股票|基金)代码/.test(text)) return;
  const cells = text.split(/\s+/).flatMap((part) => {
    const labels = part.match(
      /(?:证券|股票|基金)代码|(?:证券|股票|基金)?名称|持仓数量|持股数|持有份额|持仓份额|份额|[成咸]本价|成本均价|单位成本|平均成本|最新价|现价|市值|盈亏/g,
    );
    return labels?.join("") === part ? labels : [part];
  });
  if (
    /^(证券|股票|基金)代码$/.test(cells[0]) &&
    /^(证券|股票|基金)?名称$/.test(cells[1]) &&
    cells.slice(2).some((c) => quantityHeader.test(c) || costHeader.test(c))
  )
    return cells.map((c) => (c === "咸本价" ? "成本价" : c));
}

// A missing column is ambiguous: never shift a current price into unit cost.
function tableRow(headers: string[], cells: string[]) {
  if (cells.length !== headers.length) return;
  const value = (field: RegExp) =>
    cells[headers.findIndex((h) => field.test(h))];
  const row = instrument(cells[0], headers[0] === "基金代码" ? "基金" : "");
  if (row)
    fill(
      row,
      value(/^(?:证券|基金|股票)?名称$/),
      value(quantityHeader),
      value(costHeader),
    );
  return row;
}

/** Pure, unconfirmed clues only. No source text, account data or image references. */
export function parseHoldingScreenshot({
  lines,
}: Pick<OcrResult, "lines">): HoldingCandidate[] {
  const blocked = privateRows(lines);
  const result: HoldingCandidate[] = [];
  let current: HoldingCandidate | undefined;
  let headers: string[] | undefined;
  let privateSection = false;
  for (const { line, excluded } of visualRows(lines, blocked)) {
    const text = line
      .normalize("NFKC")
      .replace(/\p{Cf}/gu, "")
      .trim();
    if (personal.test(text.replace(/\s/g, ""))) {
      // An unfilled private label owns subsequent ambiguous rows. Only an
      // explicit instrument or column header can start a new section.
      privateSection ||= incompleteIdentity(text);
      current = undefined;
      headers = undefined;
      continue;
    }
    const headings = tableHeaders(text);
    if (headings) {
      privateSection = false;
      headers = headings;
      current = undefined;
      continue;
    }
    if (headers && /^[A-Z0-9]/.test(text)) {
      // Numeric columns are distinct. Joining the row would resemble a phone number.
      const cells = text.split(/\s+/);
      if (cells.some(isPrivateOrderText)) continue;
      const row = tableRow(headers, cells);
      if (row) result.push(row);
      continue;
    }

    if (excluded || isPrivateOrderText(text)) {
      current = undefined;
      headers = undefined;
      continue;
    }
    // Recover a complete joined position, after privacy checks. Never
    // infer a security from bare numbers or carry its name into another row.
    const joined = text.match(
      /^(?:A股\s*)?(\d{6})(?!\d)\s*(?:[\p{Script=Han}]{1,16}[:\s]*)?([\d,.]+)股$/u,
    );
    const units =
      joined ??
      text.match(
        /^([A-Z]{1,6})\s+(?:[A-Za-z]+\s+)?([\d,.]+)\s+(?:shares|SHARES)$/,
      );
    if (!privateSection && units) {
      current = instrument(units[1], joined ? "A股" : "美股");
      if (current && decimal(units[2])) {
        fill(current, undefined, units[2]);
        result.push(current);
        continue;
      }
    }
    const match = text.match(code);
    if (privateSection) {
      if (!match?.[1] && (!match?.[2] || match[2] === "代码")) continue;
    }
    if (!match && /^(?:(?:证券|股票|基金)?代码|A股|港股|美股)/.test(text))
      current = undefined;
    if (match) {
      headers = undefined;
      const [, market, label, symbol] = match;
      const hint =
        market ||
        (label === "基金代码" || /(?:持有|持仓)份额/.test(text) ? "基金" : "");
      current =
        market || label || sharesField.test(text) || costField.test(text)
          ? instrument(symbol, hint)
          : undefined;
      if (current) {
        privateSection = false;
        result.push(current);
      }
    }
    if (current)
      fill(
        current,
        text.match(title)?.[1],
        text.match(sharesField)?.[1],
        text.match(costField)?.[1],
      );
  }
  return result;
}
