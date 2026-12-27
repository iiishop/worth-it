import { columnPeer } from "./ocr/spatial";
import type { DocumentFacts } from "./ocr/document";
import {
  actual,
  completed,
  current,
  offer,
  productPayment,
  productLabel,
} from "./ocr/fields";
import { baselines, sameBaseline } from "./receiptLayout";
import { amount, priceParts } from "./priceLayout";
import {
  comparableAmounts,
  orderCurrency,
  screenshotPrice,
} from "./screenshotPrice";
import { toFen } from "./shareText";
import type { OcrLine, OrderCandidate } from "./orderScreenshotTypes";
import { isPrivateOrderText, identityKey } from "./orderScreenshotPrivacy";
import { sources } from "./ocr/evidence";

export function screenContent({ text }: OcrLine) {
  return !/^(?:[\d.]+\s*)?(?:[km]b\s*\/\s*s|[345]G|LTE|Wi-?Fi|[1-9]\d?%|100%|[|!Il\s]+)$/i.test(
    text.trim(),
  );
}
export const counter = /^[xX×*]\s*\d+$/;
export const unitAmount =
  /^(?:[A-Z]{3}|(?:[A-Z]{2})?\p{Sc})\s*\d|^\d[\d.,]*\s*(?:元|[A-Z]{3})$/iu;

// Find the nearest non-overlapping title left of each price on the
// same baseline. A separate count column also supports wrapped titles.
export function productSlots(
  rows: OcrLine[],
  eligible: (line: OcrLine) => boolean,
) {
  const slots = new Map<OcrLine, { price: OcrLine; count?: OcrLine }>();
  for (const price of rows) {
    if (!unitAmount.test(price.text)) continue;
    const { x, y, height } = price.box;
    const first = rows
      .filter(
        (r) =>
          eligible(r) &&
          sameBaseline(r, price) &&
          r.box.x < x &&
          r.box.x + r.box.width <= x + height,
      )
      .at(-1);
    if (!first) continue;
    const count = rows.find(
      (r) =>
        counter.test(r.text) &&
        r.box.y >= y - height &&
        r.box.y <= y + 4 * height &&
        r.box.x >= first.box.x + first.box.width,
    );
    slots.set(first, { price, count });
  }
  return slots;
}

export function productCandidates(
  titles: OcrLine[],
  rows: OcrLine[],
  total: number | undefined,
  currency: OrderCandidate["priceCurrency"],
  declared?: OrderCandidate["priceCurrency"],
) {
  const list: OrderCandidate[] = [];
  for (const [i, title] of titles.entries()) {
    const start = rows.indexOf(title);
    const end = titles[i + 1] ? rows.indexOf(titles[i + 1]) : rows.length;
    const body = rows.slice(start, end);
    const price = body.find(
      (r) => unitAmount.test(r.text) || /^单价/.test(r.text),
    );
    const marker = body.find(
      (r) => counter.test(r.text) || /^数量/.test(r.text),
    );
    if (!price && !marker) continue;
    const name = title.text.replace(/^(?:商品|物品)(?:名称)?[:\s]+/, "").trim();
    if (!name || isPrivateOrderText(name)) continue;
    const parts = priceParts(price?.text.replace(/^单价[:\s]*/, "") ?? "");
    const value = toFen(parts.digits);
    const priceCurrency =
      orderCurrency(parts) ??
      (declared &&
        orderCurrency({ ...parts, markers: [...parts.markers, declared] }));
    const sourceBoxes = sources([
      title,
      ...(price ? [price] : []),
      ...(marker ? [marker] : []),
    ]);
    list.push({
      name,
      sourceBoxes,
      priceCurrency,
      purchasePriceCents:
        marker &&
        Number(marker.text.replace(/^(?:数量[:\s]*)?[×xX*]?/, "")) !== 1
          ? null
          : (value ?? null),
    });
  }
  return allocate(list, total, currency);
}
function allocate(
  list: OrderCandidate[],
  total?: number,
  currency?: OrderCandidate["priceCurrency"],
) {
  if (list.length < 2) return;
  const allocated =
    currency !== undefined &&
    total !== undefined &&
    list.every((item) => item.purchasePriceCents !== null) &&
    list.reduce((sum, c) => sum + c.purchasePriceCents!, 0) === total &&
    list.every((c) => c.priceCurrency === currency);
  for (const item of list) {
    if (!allocated) item.purchasePriceCents = null;
    if (!allocated || !item.priceCurrency)
      item.fieldReviews = [
        {
          field: allocated ? "priceCurrency" : "purchasePriceCents",
          code: allocated ? "ambiguous_currency" : "unallocated",
          reason: allocated ? "请核对币种" : "请核对单件实际金额",
          sourceBoxes: item.sourceBoxes,
        },
      ];
  }
  return list;
}

