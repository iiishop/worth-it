import type { OcrLine } from "../orderScreenshotTypes";
import { principalClause } from "./settlement";
import { fulfillment } from "./outcome";
import { day } from "../../domain/model";
import { itemRows } from "../productSlot";
import { baselines, linked, sameBaseline, type Field } from "../receiptLayout";
import { amount, priceParts } from "../priceLayout";
import {
  isCurrencyMarker,
  comparableAmounts,
  orderCurrency,
  explicitUnit,
} from "../screenshotPrice";
import { toFen } from "../shareText";
import {
  completed,
  refundSubject,
  actual,
  declaration,
  conditionalRows,
  due,
  obligation,
  merchantLabel,
  productPayment,
  receiptTitle,
  documentUnit,
  keyPattern,
  monetaryRows,
  perUnit,
  prominentQuote,
  roleOf,
  timestamp,
  type Role,
} from "./fields";
import type { PaymentVeto } from "../payment";

// Parse calendar parts explicitly. Never ask Date.parse to guess a locale.
const months = new Map<string, number>();
for (const month of ["short", "long"] as const) {
  const fmt = new Intl.DateTimeFormat("en", { month, timeZone: "UTC" });
  for (let m = 0; m < 12; m++)
    months.set(fmt.format(Date.UTC(2000, m, 1)).toLowerCase(), m + 1);
}
export const date =
  /((?:19|20)\d{2})[-./年](\d{1,2})[-./月](\d{1,2})日?(?!\d)|\b(?:(\d{1,2})[\/.-](\d{1,2})|([a-z]+)\.?\s+(\d{1,2})|(\d{1,2})\s+([a-z]+)\.?)(?:[\/.-]|,?\s+)((?:19|20)\d{2})\b/i;
const supplement =
  /^(?:(?:本月|上月|当月|年度|季度|月度|本年|今日)?(?:消费|账单|交易|支出|支付|收支)(?:分析|统计|汇总)|往来记录|历史(?:记录|交易|订单)|相关推荐|(?:spending|payment|transaction|order|monthly|annual)(?:summary|history|analysis))[:：]?$/i;

// Cut the page once, before amount, title and merchant extraction diverge.
export function receiptBody(rows: OcrLine[]) {
  let started = false;
  const body: OcrLine[] = [];
  const bands = rows.some((r) => !r.box)
    ? rows.map((r) => [r])
    : baselines(rows);
  for (const band of bands) {
    const text = band
      .map((r) => r.text)
      .join("")
      .normalize("NFKC")
      .replace(/\s/g, "");
    if (started && supplement.test(text)) return body;
    body.push(...band);
    if (
      date.test(text) ||
      /\d{1,2}:\d{2}/.test(text) ||
      (keyPattern.test(text) && /\d/.test(text)) ||
      priceParts(text).digits
    )
      started = true;
  }
  return rows;
}

