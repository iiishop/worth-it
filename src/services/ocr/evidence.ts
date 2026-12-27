import { sameBaseline } from "../receiptLayout";
import type { PaymentVeto } from "../payment";
import type {
  FieldReview,
  OcrLine,
  OrderEvidence,
  OrderScreenshotParseResult,
} from "../orderScreenshotTypes";
import { priceParts } from "../priceLayout";
import { comparableAmounts, orderCurrency } from "../screenshotPrice";
import { toFen } from "../shareText";
import { fromHundredths } from "../../domain/currency";

import {
  actual,
  original,
  benefit,
  shipping,
  refund,
  net,
  due,
  current,
  offer,
  total,
  completed,
  documentUnit,
  perUnit,
  monetaryRows,
  keyPattern,
} from "./fields";
export function sources(rows: OcrLine[]) {
  return [...new Set(rows.map((r) => r.box))].map(
    ({ x, y, width, height }) => ({
      x: +x.toFixed(6),
      y: +y.toFixed(6),
      width: +width.toFixed(6),
      height: +height.toFixed(6),
    }),
  );
}
function observations(rows: OcrLine[], blocked: ReadonlySet<OcrLine>) {
  return monetaryRows(rows, (row) => !blocked.has(row)).flatMap(
    ({ text, sources }) => {
      const key = text.match(keyPattern)?.[0];
      const parts = priceParts(text.slice(key?.length ?? 0));
      const cents = toFen(parts.digits);
      if (cents === undefined) return [];
      return [
        {
          key: key ?? "",
          cents,
          unit: orderCurrency(parts),
          markers: parts.markers,
          sources,
        },
      ];
    },
  );
}

