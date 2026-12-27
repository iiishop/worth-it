import type { EodRequest } from "./eodProvider";
import { isPrivateOrderText, privateRows } from "./orderScreenshotPrivacy";
import type { OcrResult } from "./orderScreenshotTypes";

export interface HoldingCandidate {
  market: EodRequest["market"];
  symbol: string;
  name?: string;
  shares?: string;
  avgCost?: string;
}

const personal =
  /账|帐|户名|客户|持有人|股东|投资者|用户名|会员|证件|实名|姓名|昵称|密码|证号|联系方式|手机|(?:account|client|user|email|owner|identity|name|id)[:#\d]|account|[＊*×•●@]/i;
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
      value(/^(?:持仓数量|持股数|持有份额|持仓份额|份额)$/),
      value(/^(?:成本价|成本均价|单位成本|平均成本)$/),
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
  for (const line of lines) {
    const text = line.text
      .normalize("NFKC")
      .replace(/\p{Cf}/gu, "")
      .trim();
    if (personal.test(text.replace(/\s/g, ""))) {
      // An unfilled private label owns subsequent ambiguous rows. Only an
      // explicit instrument or column header can start a new section.
      privateSection = privateSection || !/[0-9]{5,}/.test(text);
      current = undefined;
      headers = undefined;
      continue;
    }
    const cells = text.split(/\s+/);
    if (/^(证券|股票|基金)代码$/.test(cells[0]) && cells[1]?.endsWith("名称")) {
      privateSection = false;
      headers = cells;
      current = undefined;
      continue;
    }
    if (headers && /^[A-Z0-9]/.test(text)) {
      // Numeric columns are distinct. Joining the row would resemble a phone number.
      if (cells.some(isPrivateOrderText)) continue;
      const row = tableRow(headers, cells);
      if (row) result.push(row);
      continue;
    }

    if (blocked.has(line)) {
      current = undefined;
      headers = undefined;
      continue;
    }
    const match = text.match(code);
    if (privateSection) {
      if (!match?.[1] && (!match?.[2] || match[2] === "代码")) continue;
      privateSection = false;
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
      if (current) result.push(current);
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
