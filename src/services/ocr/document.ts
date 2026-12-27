import type { OcrLine } from "../orderScreenshotTypes";
import { day } from "../../domain/model";
import { linked, sameBaseline, type Field } from "../receiptLayout";
import { amount, priceParts } from "../priceLayout";
import { orderCurrency } from "../screenshotPrice";
import { toFen } from "../shareText";
import {
  completed,
  conditionalRows,
  due,
  productPayment,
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

export const date = /((?:19|20)\d{2})[-./年](\d{1,2})[-./月](\d{1,2})日?(?!\d)/;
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
      const prev = rows[i - 1],
        next = rows[i + 1];
      const prefix = text.slice(0, match.index).trim();
      const label =
        prefix ||
        (prev && visible.has(prev) && linked(prev, r) && !date.test(prev.text)
          ? prev.text
          : "");
      if (
        /预计|送达|发货|预售|促销|截止|配送|物流|有效期|到期|退款/.test(label)
      )
        return [];
      const rank = /付款|支付/.test(label)
        ? 4
        : /成交|交易|消费|结算|结账|记账|收款/.test(label)
          ? 3
          : /下单|拼单|购买|创建|开单|出票/.test(label)
            ? 2
            : 1;
      if (rank === 1 && prefix && !timestamp.test(prefix)) return [];
      const iso = [
        match[1],
        match[2].padStart(2, "0"),
        match[3].padStart(2, "0"),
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
  return { purchaseDate: best.purchaseDate, occurredTime: best.occurredTime };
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
  success: 2,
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
export function analyzeDocument(
  rows: OcrLine[],
  visible: Set<OcrLine>,
  fields: Field[],
  receipt: { takeout: boolean } | null,
  veto?: PaymentVeto,
) {
  const blocked = new Set(rows.filter((r) => !visible.has(r)));
  const unit = documentUnit(rows, blocked);
  const conditional = conditionalRows(
    rows,
    new Set(fields.filter((f) => f.masked).flatMap((f) => f.sources)),
  );
  const cells = monetaryRows(
    rows,
    (r) => !conditional.has(r) && visible.has(r) && !date.test(r.text),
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
  const principal = prominentQuote([...visible], cells);
  const settled = fields.some(
    (f) =>
      !f.masked &&
      !f.sources.some((r) => conditional.has(r)) &&
      completed.test(f.key + f.value),
  );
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
  const entries = cells.flatMap((cell) => {
    const { text, sources } = cell;
    const key = text.match(keyPattern)?.[0] ?? "";
    const role =
      singleItem && productPayment.test(key)
        ? "actual"
        : /^消费(?:金额|总额)$/.test(key) && !itemized
          ? "nominal"
          : roleOf(key);
    const value = text.slice(key.length).replace(/^[:\s]+/, "");
    const parts = priceParts(value);
    const match = value.match(amount);
    const raw =
      parts.digits ??
      (!receipt && tier[role] ? (match?.[1] ?? match?.[2]) : undefined);
    const cents = toFen(raw);
    const negative =
      /^[-−]/.test(value) || /[-−]\s*$/.test(value.slice(0, match?.index));
    const signed = (!key || role === "success") && debit.test(value);
    const free =
      !key && !parts.markers.length && !match && !/^\d+\.\d\d$/.test(text);
    let rank = cell === principal ? 2 : tier[role];
    if (!key && open && sameBaseline(open, sources[0])) return [];
    if (receipt) {
      if (!key) {
        const isolated =
          detached.has(sources[0]) || protectedTail.has(sources[0]);
        if (
          isolated ||
          (!signed && (free || (!settled && cell !== principal))) ||
          (receipt.takeout && signed)
        )
          rank = 0;
      } else if (role === "success" && receipt.takeout) rank = 0;
    } else if (negative || free || role === "success") rank = 0;
    if (key && !completed.test(text) && !/\d/.test(value)) {
      interrupted = Math.max(interrupted, rank);
      open = sources[0];
    }
    const unresolved =
      parts.markerOnly ||
      raw ||
      (receipt &&
        ["actual", "nominal"].includes(role) &&
        !completed.test(text));
    if (cents === undefined && !(rank && key && unresolved)) return [];
    const currency =
      orderCurrency(parts) ??
      (unit && orderCurrency({ ...parts, markers: [...parts.markers, unit] }));
    return [
      {
        key,
        role,
        sources,
        rank,
        cents,
        unit: currency,
        markers: parts.markers,
        signed,
        multiple:
          [...text.matchAll(new RegExp(amount.source, "giu"))].filter(
            (m) => !/[-−]\s*$/.test(text.slice(0, m.index)),
          ).length > 1,
      },
    ];
  });
  const observations = entries.flatMap((e) =>
    e.cents === undefined ? [] : [{ ...e, cents: e.cents }],
  );
  const charge = observations.some((e) =>
    ["actual", "nominal", "basket"].includes(e.role),
  );
  const paymentProof =
    settled ||
    observations.some((e) => e.role === "actual" || e.role === "basket");
  const request = fields.find((f) => !f.masked && due.test(f.key + f.value));
  const returned = observations.find(
    (e) =>
      e.role === "refund" &&
      !e.sources.some((s) => /(?:如何|申请|规则|指南|帮助)/.test(s.text)),
  );
  const rejected =
    veto ??
    (returned
      ? { code: "refunded" as const, sources: returned.sources }
      : request && !paymentProof
        ? { code: "unpaid" as const, sources: request.sources }
        : undefined);
  const eligible = entries.filter((e) => e.rank > 0);
  const best = Math.max(0, ...eligible.map((e) => e.rank));
  const winners = eligible.filter((e) => e.rank === best || e.signed);
  const first = winners[0];
  const conflict = winners.some((e) => e.cents !== first.cents);
  const purchasePriceCents = conflict ? null : (first?.cents ?? null);
  const priceCurrency =
    !conflict &&
    interrupted < best &&
    winners.every((e) => e.unit === first.unit)
      ? first?.unit
      : undefined;
  // A basket may have a labelled total with no actual-payment field.
  // Never promote a unit price, quote, or conflicting total into it.
  const totals = eligible.filter((e) =>
    ["basket", "actual", "nominal", "total"].includes(e.role),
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
  return {
    ...dates(rows, visible),
    unit,
    visible: [...visible],
    observations,
    orderTotal,
    settled,
    charge,
    rejected,
    purchasePriceCents,
    priceCurrency,
    payments,
    limits,
  };
}
export type DocumentFacts = ReturnType<typeof analyzeDocument>;