export function annotate(
  result: OrderScreenshotParseResult,
  rows: OcrLine[],
  blocked: ReadonlySet<OcrLine>,
  veto?: PaymentVeto,
) {
  const reviews: FieldReview[] = [];
  const visible = rows.filter((r) => !blocked.has(r));
  const obs = observations(rows, blocked);
  // Only a labelled document unit may disambiguate an otherwise unqualified
  // price. Do not import a unit from discounts, another item or a channel.
  const unit = documentUnit(rows, blocked);
  const read = (role: RegExp) => {
    const fields = obs.filter((o) => role.test(o.key) && !net.test(o.key));
    if (fields.length === 1) return fields[0];
  };
  const charge = read(actual),
    requested = read(due);
  const paid = result.purchasePriceCents ?? result.orderTotalCents;
  const selected = obs.filter((o) => o.cents === paid);
  const target = veto
    ? (charge ?? requested)
    : (selected.find(
        (o) => actual.test(o.key) || current.test(o.key) || offer.test(o.key),
      ) ?? (selected.length === 1 ? selected[0] : undefined));
  if (target && !result.priceCurrency) {
    if (veto) result.priceCurrency = target.unit;
    if (unit && !target.unit)
      result.priceCurrency = orderCurrency({
        digits: "1",
        markerOnly: false,
        markers: [...target.markers, unit],
      });
  }
  const prices = selected.flatMap((o) => o.sources);
  const installments = visible.filter((r) => perUnit(r.text));
  const definiteCurrent = selected.some(
    (o) =>
      current.test(o.key) &&
      o.sources.every(
        (r) => !installments.some((s) => s === r || sameBaseline(s, r)),
      ),
  );
  const states = veto?.sources ?? [];
  const paymentStatus = veto
    ? veto.code
    : paid != null &&
        visible.some((r) => actual.test(r.text) || completed.test(r.text))
      ? "paid"
      : "unknown";
  const evidence: OrderEvidence = {
    paymentStatus,
    sourceBoxes: sources([...obs.flatMap((o) => o.sources), ...states]),
  };
  const gross = read(original),
    saving = read(benefit),
    fee = read(shipping),
    returned = read(refund);
  if (gross) evidence.originalCents = gross.cents;
  if (fee) evidence.shippingCents = fee.cents;
  if (saving) evidence.discountCents = saving.cents;
  if (requested) evidence.dueCents = requested.cents;
  if (veto && veto.code !== "unpaid") {
    if (returned) evidence.refundCents = returned.cents;
    if (charge) evidence.originalPaidCents = charge.cents;
    if (
      returned &&
      charge &&
      returned.cents <= charge.cents &&
      comparableAmounts(returned, charge)
    ) {
      const difference = charge.cents - returned.cents;
      const reported = obs.filter((o) => net.test(o.key));
      if (
        reported.every(
          (o) =>
            o.cents === difference && comparableAmounts(o, returned, charge),
        )
      )
        evidence.netCents = difference;
      if (difference > 0) evidence.paymentStatus = "partial_refund";
    }
  }
  if (paymentStatus === "paid") evidence.paidCents = paid;
  function reject(code: FieldReview["code"], reason: string, lines: OcrLine[]) {
    reviews.push({
      field: "purchasePriceCents",
      code,
      reason,
      sourceBoxes: sources(lines),
    });
    result.purchasePriceCents = null;
    result.reviewReason = "payment";
    delete result.orderTotalCents;
    delete evidence.paidCents;
    if (!result.warnings.includes("partial")) result.warnings.push("partial");
    result.confidence = Math.min(result.confidence, 0.75);
  }
  if (veto) {
    reject(
      evidence.paymentStatus === "partial_refund"
        ? "partial_refund"
        : veto.code,
      paymentStatus === "unpaid"
        ? "付款尚未确认"
        : "有退款记录，请核对实际支出",
      states,
    );
  } else if (!charge && !definiteCurrent && installments.length) {
    reject(
      "ambiguous_unit",
      "分期、按期或起售金额，请核对单件价格",
      installments,
    );
  } else if (result.reviewReason) {
    const multi = result.reviewReason !== "payment";
    reviews.push({
      field: "purchasePriceCents",
      code: multi ? "unallocated" : "conflict",
      reason: multi ? "整单金额不能直接分配给单件" : "付款金额缺失或有冲突",
      sourceBoxes: evidence.sourceBoxes,
    });
  }
  // Compare only a complete equation in one unit. Missing or conflicting
  // currency annotations on other roles never establish the selected unit.
  if (gross && paid != null && (saving || fee) && !veto) {
    if (
      comparableAmounts(
        gross,
        fee,
        saving,
        target,
        result.priceCurrency ? { markers: [result.priceCurrency] } : undefined,
      )
    ) {
      evidence.arithmeticVerified =
        gross.cents + (fee?.cents ?? 0) - (saving?.cents ?? 0) === paid;
      if (!evidence.arithmeticVerified) {
        if (saving && saving.cents > gross.cents + (fee?.cents ?? 0)) {
          delete evidence.discountCents;
          reviews.push({
            field: "discountCents",
            code: "conflict",
            reason: "优惠超过原价，请核对",
            sourceBoxes: sources(saving.sources),
          });
        } else
          reject(
            "conflict",
            "原价、优惠和运费与实付不符",
            obs.flatMap((o) => o.sources),
          );
      }
    }
  }
  if (
    paid != null &&
    !reviews.some((r) => r.code === "ambiguous_unit") &&
    !veto &&
    (!result.priceCurrency ||
      fromHundredths(paid, result.priceCurrency) === undefined)
  ) {
    reviews.push({
      field: "priceCurrency",
      code: "ambiguous_currency",
      reason: "币种或金额精度不明确，请核对",
      sourceBoxes: sources(
        prices.length ? prices : visible.filter((r) => /\d/.test(r.text)),
      ),
    });
  }
  if (result.titleTruncated)
    reviews.push({
      field: "name",
      code: "truncated",
      reason: "名称被截断",
      sourceBoxes: sources(
        visible.filter((r) => r.text.includes(result.name!)),
      ),
    });
  if (reviews.length) result.fieldReviews = reviews;
  if (obs.length || veto) result.evidence = evidence;
  return result;
}
