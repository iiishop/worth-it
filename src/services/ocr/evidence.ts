import type { PaymentVeto } from "../payment";
import type {
  FieldReview,
  OcrLine,
  OrderEvidence,
  OrderScreenshotParseResult,
} from "../orderScreenshotTypes";
import { assemblePrices, priceParts } from "../priceLayout";
import { orderCurrency } from "../screenshotPrice";
import { toFen } from "../shareText";
import { fromHundredths } from "../../domain/currency";

export const original = /(?:商品|订单|餐品)(?:总价|金[额額])|原价|小计/;
export const benefit =
  /(?:支付|商家|平台)?优惠(?:金额)?|共减|已减|(?:\p{Script=Han}+)?抵扣|折扣|立减|减免/u;
export const shipping = /(?:配送|运输|运|快递|邮)费/;
const refund = /(?:部分|全额|实际|累计|已)?退款(?:金额)?|已退(?:还|回)?/;
const actual =
  /(?:实际(?:支付|付款)|实付)(?:款|金额)?|(?:支付|付款|消费)金额|成交价/;
const keys = [original, benefit, shipping, refund, actual];
const keyPattern = new RegExp(
  "^(?:" + keys.map((k) => k.source).join("|") + ")",
  "u",
);
const boundary = new RegExp(
  "(?<![\\p{L}])(?=" + keys.map((k) => k.source).join("|") + ")",
  "u",
);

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
  const cells = rows.flatMap((row) =>
    (blocked.has(row) ? [""] : row.text.split(boundary)).map((text) => ({
      text: text.trim(),
      sources: [row],
    })),
  );
  return assemblePrices(cells, keyPattern).flatMap(({ text, sources }) => {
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
  });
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
  const units = new Set(
    visible.flatMap((row) => {
      const m =
        /^(?:结算|交易|支付|付款)?(?:币种|货币单位)[:\s]+([^\s]+)$/.exec(
          row.text,
        );
      if (!m) return [];
      const unit = orderCurrency(priceParts(m[1] + " 1"));
      return unit ? [unit] : [];
    }),
  );
  if (!result.priceCurrency && units.size === 1) {
    const selected = obs.filter((o) => actual.test(o.key));
    const unit = [...units][0];
    if (
      selected.length === 1 &&
      !selected[0].unit &&
      selected[0].cents === result.purchasePriceCents
    ) {
      const markers = selected[0].markers;
      if (
        orderCurrency({
          digits: "1",
          markers: [...markers, unit],
          markerOnly: false,
        })
      )
        result.priceCurrency = unit;
    }
  }
  const paid = result.purchasePriceCents ?? result.orderTotalCents;
  const selected = obs.filter((o) => o.cents === paid);
  const prices = selected.flatMap((o) => o.sources);
  const states = veto?.sources ?? [];
  const paymentStatus = veto
    ? veto.code
    : paid != null &&
        visible.some(
          (r) => actual.test(r.text) || /(?:支付|付款|交易)成功/.test(r.text),
        )
      ? "paid"
      : "unknown";
  const evidence: OrderEvidence = {
    paymentStatus,
    sourceBoxes: sources([...obs.flatMap((o) => o.sources), ...states]),
  };
  const read = (role: RegExp) => {
    const fields = obs.filter((o) => role.test(o.key));
    if (fields.length === 1) return fields[0];
  };
  const gross = read(original),
    saving = read(benefit),
    fee = read(shipping),
    returned = read(refund);
  if (gross) evidence.originalCents = gross.cents;
  if (fee) evidence.shippingCents = fee.cents;
  if (saving) evidence.discountCents = saving.cents;
  if (returned && veto) evidence.refundCents = returned.cents;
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
      veto.code,
      paymentStatus === "unpaid"
        ? "付款尚未确认"
        : "有退款记录，请核对实际支出",
      states,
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
    const units = new Set(
      [gross.unit, fee?.unit, saving?.unit, result.priceCurrency].filter(
        Boolean,
      ),
    );
    if (units.size <= 1) {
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