function calendar(match: RegExpMatchArray) {
  if (match[1]) return [match[1], match[2], match[3]];
  if (match[4]) {
    const a = Number(match[4]),
      b = Number(match[5]);
    if (a <= 12 && b <= 12 && a !== b) return;
    return [
      match[10],
      ...(a > 12 ? [match[5], match[4]] : [match[4], match[5]]),
    ];
  }
  const month = months.get((match[6] ?? match[9]).toLowerCase());
  if (month) return [match[10], String(month), match[7] ?? match[8]];
}
// The date and the amount can be two independent fields in one event.
// Keep the box intact so that privacy and review coordinates agree.
export function datePrefix(text: string) {
  const index = text.search(date);
  if (index <= 0) return;
  const prefix = text.slice(0, index);
  if (
    !/\s{2,}$/.test(prefix) ||
    timestamp.test(prefix) ||
    /送达|发货|截止|预售|配送|有效|到期|物流|预计|退款|退回|时间|日期/.test(
      prefix,
    )
  )
    return;
  return prefix.trim();
}
function financialFragment(row: OcrLine) {
  const text = row.text,
    match = text.match(date);
  if (!match) return text;
  const after = text
    .slice(match.index! + match[0].length)
    .replace(/^[T\s]*(?:\d{1,2}:\d{2}(?::\d{2})?)?\s*/, "");
  const before = text.slice(0, match.index).trim();
  return [before, after]
    .filter((t) => keyPattern.test(t) && !timestamp.test(t))
    .join(" ");
}
function dates(rows: OcrLine[], visible: Set<OcrLine>) {
  const options = rows
    .flatMap((r, i) => {
      if (!visible.has(r)) return [];
      const text = r.text.replace(
        /(\d{4}[-./年]\d\d?[-./月]\d\d)(?=\d\d:\d\d)/,
        "$1 ",
      );
      const match = text.match(date);
      if (!match) return [];
      const parts = calendar(match);
      if (!parts) return [];
      const prev = rows[i - 1],
        next = rows[i + 1];
      // A date and the modifiers of its event can occupy separate
      // boxes. Stop at the first complete financial role on this line.
      let fragment = financialFragment(r);
      if (!fragment) {
        let suffix = "";
        for (
          let j = i + 1;
          rows[j] && visible.has(rows[j]) && sameBaseline(r, rows[j]);
          j++
        ) {
          suffix += rows[j].text;
          if (keyPattern.test(suffix)) {
            fragment = suffix;
            break;
          }
        }
      }
      if (refundSubject.test(fragment)) return [];
      const prefix = datePrefix(text) ? "" : text.slice(0, match.index).trim();
      const label =
        (actual.test(fragment) ? fragment : "") ||
        prefix ||
        (prev && visible.has(prev) && linked(prev, r) && !date.test(prev.text)
          ? prev.text
          : "");
      if (
        /预计|送达|发货|预售|促销|截止|配送|物流|有效期|到期|退款|deliver|shipping|expiry|estimated|refund/i.test(
          label,
        )
      )
        return [];
      const rank = /付款|支付|paid|payment/i.test(label)
        ? 4
        : /成交|交易|消费|结算|结账|记账|收款/.test(label)
          ? 3
          : /下单|拼单|购买|创建|开单|出票|order/i.test(label)
            ? 2
            : 1;
      if (rank === 1 && prefix && !timestamp.test(prefix)) return [];
      const iso = [
        parts[0],
        parts[1].padStart(2, "0"),
        parts[2].padStart(2, "0"),
      ].join("-");
      if (!day.safeParse(iso).success) return [];
      const tail =
        text.slice(match.index! + match[0].length).trim() ||
        (next && visible.has(next) && linked(r, next) ? next.text : "");
      const time = tail
        .replace(/^(?:T|\(\s*(?:星期|周)[一二三四五六日天]\s*\))\s*/i, "")
        .match(/^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?(?![:\d])/);
      return [
        {
          rank,
          purchaseDate: iso,
          occurredTime: time
            ? time[1].padStart(2, "0") + ":" + time[2]
            : undefined,
        },
      ];
    })
    .sort((a, b) => b.rank - a.rank);
  const best = options[0];
  if (!best || (best.rank === 1 && options.length > 1))
    return { purchaseDate: null };
  return {
    purchaseDate: best.purchaseDate,
    occurredTime: best.occurredTime,
  };
}
const tier: Record<Role, number> = {
  unlabelled: 1,
  total: 2,
  due: 2,
  offer: 3,
  current: 4,
  actual: 6,
  basket: 6,
  nominal: 5,
  success: 6,
  item: 0,
  original: 0,
  benefit: 0,
  shipping: 0,
  net: 0,
  refund: 0,
  other: 0,
};
export const debit =
  /^[-−]\s*(?:[A-Z]{3}|(?:[A-Z]{2})?\p{Sc})?\s*[\d,.]+\s*(?:元|[A-Z]{3})?$/iu;
