import { isCurrencyMarker } from "./screenshotPrice";
import { linked, sameBaseline } from "./receiptLayout";
import type { OcrLine } from "./orderScreenshotTypes";

// A cell may span several boxes (receiptLayout) or be one of several
// independent roles printed in a single box. Empty cells are barriers.
export type PriceCell = { text: string; sources: OcrLine[] };

function adjacent(left: PriceCell, right: PriceCell) {
  const a = left.sources.at(-1)!,
    b = right.sources[0];
  if (a === b || (!a.box.height && !b.box.height)) return true;
  return linked(a, b);
}

// The layout accepts unsupported annotations too. A foreign amount still
// owns its business role even if it cannot populate the target currency.
// Loose extraction is only used for locating price spans in mixed text.
// Currency assignment always requires the complete value to parse.
export const amount =
  /(?:(?:[a-z]{2}\p{Sc}|[a-z]{3}|\p{Sc})\s*[+−-]?\s*(\d[\d,.]*)|(\d[\d,.]*)\s*(?:[a-z]{3}\b|[日美港欧]?元|円|英镑|人民币|港币))/iu;
const token =
  /\([^()\d]+\)|(?:HK|US)\$|(?:CN|JP)¥|美金|[a-z]{3}(?:\/[a-z]{3})*|[\p{Script=Han}]{1,4}[元圆币镑]|円|元|\p{Sc}|\d[\d,.]*/giu;
// Parenthetical descriptions are not currency tokens. Unknown currency
// annotations still invalidate attribution instead of being discarded.
export function withoutNotes(value: string) {
  return value
    .normalize("NFKC")
    .replace(/\(([^()]+?)计价\)/g, "($1)")
    .replace(/\((?:[^()]*含|共|其中|免运费)[^()]*\)/g, "")
    .replace(/免运费/g, "")
    .replace(
      /\(\s*(?:≈|约合?|折合|approx(?:imately)?\.?)\s*[^()]*\d[^()]*\)/gi,
      "",
    )
    .replace(/\(([^()0-9]+)\)/g, (note, inside: string) => {
      const unit = inside.trim();
      // Keep ISO codes and monetary nouns even if unsupported. A
      // descriptive parenthesis is not evidence against a visible unit.
      if (
        isCurrencyMarker(unit) ||
        /^[a-z]{3}(?:\s*\/\s*[a-z]{3})*$|[\p{Sc}元币圆镑]|卢布|法郎|比索|克朗|卢比|泰铢/iu.test(
          unit,
        )
      )
        return note;
      return "";
    });
}
export function priceParts(value: string) {
  const text = withoutNotes(value)
    .replace(/^[:\s]*[+−-]?\s*/, "")
    .replace(
      /^((?:[A-Z]{2})?\p{Sc}|[A-Z]{3}|[日美港欧]?元|人民币)\s*[+−-]\s*(?=\d)/iu,
      "$1",
    );
  const markers: string[] = [];
  let digits: string | undefined;
  let end = 0;
  for (const match of text.matchAll(token)) {
    if (!/^[:\s]*$/.test(text.slice(end, match.index))) break;
    const part = match[0];
    if (/^\d/.test(part)) {
      if (digits) break;
      digits = part;
    } else markers.push(part.replace(/[()\s]/g, "").toUpperCase());
    end = match.index + part.length;
  }
  const valid = /^[:\s]*$/.test(text.slice(end));
  return {
    digits: valid ? digits : undefined,
    markers,
    markerOnly: valid && !digits && markers.length > 0,
  };
}

// Join only adjacent fragments of a single monetary value. Never join
// two numbers. Preserve the actual source of the amount for order review.
export function assemblePrices(
  cells: PriceCell[],
  role: RegExp,
  fragmentsOnly = false,
) {
  const out: PriceCell[] = [];
  let open: PriceCell | undefined;
  let hasNumber = false;
  for (const cell of cells) {
    const key = cell.text.match(role)?.[0];
    const value = cell.text.slice(key?.length ?? 0);
    const { markerOnly: marker, digits } = priceParts(value);
    const number = !!digits;
    if (
      open &&
      hasNumber &&
      /^\.\d{1,2}$/.test(cell.text) &&
      /\d$/.test(open.text) &&
      !/\d\.\d+$/.test(open.text) &&
      sameBaseline(open.sources.at(-1)!, cell.sources[0])
    ) {
      open.text += cell.text;
      open.sources.push(...cell.sources);
      continue;
    }
    if (
      !key &&
      open &&
      adjacent(open, cell) &&
      (!fragmentsOnly ||
        !role.test(open.text) ||
        open.sources.length > 1 ||
        hasNumber ||
        marker ||
        /^[+−-]$/.test(cell.text)) &&
      // A complete labelled amount does not need an adjacent acronym.
      !(
        !role.test(open.text) &&
        number &&
        priceParts(value).markers.length &&
        priceParts(open.text).markerOnly &&
        !isCurrencyMarker(open.text)
      ) &&
      (marker || (!hasNumber && (number || /^[+−-]$/.test(cell.text))))
    ) {
      open.text += " " + cell.text;
      open.sources.push(...cell.sources);
      hasNumber ||= number;
      continue;
    }
    open = undefined;
    const part = { text: cell.text, sources: [...cell.sources] };
    out.push(part);
    if (key || marker || number) {
      open = part;
      hasNumber = /\d/.test(value);
    }
  }
  return out;
}