// A price may sit under its title, in a separate labelled band, or
// next to its title. Resolve candidates before order-wide price ranking.
// A summary or repeated item keys distinguish a basket from competing
// offers for a single product.
const itemKey = new RegExp(
  "^(?:" +
    [productPayment, current, offer, /单价/].map((p) => p.source).join("|") +
    ")[:\\s]*",
);
const itemCount = /^(?:数量[:\s]*)?(?:[×xX*]\s*)?(\d+)(?:件|份|个)?$/;
const itemOption =
  /^(?:(?:规格|数量|型号|颜色|尺码)[:\s]*|[×xX*]\s*\d+$|\d+\s*(?:件|份|个)$)/;
const trailingPrice = new RegExp("(?:^|\\s)(" + amount.source + ")$", "iu");
// Read table cells before considering free-form card candidates. Join
// by ordinal only within a full row under a known schema. Preserve the
// source of a delimited row as a single box.
export function itemRows(
  bands: OcrLine[][],
  declared?: OrderCandidate["priceCurrency"],
) {
  const result = new Map<
    OcrLine[],
    { header: OcrLine[]; label: string; price: string; count?: string }
  >();
  let schema:
    | {
        header: OcrLine[];
        length: number;
        name: number;
        qty: number;
        unit: number;
        value: number;
      }
    | undefined;
  for (const band of bands) {
    const cells =
      band.length === 1
        ? band[0].text.split(/\s*[|｜]\s*/)
        : band.map((r) => r.text);
    // In a quantity/amount table the only remaining descriptive
    // column identifies the item, independent of the heading wording.
    const named = cells.findIndex((t) =>
      /^(?:商品|品名|商品名|商品名称|item|product)$/i.test(t),
    );
    const qty = cells.findIndex((t) => /^(?:数量|件数|qty|quantity)$/i.test(t));
    const unit = cells.findIndex((t) => /^(?:单价|unit price)$/i.test(t));
    const total = cells.findIndex((t) =>
      /^(?:金额|小计|实付|amount|subtotal)$/i.test(t),
    );
    const value = total < 0 ? unit : total;
    const other = cells
      .map((_, i) => i)
      .filter((i) => ![qty, unit, total].includes(i));
    const name =
      named >= 0
        ? named
        : qty >= 0 && other.length === 1 && /^\p{L}+$/u.test(cells[other[0]])
          ? other[0]
          : -1;
    if (name >= 0 && value >= 0) {
      schema = { header: band, length: cells.length, name, qty, unit, value };
      continue;
    }
    if (!schema) continue;
    const raw = cells[schema.value];
    const parts = priceParts(raw ?? "");
    if (
      cells.length !== schema.length ||
      !parts.digits ||
      !cells[schema.name]
    ) {
      schema = undefined;
      continue;
    }
    const price = schema.unit < 0 ? undefined : priceParts(cells[schema.unit]);
    const single =
      !price ||
      schema.unit === schema.value ||
      (toFen(price.digits) === toFen(parts.digits) &&
        comparableAmounts(
          price,
          parts,
          declared ? { markers: [declared] } : undefined,
        ));
    result.set(band, {
      header: schema.header,
      label: cells[schema.name],
      price: raw,
      count: single ? cells[schema.qty] : "",
    });
  }
  return result;
}
// Floating controls after an isolated payment are not product entities.
// Explicit roles or a connected title/price column supersede this guard.
export function detachedControls(
  lines: OcrLine[],
  doc: DocumentFacts,
  eligible: (s: string) => boolean,
) {
  if (lines.some((r) => /订单|购买|下单|商品|店铺|商家|商户/.test(r.text)))
    return false;
  const charge = doc.observations.find((o) => o.role === "actual");
  const titles = lines.filter((r) => eligible(r.text));
  if (!charge || titles.length < 2) return false;
  const box = charge.sources[0].box;
  const disconnected = (a: OcrLine["box"], b: OcrLine["box"]) =>
    Math.abs(a.y - b.y) > 4 * Math.max(a.height, b.height);
  return (
    titles.some((r) => r.box.y < box.y && disconnected(r.box, box)) &&
    titles.some((r) => r.box.y > box.y && disconnected(r.box, box)) &&
    !titles.some(
      (r) => r.box.x + r.box.width >= box.x && r.box.x <= box.x + box.width,
    )
  );
}

