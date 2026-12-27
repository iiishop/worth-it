import { sameBaseline, continuesValue } from "./receiptLayout";
import type { OcrLine } from "./orderScreenshotTypes";

// A cell may span several boxes (receiptLayout) or be one of several
// independent roles printed in a single box. Empty cells are barriers.
export type PriceCell = { text: string; sources: OcrLine[] };

function adjacent(left: PriceCell, right: PriceCell) {
  const a = left.sources.at(-1)!,
    b = right.sources[0];
  if (a === b || (!a.box.height && !b.box.height)) return true;
  const h = Math.max(a.box.height, b.box.height);
  if (sameBaseline(a, b)) return b.box.x - a.box.x - a.box.width <= h;
  if (continuesValue(left, right)) return true;
  // A sparse share sheet may space aligned rows up to four line heights apart.
  return (
    Math.abs(b.box.x - a.box.x) < h &&
    b.box.y - a.box.y <= 4 * h + Number.EPSILON
  );
}

// The layout accepts unsupported annotations too. A foreign amount still
// owns its business role even if it cannot populate the target currency.
const token =
  /\([^()\d]+\)|[a-z]{3}(?:\/[a-z]{3})*|[\p{Script=Han}]{1,4}[元圆币镑]|円|元|\p{Sc}|\d[\d,.]*/giu;
export function priceParts(value: string) {
  const text = value.replace(/^[:\s]*[-−]?/, "");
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
export function assemblePrices(cells: PriceCell[], role: RegExp) {
  const out: PriceCell[] = [];
  let open: PriceCell | undefined;
  let hasNumber = false;
  for (const cell of cells) {
    const key = cell.text.match(role)?.[0];
    const value = cell.text.slice(key?.length ?? 0);
    const { markerOnly: marker, digits } = priceParts(value);
    const number = !!digits;
    if (
      !key &&
      open &&
      adjacent(open, cell) &&
      (marker || (!hasNumber && number))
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
