import type { DocumentFacts } from "./document";
import type {
  FieldReview,
  OcrLine,
  OrderEvidence,
  OrderScreenshotParseResult,
} from "../orderScreenshotTypes";
import { comparableAmounts } from "../screenshotPrice";
import { fromHundredths } from "../../domain/currency";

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
export function annotate(
  result: OrderScreenshotParseResult,
  document: DocumentFacts,
  offers = false,
) {
  const reviews: FieldReview[] = [];
  const {
    visible,
    observations: obs,
    rejected: veto,
    limits: installments,
  } = document;
  type Entry = (typeof obs)[number];
  function read(...roles: Entry["role"][]) {
    const fields = obs.filter((o) => roles.includes(o.role));
    if (fields.length === 1) return fields[0];
    if (!fields.length || !comparableAmounts(...fields)) return;
    if (!["benefit", "shipping", "refund"].includes(roles[0])) {
      return fields.every((o) => o.cents === fields[0].cents)
        ? fields[0]
        : undefined;
    }
    const summary = fields.find((o) => /合计|累计/.test(o.key));
    if (summary) return summary;
    return {
      ...fields[0],
      cents: fields.reduce((n, o) => n + o.cents, 0),
      markers: fields.flatMap((o) => o.markers),
      sources: fields.flatMap((o) => o.sources),
    };
  }
  const debit = obs.find((o) => o.rank && o.signed);
  const charge =
      read("actual", "basket", "success") ??
      read("nominal") ??
      debit ??
      (document.settled ? read("total") : undefined),
    requested = read("due");
  const paid = result.purchasePriceCents ?? result.orderTotalCents;
  const selected = obs.filter((o) => o.cents === paid);
  const target = veto
    ? (charge ?? requested ?? read("total") ?? read("refund"))
    : selected.filter((o) => o.rank).sort((a, b) => b.rank - a.rank)[0];
  if (veto && !result.priceCurrency) result.priceCurrency = target?.unit;
  const prices = selected.flatMap((o) => o.sources);
  const states = veto?.sources ?? [];
  const paymentStatus = veto
    ? veto.code
    : document.settled || (paid != null && document.charge)
      ? "paid"
      : "unknown";
  const evidence: OrderEvidence = {
    paymentStatus,
    sourceBoxes: sources([
      ...obs.flatMap((o) => o.sources),
      ...states,
      ...document.incomplete,
      ...document.completionSources,
    ]),
  };
  const gross = read("original"),
    saving = read("benefit"),
    fee = read("shipping"),
    returned = read("refund");
  if (gross) evidence.originalCents = gross.cents;
  if (fee) evidence.shippingCents = fee.cents;
  if (saving) evidence.discountCents = saving.cents;
  if (requested) evidence.dueCents = requested.cents;
  const total = read("total", "basket");
  if (total) evidence.orderTotalCents = total.cents;
  if (returned) evidence.refundCents = returned.cents;
  const explicitNet = read("net");
  if (explicitNet && (!charge || !returned))
    evidence.netCents = explicitNet.cents;
  if (veto && (veto.code === "refunded" || veto.code === "partial_refund")) {
    if (charge) evidence.originalPaidCents = charge.cents;
    if (
      returned &&
      charge &&
      returned.cents <= charge.cents &&
      comparableAmounts(returned, charge)
    ) {
      const difference = charge.cents - returned.cents;
      const reported = obs.filter((o) => o.role === "net");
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
  if (paymentStatus === "paid" && paid != null) evidence.paidCents = paid;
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
        : veto.code === "unknown"
          ? "conflict"
          : veto.code,
      paymentStatus === "unknown"
        ? "付款状态待核对"
        : paymentStatus === "unpaid"
          ? "付款尚未确认"
          : "有退款记录，请核对实际支出",
      states,
    );
  } else if (document.adjustmentConflict) {
    reject(
      "conflict",
      "金额明细与实付未能核对，请查看原图",
      obs.flatMap((o) => o.sources),
    );
  } else if (!charge && installments.length) {
    reject(
      "ambiguous_unit",
      "分期、按期或起售金额，请核对单件价格",
      installments,
    );
  } else if (
    result.reviewReason &&
    !(
      result.reviewReason === "payment" &&
      !document.charge &&
      obs.length &&
      !obs.some((o) => o.rank)
    )
  ) {
    const multi = !offers && result.reviewReason !== "payment";
    reviews.push({
      field: "purchasePriceCents",
      code: multi ? "unallocated" : "conflict",
      reason: offers
        ? "有多个商品报价，请选择对应商品"
        : multi
          ? "整单金额不能直接分配给单件"
          : "付款金额缺失或有冲突",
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
        if (
          paid !== gross.cents &&
          saving &&
          !saving.sources.some((r) => /[-−]/.test(r.text)) &&
          saving.cents > gross.cents + (fee?.cents ?? 0)
        ) {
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
  // A missing field still has evidence. Show only visible cells, never
  // a bounding rectangle spanning the intervening private rows.
  if (
    result.recognitionMode === "order_screenshot" &&
    !offers &&
    result.reviewReason !== "products" &&
    result.reviewReason !== "quantity"
  ) {
    const amounts = obs.filter(
      (o) => !["current", "offer", "other", "item"].includes(o.role),
    );
    const chargeSources = [
      ...document.incomplete,
      ...amounts.flatMap((o) => o.sources),
    ].filter((r) => visible.includes(r));
    const nameSources = [...document.nameSources];
    if (
      !result.name &&
      (chargeSources.length || nameSources.length || document.settled) &&
      !reviews.some((r) => r.field === "name")
    ) {
      const boxes = sources(
        nameSources.length
          ? nameSources
          : visible.filter((r) => !chargeSources.includes(r)).slice(0, 2),
      );
      reviews.push({
        field: "name",
        code: "missing",
        reason: result.itemKind
          ? "未识别消费名称，请对照原图补充"
          : "未识别商品名称，请对照原图补充",
        sourceBoxes: boxes.length ? boxes : sources(chargeSources),
      });
    }
    if (
      result.purchasePriceCents === null &&
      chargeSources.length &&
      !reviews.some((r) => r.field === "purchasePriceCents")
    )
      reviews.push({
        field: "purchasePriceCents",
        code: "missing",
        reason: "未确认实付金额，请对照原图补充",
        sourceBoxes: sources(chargeSources),
      });
  }
  if (reviews.length) result.fieldReviews = reviews;
  if (obs.length || veto || document.settled) result.evidence = evidence;
  return result;
}