// Parallel quotes are independent offers. Require a one-to-one set
// of local titles and current prices, with no transaction or periodic
// qualifiers. They never inherit the unit or amount of another card.
export function quoteOptions(
  doc: DocumentFacts,
  title: (s: string) => boolean,
) {
  if (
    doc.rejected ||
    doc.settled ||
    doc.limits.length ||
    doc.charge ||
    doc.orderTotal !== undefined
  )
    return;
  const { bands } = doc;
  // Count roles, not successful numeric observations. A missing number
  // is still a separate offer and must not select its neighbour.
  const offers = bands.flatMap((keys, row) =>
    keys.length > 1 &&
    keys.every((r) => current.test(r.text) && doc.visible.includes(r))
      ? (quotePanel(doc, title, row) ?? [])
      : [],
  );
  if (offers.length) return offers;
}
function quotePanel(
  doc: DocumentFacts,
  title: (s: string) => boolean,
  row: number,
) {
  const { bands } = doc;
  if (row < 1) return;
  const keys = bands[row];
  const observations = keys.map((k) =>
    doc.observations.find((o) => o.role === "current" && o.sources.includes(k)),
  );
  const valuesAbove = observations.some((o) =>
    o?.sources.some((r) => bands[row - 1].includes(r)),
  );
  const headings = bands[row - (valuesAbove ? 2 : 1)];
  if (!headings || headings.length !== keys.length) return;
  const list: OrderCandidate[] = [];
  const assigned = new Set<OcrLine>();
  for (const [i, key] of keys.entries()) {
    const q = observations[i];
    const name = columnPeer(key, headings);
    if (
      !name ||
      doc.consumed.has(name) ||
      assigned.has(name) ||
      !title(name.text) ||
      isPrivateOrderText(name.text)
    )
      return;
    assigned.add(name);
    const price = q?.rank && !q.multiple ? q.cents : null;
    const sourceBoxes = sources([name, ...(q?.sources ?? [key])]);
    const item: OrderCandidate = {
      name: name.text.replace(productLabel, "").trim(),
      priceCurrency:
        doc.unitConflict || (doc.unit && doc.unit !== q?.unit)
          ? undefined
          : q?.unit,
      purchasePriceCents: price,
      sourceBoxes,
    };
    if (price === null || !item.priceCurrency)
      item.fieldReviews = [
        price === null
          ? {
              field: "purchasePriceCents",
              code: "missing",
              reason: "请核对该商品报价",
              sourceBoxes,
            }
          : {
              field: "priceCurrency",
              code: "ambiguous_currency",
              reason: "请核对该商品币种",
              sourceBoxes,
            },
      ];
    list.push(item);
  }
  return list;
}

