import { baselines } from "../receiptLayout";
import { assemblePrices, priceParts, type PriceCell } from "../priceLayout";
import type { OcrLine } from "../orderScreenshotTypes";

// Spans in the same OCR box share geometry but stay separate financial
// roles. Assemble numeric fragments before assigning roles. Only unresolved
// labels and unclaimed numeric cells can form vertical pairs.
type Slot = {
  cell: PriceCell;
  band: number;
  line: OcrLine;
  notice: boolean;
  deduction: boolean;
  number: boolean;
  open: boolean;
};
type Edge = {
  from: Slot;
  to: Slot;
  distance: number;
  offset: number;
  peers: number;
};
function alignment(a: OcrLine["box"], b: OcrLine["box"]) {
  const overlap = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const em = Math.max(a.height, b.height);
  const delta = Math.min(
    ...[0, 0.5, 1].map((k) => Math.abs(a.x - b.x + k * (a.width - b.width))),
  );
  if (overlap <= 0 && delta > em) return;
  return delta / Math.max(em, Math.min(a.width, b.width), Number.EPSILON);
}
export function columnPeer(key: OcrLine, row: OcrLine[]) {
  const matches = row
    .flatMap((r) => {
      const delta = alignment(key.box, r.box);
      return delta === undefined ? [] : [{ delta, r }];
    })
    .sort((a, b) => a.delta - b.delta);
  return matches[0]?.delta === matches[1]?.delta ? undefined : matches[0]?.r;
}
function verticalEdges(bands: Slot[][]) {
  const edges: Edge[] = [];
  for (const [i, row] of bands.entries()) {
    for (const from of row) {
      if (!from.open) continue;
      for (const dir of [1, -1]) {
        for (let j = i + dir; bands[j]; j += dir) {
          const a = from.line.box;
          const visible = bands[j].flatMap((to) => {
            const b = to.line.box;
            const offset = alignment(a, b);
            if (offset === undefined) return [];
            const distance =
              Math.abs(a.y - b.y) /
              Math.max(a.height, b.height, Number.EPSILON);
            return [{ from, to, distance, offset, peers: 0 }];
          });
          // A non-overlapping band belongs to a different column. A
          // masked cell or another label in this column is a hard stop.
          if (!visible.length) continue;
          // Spans from one box are ordered lexically, not competing
          // columns. Only its boundary span is adjacent to this label.
          const adjacent = new Map<OcrLine, Edge>();
          for (const edge of dir === 1 ? visible : visible.reverse())
            if (!adjacent.has(edge.to.line)) adjacent.set(edge.to.line, edge);
          const ranked = [...adjacent.values()].sort(
            (a, b) => a.offset - b.offset,
          );
          const best = ranked[0];
          if (
            best.distance <= 4 + Number.EPSILON &&
            best.to.number &&
            ranked[1]?.offset !== best.offset
          )
            edges.push(best);
          break;
        }
      }
    }
  }
  // A repeated row of labels and corresponding values is stronger than
  // a single neighbouring amount. Prefer the dominant axis within a band.
  const axis = (a: Slot, b: Slot) =>
    Math.min(a.band, b.band) + ":" + Math.max(a.band, b.band);
  const pairs = new Map<string, Set<Slot>>();
  for (const { from, to } of edges) {
    const key = axis(from, to);
    const matches = pairs.get(key) ?? new Set<Slot>();
    matches.add(to);
    pairs.set(key, matches);
  }
  for (const edge of edges)
    edge.peers = pairs.get(axis(edge.from, edge.to))!.size;
  return edges;
}
export function bindPrices(
  cells: PriceCell[],
  keyPattern: RegExp,
  classify: (key: string) => { notice: boolean; deduction: boolean },
) {
  const byLine = new Map<OcrLine, PriceCell[]>();
  for (const c of cells) {
    const line = c.sources[0];
    const row = byLine.get(line) ?? [];
    row.push(c);
    byLine.set(line, row);
  }
  if (!cells.some((c) => c.sources[0].box.height))
    return assemblePrices(cells, keyPattern);
  const bands = baselines([...byLine.keys()]).map((lines, band) => {
    const runs = assemblePrices(
      lines.flatMap((l) => byLine.get(l)!),
      keyPattern,
      true,
    );
    return runs.map<Slot>((cell) => {
      const key = cell.text.match(keyPattern)?.[0] ?? "";
      const tail = cell.text.slice(key.length).replace(/^[:\s]+/, "");
      const parts = priceParts(tail);
      return {
        cell,
        band,
        line: cell.sources[0],
        ...classify(key),
        number: !key && !!parts.digits,
        open: !!key && (!tail || parts.markerOnly),
      };
    });
  });
  // A vertical pair can compete with a wide horizontal one. Count
  // aligned pairs in both directions across adjacent bands. This keeps
  // mirrored, independent columns together even across a wide gutter.
  // A number with a damaged unit still occupies its horizontal
  // slot. Do not steal a neighbouring column's intact amount instead.
  for (const row of bands)
    for (const [i, key] of row.entries()) {
      const next = row[i + 1];
      if (
        key.open &&
        next &&
        !next.open &&
        !next.number &&
        /\d/.test(next.cell.text)
      )
        key.open = false;
    }
  const edges = verticalEdges(bands).filter(
    ({ from, to }) =>
      from.band < to.band || from.deduction || !/^[-−]/.test(to.cell.text),
  );
  for (const row of bands) {
    const across: Edge[] = [];
    for (const [i, from] of row.entries()) {
      const to = row[i + 1];
      if (!from.open || !to?.number) continue;
      across.push({ from, to, offset: 0, distance: 0, peers: 0 });
    }
    for (const pair of across) edges.push({ ...pair, peers: across.length });
  }
  // Resolve one-to-one constraints before direction tie breaks. This
  // also handles alternating value/label stacks in either orientation.
  const degree = new Map<Slot, number>();
  for (const { from, to } of edges)
    for (const slot of [from, to])
      degree.set(slot, (degree.get(slot) ?? 0) + 1);
  const priority = (e: Edge) => degree.get(e.from)! + degree.get(e.to)!;
  edges.sort(
    (a, b) =>
      b.peers - a.peers ||
      Number(a.from.notice) - Number(b.from.notice) ||
      Number(b.from.band === b.to.band) - Number(a.from.band === a.to.band) ||
      a.offset - b.offset ||
      priority(a) - priority(b) ||
      Math.round(100 * a.distance) - Math.round(100 * b.distance) ||
      Number(a.from.band > a.to.band) - Number(b.from.band > b.to.band),
  );
  const used = new Set<Slot>();
  const resolved = new Map<Slot, PriceCell>();
  for (const { from, to } of edges) {
    if (used.has(to) || resolved.has(from)) continue;
    used.add(to);
    resolved.set(from, {
      text: from.cell.text + " " + to.cell.text,
      sources: [...from.cell.sources, ...to.cell.sources],
    });
  }
  const result = bands
    .flat()
    .flatMap((s) => (used.has(s) ? [] : [resolved.get(s) ?? s.cell]));
  // Currency-only fragments can themselves occupy a separate line.
  // Never run the cross-line join on competing panel columns.
  if (
    bands.every((row) => row.length === 1) &&
    result.some((c) => priceParts(c.text).markerOnly)
  )
    return assemblePrices(result, keyPattern);
  return result;
}