// A limitation annotates a price within its own block, never a different
// price in the next plan. An intervening line (including a mask) ends it.
function limitations(
  rows: OcrLine[],
  visible: Set<OcrLine>,
  sources: OcrLine[],
) {
  return rows.filter(
    (r, i) =>
      visible.has(r) &&
      perUnit(r.text) &&
      sources.some((s) => {
        if (s === r || sameBaseline(s, r)) return true;
        if (/\d/.test(r.text) || Math.abs(rows.indexOf(s) - i) !== 1)
          return false;
        const [top, bottom] = r.box.y < s.box.y ? [r, s] : [s, r];
        return (
          bottom.box.y - top.box.y <=
            4 * Math.max(top.box.height, bottom.box.height) &&
          Math.max(top.box.x, bottom.box.x) <
            Math.min(top.box.x + top.box.width, bottom.box.x + bottom.box.width)
        );
      }),
  );
}
// A financial description may precede one value. Require the whole
// suffix to parse and reject additional numbers, percentages and units.
// This is independent of the ranking of a field as a purchase price.
function fieldAmount(
  value: string,
  role: Role,
  declared: boolean,
  match: RegExpMatchArray | null,
) {
  const parsed = priceParts(value);
  if (parsed.digits || role === "unlabelled") return parsed;
  const evidence = [
    "original",
    "shipping",
    "benefit",
    "refund",
    "net",
    "due",
  ].includes(role);

  if (
    evidence &&
    match &&
    match.index &&
    !/[\d\p{Sc}]/u.test(value.slice(0, match.index)) &&
    !value.slice(match.index + match[0].length).trim()
  )
    return priceParts(match[0]);
  if (evidence && declared && !/\b[A-Z]{3}\b/.test(value)) {
    const scalar = value.match(/^[^\d\p{Sc}]+?\s+([+−-]?\s*\d[\d,.]*)$/u);
    if (scalar) return priceParts(scalar[1]);
  }
  return parsed;
}
export function analyzeDocument(
  rows: OcrLine[],
  visible: Set<OcrLine>,
  fields: Field[],
  masked: ReadonlySet<OcrLine>,
  veto?: PaymentVeto,
  paidFields: Field[] = [],
) {
  const blocked = new Set(rows.filter((r) => !visible.has(r)));
  const { unit, unitConflict } = documentUnit(rows, blocked);
  const conditional = conditionalRows(rows, masked);
  const bands = baselines(rows);
  // A bare integer beside a dated heading is not a monetary cell.
  // Remove it before vertical matching can attach a payment label.
  const badges = new Set(
    bands.flatMap((band) =>
      band.some((r) => date.test(r.text)) &&
      !band.some((r) => keyPattern.test(r.text))
        ? band.filter((r) => /^\d+$/.test(r.text))
        : [],
    ),
  );
  const table = itemRows(bands, unit);
  const itemCells = new Set(
    [...table].flatMap(([row, entry]) => [...entry.header, ...row]),
  );
  // A numeric member of a summary band can survive a privacy
  // boundary, but only as a value bound to a visible financial role.
  const cells = monetaryRows(
    rows,
    (r) =>
      !badges.has(r) &&
      !itemCells.has(r) &&
      !conditional.has(r) &&
      (visible.has(r) || (!masked.has(r) && !!priceParts(r.text).digits)) &&
      (!date.test(r.text) || !!financialFragment(r)),
    financialFragment,
  );
  const singleItem =
    rows.filter((r) => visible.has(r) && productPayment.test(r.text)).length ===
    1;
  // A consumption amount on its own is nominal. On an itemized
  // receipt with a separate settlement it is the gross amount.
  const itemized = cells.some((c) =>
    ["actual", "total", "basket"].includes(
      roleOf(c.text.match(keyPattern)?.[0] ?? ""),
    ),
  );
  const completion = fields.filter(
    (f) =>
      !f.masked &&
      !f.sources.some((r) => conditional.has(r)) &&
      completed.test(f.key + f.value),
  );
  const settled =
    completion.length > 0 ||
    paidFields.some((f) =>
      f.sources.every(
        (s) =>
          !conditional.has(s) ||
          principalClause(s.text) !== s.text ||
          /[（(]/.test(s.text),
      ),
    );
  // Occupancy is a property of the source boxes, not of the chosen
  // price. Losing bids and incomplete fields cannot become titles.
  const consumed = new Set([
    ...blocked,
    ...conditional,
    ...badges,
    ...itemCells,
  ]);
  for (const row of visible) {
    const t = row.text;
    if (
      date.test(t) ||
      timestamp.test(t) ||
      /^\d{1,2}:\d{2}/.test(t) ||
      declaration.test(t) ||
      isCurrencyMarker(t) ||
      fulfillment.test(t) ||
      completed.test(t) ||
      obligation.test(t)
    )
      consumed.add(row);
  }
  const detached = new Set(
    fields.filter((f) => f.zone === "footer").flatMap((f) => f.sources),
  );
  let interrupted = 0,
    open: OcrLine | undefined;
  const firstBarrier = rows.findIndex((r) => blocked.has(r));
  const protectedTail = new Set(
    firstBarrier < 0 ? [] : rows.slice(firstBarrier),
  );
  // Keep unresolved observations in their tier. Missing digits on an
  // actual charge must not silently promote the next nominal amount.
  const counted = /(?:[×xX*]\s*\d+|\d+\s*(?:件|份|个))$/;
  const itemNeighbour = (sources: OcrLine[]) => {
    const index = rows.indexOf(sources.at(-1)!);
    return [rows[index - 1], rows[index + 1]].some(
      (r) => r && visible.has(r) && counted.test(r.text),
    );
  };
  // An unknown key has no lexical role. The minus sign and the
  // adjacent column or gross amount distinguish an adjustment from
  // a wallet debit. Keep the original boxes and only parse the value.
  const classified = cells.map((cell) => {
    const key = cell.text.match(keyPattern)?.[0] ?? "";
    const role: Role =
      singleItem && productPayment.test(key)
        ? "actual"
        : /^消费(?:金额|总额)$/.test(key) && !itemized
          ? "nominal"
          : roleOf(key);
    return { ...cell, key, role };
  });
  const principal = prominentQuote([...visible], classified);
  const gross = classified.filter((c) => c.role === "original");
  const hasGross =
    gross.length > 0 ||
    (table.size > 0 && classified.some((c) => c.role === "total"));
  // A wallet's standalone signed posting can accompany a separate
  // saving, or precede a timestamped breakdown. Neither a
  // timestamp by itself nor a difference between prices is a debit.
  const hasBenefit = classified.some((c) => c.role === "benefit");
  const walletContext =
    gross.length === 1 &&
    /^(?:订单|消费)(?:金额|总额)$/.test(gross[0].key) &&
    (hasBenefit ||
      fields.some(
        (f) => !f.masked && /^(?:付款|支付)(?:时间|日期)/.test(f.key),
      ));
  // A positive, unnamed amount in the breakdown is an observation,
  // never a payment. Keep both cells until the equation can be checked.
  const basisIndex = classified.findIndex(
    (c) => c.role === "original" || c.role === "total",
  );
  const chargeIndex = classified.findIndex(
    (c, i) =>
      i > basisIndex && ["actual", "basket", "nominal"].includes(c.role),
  );
  function breakdown(index: number) {
    if (
      basisIndex < 0 ||
      index <= basisIndex ||
      (chargeIndex >= 0 && index >= chargeIndex)
    )
      return;
    const cell = classified[index];
    if (cell.role !== "unlabelled" || detached.has(cell.sources[0])) return;
    const previous = classified[index - 1];
    const above = previous.sources[0].box,
      below = cell.sources[0].box;
    const stacked =
      below.y > above.y &&
      below.y - above.y <= 3 * Math.max(above.height, below.height) &&
      Math.min(above.x + above.width, below.x + below.width) >
        Math.max(above.x, below.x);
    const split =
      previous.role === "unlabelled" &&
      (sameBaseline(previous.sources[0], cell.sources[0]) || stacked) &&
      visible.has(previous.sources[0]) &&
      /^\p{L}+[:：]?$/u.test(previous.text);
    const inline = cell.text.match(
      /^(\p{L}+?)[:：\s]*(?=(?:[A-Z]{2}\p{Sc}|[A-Z]{3}\s*|\p{Sc})?\d)(.+)$/u,
    );
    const label = split ? previous.text : inline?.[1];
    const scalar = split ? cell.text : inline?.[2];
    if (
      !label ||
      !scalar ||
      isCurrencyMarker(label) ||
      completed.test(label) ||
      /(?:编号|序号|单号|数量|件数|笔数|积分|余额|时间|日期|比例|税率|页码)$/.test(
        label,
      ) ||
      obligation.test(label) ||
      refundSubject.test(label) ||
      merchantLabel.test(label) ||
      timestamp.test(label) ||
      actual.test(label) ||
      due.test(label) ||
      /[+−-]/.test(scalar) ||
      !priceParts(scalar).digits
    )
      return;
    return {
      scalar,
      sources: split ? [...previous.sources, ...cell.sources] : cell.sources,
    };
  }
  const entries = classified.flatMap((cell, index) => {
    const { text, key } = cell;
    let { role, sources } = cell;
    if (!key && !visible.has(sources[0])) return [];
    let value = text.slice(key.length).replace(/^[:\s]+/, "");
    const sign = value.search(/[-−]/);
    if (
      !detached.has(sources[0]) &&
      (!key || (role === "success" && sources.length > 1)) &&
      sign >= 0
    ) {
      const prefix = value.slice(0, sign).trim();
      const inline =
        /^\p{L}+[:：]?$/u.test(prefix) && !isCurrencyMarker(prefix);
      const pair =
        !inline &&
        !key &&
        [classified[index - 1], classified[index + 1]].find(
          (peer) =>
            peer &&
            peer.role === "unlabelled" &&
            visible.has(peer.sources[0]) &&
            sameBaseline(peer.sources[0], sources[0]) &&
            /^\p{L}+[:：]?$/u.test(peer.text) &&
            !isCurrencyMarker(peer.text),
        );
      const numeric = inline ? value.slice(sign) : value;
      // Only a separate, signed currency posting may compete in this
      // context. A dated subtotal and a plain reduction are insufficient.
      const walletPosting =
        walletContext &&
        // A reduction below the subtotal is not itself proof of payment.
        (settled || index < basisIndex || hasBenefit) &&
        debit.test(numeric) &&
        priceParts(numeric).markers.length > 0;
      if (
        priceParts(numeric).digits &&
        (inline || pair || (hasGross && !walletPosting))
      ) {
        role = "benefit";
        value = numeric;
        if (pair) sources = [...pair.sources, ...sources];
      }
    }
    const adjustment = breakdown(index);
    if (adjustment) {
      value = adjustment.scalar;
      sources = adjustment.sources;
    }
    const match = value.match(amount);
    const parts = fieldAmount(value, role, !!unit, match);
    const raw =
      parts.digits ??
      ((match?.index === 0 && tier[role] > 0) ||
      role === "unlabelled" ||
      role === "current" ||
      role === "offer"
        ? (match?.[1] ?? match?.[2])
        : undefined);
    const cents = toFen(raw);
    const negative =
      /^[-−]/.test(value) || /[-−]\s*$/.test(value.slice(0, match?.index));
    const signed =
      (role === "unlabelled" || role === "success") && debit.test(value);
    const free =
      !key && !parts.markers.length && !match && !/^\d+\.\d\d$/.test(text);
    if (key || parts.digits) for (const row of sources) consumed.add(row);
    let rank = role === "unlabelled" && cell === principal ? 2 : tier[role];
    if (role === "unlabelled" && open && sameBaseline(open, sources[0]))
      return [];
    if (role === "unlabelled") {
      if (
        adjustment ||
        detached.has(sources[0]) ||
        (signed && protectedTail.has(sources[0])) ||
        (!signed && (free || itemNeighbour(sources)))
      )
        rank = 0;
    } else if (negative && !signed && cents !== undefined) rank = 0;
    if (
      role === "success" &&
      sources.length > 1 &&
      !sameBaseline(sources[0], sources.at(-1)!)
    ) {
      // A standalone completion notice can introduce a price list.
      // Its neighbouring debit must agree with other settlement facts.
      rank = signed ? 1 : itemNeighbour(sources) ? 0 : tier.nominal;
    }
    if (key && !completed.test(text) && !/\d/.test(value)) {
      interrupted = Math.max(interrupted, rank);
      open = sources[0];
    }
    const unresolved =
      parts.markerOnly ||
      raw ||
      (["actual", "nominal"].includes(role) && !completed.test(text));
    if (cents === undefined && !(rank && key && unresolved)) return [];
    const currency =
      orderCurrency(parts) ??
      (unit && orderCurrency({ ...parts, markers: [...parts.markers, unit] }));
    return [
      {
        key,
        role,
        possibleSaving: !!adjustment,
        sources,
        rank,
        cents,
        unit:
          currency ??
          (cents === undefined && !/\d/.test(value)
            ? explicitUnit(
                parts.markers.length || !unit ? parts.markers : [unit],
              )
            : undefined),
        markers: parts.markers,
        signed,
        hasValue: !!value,
        multiple:
          [...text.matchAll(new RegExp(amount.source, "giu"))].filter(
            (m) => !/[-−]\s*$/.test(text.slice(0, m.index)),
          ).length > 1,
      },
    ];
  });
  // Only one unassigned row can complete an independently observed
  // settlement. Never solve for a missing charge, amount or currency.
  const unknown = entries.filter((e) => e.possibleSaving);
  const bases = entries.filter(
    (e) => e.role === "original" || e.role === "total",
  );
  const charges = entries.filter(
    (e) =>
      e.role === "actual" ||
      e.role === "basket" ||
      e.role === "nominal" ||
      e.signed,
  );
  const components = entries.filter(
    (e) => e.role === "shipping" || e.role === "benefit",
  );
  let adjustmentConflict = false;
  if (
    unknown.length &&
    bases.length === 1 &&
    charges.length === 1 &&
    !entries.some(
      (e) => e.role === "due" || e.role === "refund" || e.role === "net",
    )
  ) {
    const [base] = bases,
      [paid] = charges,
      [candidate] = unknown;
    const terms = [base, paid, ...components, ...unknown];
    if (
      paid.cents !== undefined &&
      base.cents !== undefined &&
      !paid.signed &&
      !paid.multiple &&
      (paid.role === "actual" || paid.role === "basket")
    ) {
      const expected = components.reduce(
        (n, e) => n + (e.role === "shipping" ? 1 : -1) * (e.cents ?? 0),
        base.cents,
      );
      const valid =
        unknown.length === 1 &&
        candidate.cents &&
        !unitConflict &&
        paid.unit &&
        comparableAmounts(...terms, { markers: [paid.unit] }) &&
        expected - candidate.cents === paid.cents;
      if (valid) {
        candidate.role = "benefit";
        base.role = "original";
        base.rank = 0;
      } else adjustmentConflict = true;
    }
  }
  // A subtotal in an itemized receipt precedes deductions and a
  // separate collected amount. A bare total is never proof of payment.
  const subtotal = entries.filter((e) => e.role === "total");
  const receipt = [...visible].some((r) => receiptTitle.test(r.text));
  const collected = entries.find(
    (e) => e.role === "actual" && (receipt || e.key.startsWith("实收")),
  );
  const receiptTable = !!collected && table.size > 0;
  if (
    receiptTable &&
    subtotal.length === 1 &&
    !entries.some((e) => e.role === "original") &&
    entries.some(
      (e) =>
        e.role === "benefit" &&
        entries.indexOf(e) > entries.indexOf(subtotal[0]) &&
        entries.indexOf(e) < entries.indexOf(collected),
    )
  ) {
    subtotal[0].role = "original";
    subtotal[0].rank = 0;
  }
  const observations = entries.flatMap((e) =>
    e.cents === undefined ? [] : [{ ...e, cents: e.cents }],
  );
  const charge = observations.some(
    (e) =>
      e.rank > 0 &&
      (e.signed || ["actual", "nominal", "basket", "success"].includes(e.role)),
  );
  // Once a breakdown continues below a total, a later status without
  // its own charge cannot promote that subtotal to the amount paid.
  const adjustmentOnly =
    !charge &&
    !entries.some((e) => e.rank && e.cents === undefined) &&
    (unknown.length > 0 ||
      (observations.some((o) => o.role === "benefit") &&
        !observations.some((o) => o.role === "total")));
  const paymentProof =
    (settled && !adjustmentOnly) ||
    observations.some(
      (e) =>
        e.rank > 0 &&
        (e.signed || ["actual", "success", "basket"].includes(e.role)),
    );
  const request =
    observations.find((o) => o.role === "due") ??
    fields.find((f) => !f.masked && due.test(f.key + f.value));
  const returned = observations.find(
    (e) =>
      e.role === "refund" &&
      !e.sources.some((s) => /(?:如何|申请|规则|指南|帮助)/.test(s.text)),
  );
  const outstanding = rows.find(
    (r) =>
      visible.has(r) &&
      !merchantLabel.test(r.text) &&
      /^[a-z]/i.test(r.text) &&
      obligation.test(r.text),
  );
  const rejected =
    veto ??
    (outstanding
      ? { code: "unpaid" as const, sources: [outstanding] }
      : undefined) ??
    (returned
      ? { code: "refunded" as const, sources: returned.sources }
      : request && !paymentProof
        ? { code: "unpaid" as const, sources: request.sources }
        : undefined);
  const competingClaim = observations.some(
    (o) =>
      o.signed ||
      o.role === "original" ||
      o.role === "nominal" ||
      o.role === "success",
  );
  const eligible = entries.filter(
    (e) =>
      e.rank > 0 &&
      (e.cents !== undefined ||
        competingClaim ||
        e.markers.length ||
        e.hasValue),
  );
  const best = Math.max(0, ...eligible.map((e) => e.rank));
  const winners = eligible.filter((e) => e.rank === best || e.signed);
  const first = winners[0];
  const conflict =
    adjustmentConflict || winners.some((e) => e.cents !== first.cents);
  const unprovenTotal = (!settled || adjustmentOnly) && first?.role === "total";
  const purchasePriceCents =
    conflict || unprovenTotal ? null : (first?.cents ?? null);
  const priceCurrency =
    !conflict &&
    (interrupted < best || (settled && first?.cents === undefined)) &&
    winners.every((e) => e.unit === first.unit)
      ? first?.unit
      : undefined;
  // A basket may have a labelled total with no actual-payment field.
  // Never promote a unit price, quote, or conflicting total into it.
  const totals = eligible.filter((e) =>
    ["basket", "actual", "success", "nominal", "total"].includes(e.role),
  );
  const orderTotal =
    totals.length === 1 && !totals[0].multiple ? totals[0].cents : undefined;
  const payments = observations
    .filter((e) => e.rank > 0)
    .map((e) => ({
      rank: e.rank,
      multiple: e.multiple,
      box: e.sources.find((l) => /\d/.test(l.text))!.box,
    }));
  const limits = first
    ? limitations(rows, visible, first.sources)
    : [...visible].filter((r) => perUnit(r.text));
  const completionSources = completion.flatMap((f) => f.sources);
  const incomplete = winners
    .filter((e) => e.cents === undefined)
    .flatMap((e) => e.sources);
  return {
    adjustmentConflict,
    nameSources: new Set<OcrLine>(),
    completionSources,
    incomplete,
    ...dates(rows, visible),
    unit,
    unitConflict,
    visible: [...visible],
    bands,
    table,
    receiptTable,
    consumed,
    observations,
    orderTotal,
    settled: settled && !adjustmentOnly,
    charge,
    rejected,
    purchasePriceCents,
    priceCurrency,
    payments,
    limits,
  };
}
export type DocumentFacts = ReturnType<typeof analyzeDocument>;