// Count names before validating the price. An unreadable duplicate
// still makes ownership ambiguous. Preserve punctuation and word breaks.
export function matchingQuote(
  doc: DocumentFacts,
  offers: OrderCandidate[],
  targetName?: string,
) {
  const normalize = (name: string) =>
    name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  const target = normalize(targetName ?? "");
  if (!target || /(?:…|\.{2,})$/.test(target)) return;
  // A second price band without its own unambiguous headings
  // must not silently leave the first band looking unique.
  if (doc.visible.filter((r) => current.test(r.text)).length !== offers.length)
    return;
  const matches = offers.filter((o) => normalize(o.name) === target);
  if (matches.length !== 1) return;
  const selected = matches[0];
  if (
    !selected.priceCurrency ||
    selected.fieldReviews?.length ||
    screenshotPrice(selected, selected.priceCurrency) === null
  )
    return;
  return {
    name: selected.name,
    purchasePriceCents: selected.purchasePriceCents,
    priceCurrency: selected.priceCurrency,
    selectedCandidateIndex: offers.indexOf(selected),
    evidence: {
      paymentStatus: "unknown" as const,
      sourceBoxes: selected.sourceBoxes,
    },
    reviewReason: null,
    fieldReviews: undefined,
  };
}

export function cardPayments(
  rows: OcrLine[],
  doc: DocumentFacts,
  title: (text: string) => boolean,
) {
  const { bands, table } = doc;
  const visible = new Set(doc.visible);
  const labelled = rows.filter(
    (r) => visible.has(r) && productPayment.test(r.text),
  );
  const gross = doc.observations.filter(
    (o) => o.role === "original" && /合计/.test(o.key),
  );
  const summary =
    doc.observations.find(
      (o) =>
        o.cents === doc.orderTotal &&
        ["actual", "basket", "success", "total"].includes(o.role),
    ) ??
    (gross.length === 1 &&
    !doc.observations.some((o) =>
      ["benefit", "shipping", "actual", "basket", "success", "total"].includes(
        o.role,
      ),
    )
      ? gross[0]
      : undefined);
  if (
    labelled.length < 2 &&
    !summary &&
    !doc.visible.some((r) => /订单|商品(?!详情)/.test(r.text))
  )
    return;
  const list: OrderCandidate[] = [];
  function append(
    label: string,
    raw: string,
    source: OcrLine[],
    count?: string,
  ) {
    const name = label.replace(productLabel, "").trim();
    if (!name || isPrivateOrderText(name)) return;
    const parts = priceParts(raw);
    const priceCurrency =
      orderCurrency(parts) ??
      (doc.unit &&
        orderCurrency({ ...parts, markers: [...parts.markers, doc.unit] }));
    list.push({
      name,
      priceCurrency,
      sourceBoxes: sources(source),
      purchasePriceCents:
        count !== undefined && Number(count.match(itemCount)?.[1]) !== 1
          ? null
          : (toFen(parts.digits) ?? null),
    });
  }
  const financial = new Set(
    doc.observations
      .filter(
        (o) =>
          o.role !== "unlabelled" &&
          o.role !== "current" &&
          o.role !== "offer" &&
          o.role !== "item",
      )
      .flatMap((o) => o.sources),
  );
  const consumed = new Set<OcrLine>();
  const names = new Set<OcrLine>();
  const overlaps = (a: OcrLine, b: OcrLine) =>
    Math.max(a.box.x, b.box.x) <
    Math.min(a.box.x + a.box.width, b.box.x + b.box.width);
  const eligible = (r: OcrLine) =>
    visible.has(r) && !doc.consumed.has(r) && title(r.text) && !names.has(r);

  const headers = new Set([...table.values()].map((r) => r.header));
  for (const [i, band] of bands.entries()) {
    if (headers.has(band) || band.some((r) => summary?.sources.includes(r)))
      continue;
    const row = table.get(band);
    if (
      row &&
      [...row.header, ...band].every((r) => visible.has(r)) &&
      title(row.label)
    ) {
      append(row.label, row.price, band, row.count);
      continue;
    }
    for (const key of band) {
      if (!visible.has(key) || financial.has(key) || consumed.has(key))
        continue;
      const trailingCount = key.text.match(
        /\s+(?:[×xX*]\s*\d+|\d+\s*(?:件|份|个))$/,
      )?.[0];
      const stem = trailingCount
        ? key.text.slice(0, -trailingCount.length)
        : key.text;
      const suffix = stem.match(trailingPrice);
      if (suffix && suffix.index && title(key.text)) {
        const body = key.text.slice(0, suffix.index).trim();
        const count = body.match(/(?:[×xX*]\s*\d+|\d+\s*(?:件|份|个))$/)?.[0];
        const name = count ? body.slice(0, -count.length).trim() : body;
        if (title(name)) {
          append(name, suffix[1], [key], count ?? trailingCount?.trim());
          continue;
        }
      }
      const prefix = key.text.match(itemKey)?.[0];
      if (!prefix && !unitAmount.test(key.text)) continue;
      const inline = key.text.slice(prefix?.length ?? 0).trim();
      const below = (bands[i + 1] ?? []).filter(
        (r) => visible.has(r) && overlaps(key, r) && priceParts(r.text).digits,
      );
      const value = inline ? key : below.length === 1 ? below[0] : undefined;
      const previous = band[band.indexOf(key) - 1];
      const option = (bands[i - 1] ?? []).find(
        (r) => visible.has(r) && itemOption.test(r.text) && overlaps(key, r),
      );
      const above = (bands[i - (option ? 2 : 1)] ?? []).filter(
        (r) => eligible(r) && overlaps(key, r),
      );
      const heading =
        previous && eligible(previous)
          ? previous
          : above.length === 1
            ? above[0]
            : undefined;
      if (!heading) continue;
      names.add(heading);
      if (value) consumed.add(value);
      const marker = [option, ...band, ...(bands[i + 1] ?? [])].find(
        (r) =>
          r &&
          visible.has(r) &&
          itemOption.test(r.text) &&
          itemCount.test(r.text) &&
          overlaps(r, key),
      );
      append(
        heading.text,
        inline || value?.text || "",
        [
          heading,
          key,
          ...(value ? [value] : []),
          ...(option ? [option] : []),
          ...(marker ? [marker] : []),
        ],
        marker?.text,
      );
    }
  }
  if (list.length < 2 && labelled.length < 2) return;
  const total =
    doc.rejected ||
    (summary?.role === "total" && !doc.settled) ||
    labelled.length > list.length
      ? undefined
      : summary?.cents;
  const items = allocate(list, total, summary?.unit);
  return {
    items,
    currency: summary?.unit,
    total:
      doc.orderTotal ??
      (items?.every((c) => c.purchasePriceCents !== null) ? total : undefined),
  };
}

// A secondary grid repeats title and quote bands below a unique larger
// primary quote. One more amount alone is still a real conflict.
export function relatedStart(rows: OcrLine[], heading: RegExp) {
  const explicit = rows.findIndex((r) => heading.test(r.text));
  const bands = baselines(explicit < 0 ? rows : rows.slice(0, explicit));
  const quote = (r: OcrLine) =>
    current.test(r.text) || offer.test(r.text) || unitAmount.test(r.text);
  const hero = bands.findIndex((b) => b.length === 1 && quote(b[0]));
  if (hero < 0) return explicit;
  const primary = bands[hero][0];
  for (let i = hero + 1; i + 3 < bands.length; i++) {
    const [names, prices, next, more] = bands.slice(i, i + 4);
    const cols = names.length;
    if (cols < 2 || ![prices, next, more].every((b) => b.length === cols))
      continue;
    if (
      ![...prices, ...more].every(
        (r) => quote(r) && r.box.height < primary.box.height,
      )
    )
      continue;
    if (
      [prices, next, more].every((b) =>
        b.every((r, j) => Math.abs(names[j].box.x - r.box.x) < r.box.height),
      )
    )
      return rows.indexOf(names[0]);
  }
  return explicit;
}

// Only reopen an independently supported block after a private section.
// Never let an unfilled identity label lend its adjoining value to a card.
export function supportedBlocks(
  rows: OcrLine[],
  mask: Set<OcrLine>,
  eligible: (s: string) => boolean,
  spec: RegExp,
) {
  const result = new Set<OcrLine>();
  const bands = baselines(rows);
  for (const [data, { header, label }] of itemRows(bands)) {
    const cells = [...header, ...data];
    if (eligible(label) && !cells.some((c) => mask.has(c)))
      for (const r of cells) result.add(r);
  }
  for (const [i, titles] of bands.entries()) {
    const prices = bands[i + 1];
    if (titles.length < 2 || prices?.length !== titles.length) continue;
    if (
      titles.every(
        (r, j) =>
          eligible(r.text) &&
          !mask.has(r) &&
          !mask.has(prices[j]) &&
          continuation(r, prices[j]) &&
          (unitAmount.test(prices[j].text) || itemKey.test(prices[j].text)),
      )
    ) {
      for (const cell of [...titles, ...prices]) result.add(cell);
    }
  }
  let start = -1;
  for (const [i, row] of rows.entries()) {
    if (mask.has(row)) {
      start = i + 1;
      continue;
    }
    if (start < 0) continue;
    if (completed.test(row.text) && !actual.test(row.text)) {
      start = i + 1;
      continue;
    }
    const anchor =
      spec.test(row.text) || counter.test(row.text) || /^数量/.test(row.text);
    const charge =
      productPayment.test(row.text) ||
      actual.test(row.text) ||
      unitAmount.test(row.text);
    if (!anchor && !charge) continue;
    const block = rows.slice(start, i);
    const barrier = rows[start - 1];
    const before = rows.slice(0, start);
    start = -1;
    if (
      block.length < 2 ||
      /编号|单号|订单号|交易号/.test(barrier.text) ||
      identityKey(barrier.text) ||
      /^(?:收货|收件|配送|联系|联络|寄件)(?:人|信息|方式|地址)?[:\s]*$/.test(
        barrier.text.replace(/\s/g, ""),
      )
    )
      continue;
    const [heading, ...body] = block;
    if (!safeHeading(heading.text) || !body.every((r) => eligible(r.text)))
      continue;
    if (
      !anchor &&
      body.length === 1 &&
      !before.some((r) => /订单详情|订单信息/.test(r.text))
    )
      continue;
    if (!body.slice(1).every((r, j) => continuation(body[j], r))) continue;
    for (const line of [...block, row]) result.add(line);
  }
  return result;
}

function safeHeading(text: string) {
  return (
    !isPrivateOrderText(text) &&
    /^(?=.*\p{L})[\p{L}\d &·.'-]+$/u.test(text) &&
    !/\d{6}/.test(text)
  );
}
export function flowingTitle(a: OcrLine, b: OcrLine) {
  // An inset column with a free gutter has room for a thumbnail and separate heading.
  return (
    a.box.x <= 1 - a.box.x - a.box.width &&
    continuation(a, b) &&
    /[\s\d色码]/.test(b.text)
  );
}
function continuation(a: OcrLine, b: OcrLine) {
  const scale = Math.max(a.box.height, b.box.height);
  return (
    Math.abs(a.box.x - b.box.x) < scale &&
    b.box.y > a.box.y &&
    b.box.y - a.box.y <= 2.2 * scale
  );
}
export function titleRun(
  title: OcrLine,
  nearby: OcrLine[],
  candidates: OcrLine[],
  anchors: Set<OcrLine>,
  spec: RegExp,
) {
  const parts: OcrLine[] = [];
  for (const row of nearby) {
    if (unitAmount.test(row.text) || row.box.x < title.box.x - title.box.height)
      continue;
    if (
      !candidates.includes(row) ||
      anchors.has(row) ||
      spec.test(row.text) ||
      productLabel.test(row.text)
    )
      break;
    const previous = parts.at(-1) ?? title;
    const labelled = anchors.has(title) || productLabel.test(title.text);
    const independent =
      /^\p{L}*色(?:\s*[a-z]+)?$|^(?:颜色|尺码|容量)[:\s]/iu.test(row.text);
    if (!labelled && (independent || /[×*]\s*\d/.test(row.text))) break;
    if (
      !continuation(previous, row) &&
      !(
        labelled &&
        row.box.y - previous.box.y <= 3 * previous.box.height &&
        Math.abs(row.box.x - previous.box.x) < previous.box.height
      )
    )
      break;
    parts.push(row);
  }
  return parts;
}
