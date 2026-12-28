import { follows, type Field } from "../receiptLayout";
import type { PaymentVeto } from "../payment";
import type { DocumentFacts } from "./document";
import { completed, merchantLabel, productLabel } from "./fields";
import {
  principalClause,
  reviewSources,
  status,
  clauses,
  unsuccessful,
} from "./settlement";

// Fulfilment is useful to locate the store but is not a financial event.
export const fulfillment =
  /^(?:订单)?(?:已)?(?:发货|签收|送达|收货|配送|出库|发出|shipped|delivered)$/i;
const independent =
  /^(?:(?:交易|付款|支付|扣款|扣费|订单|结算)(?:已|待|尚|未|暂|正在|需|处于|将|被|无法|风控|中$)|(?:已?预?授权|预?授信)|(?:payment|transaction|order|settlement|authorization)\s+(?!date|time|amount|method|details|number|id))/i;
const progress =
  /待确认|审核中|挂起|预授权|处理中|pending|onhold|状态未知|退款未|退款申请中/i;
const success =
  /^(?:(?:支付|付款|交易|扣款|结算)(?:已)?(?:成功|完成)|已(?:完成|支付|付款?|扣款|结算|结账|成交|入账|结清|付清)|(?:payment|transaction|settlement)?(?:paid|settled|completed?|successful|succeeded))$/i;
const guidance =
  /^(?:如|若|假如|if|when)|如何|指南|规则|帮助|怎么办|[?？]|后可|后才/i;

function normalizedValue(value: string) {
  return value
    .replace(/(?:售后|退款)(?:指南|帮助)$|如何申请.*$/, "")
    .replace(/(?:[·,，]|\s+)\s*(?:\p{L}*已)?(?:同步|确认|到账|入账)$/u, "")
    .replace(/\s/g, "");
}

// Look only at the field's own value or a geometrically bound continuation.
// A present but unreadable status must never behave like an absent one.
export function outcome(fields: Field[], runs: ReadonlyMap<Field, string>) {
  const uncertain: Field[] = [],
    delivered: Field[] = [],
    paid: Field[] = [];
  for (const [index, f] of fields.entries()) {
    const raw = (f.key + " " + f.value).trim();
    if (
      f.guidance ||
      merchantLabel.test(raw) ||
      productLabel.test(raw) ||
      /[×*x]\s*\d/i.test(raw)
    )
      continue;
    const previous = fields[index - 1];
    if (
      previous &&
      /^(?:not|never|un)$/i.test(previous.value) &&
      follows(previous, f)
    )
      continue;
    // A success key may be immediately followed by a second status field.
    const embedded = success.test(f.key) && status.test(f.value);
    if (embedded) paid.push(f);
    const statement = embedded ? f.value : raw;
    const key = statement.match(status)?.[0];
    const body = principalClause(
      statement.slice(key?.length ?? 0).replace(/^[:：\s]+/, ""),
    );
    const [main, ...notes] = clauses(body);
    if (!key && guidance.test(main)) continue;
    const qualified = [main, ...notes].some(
      (n) => !guidance.test(n) && progress.test(n.replace(/\s/g, "")),
    );
    let text = normalizedValue(main);
    if (key && !success.test(text)) {
      const next = fields[index + 1];
      const continuation =
        runs.get(f) ??
        (!text && next && follows(f, next) ? next.key + next.value : "");
      const combined = normalizedValue(continuation);
      if (success.test(combined)) text = combined;
    }
    if (fulfillment.test(text) && !qualified) {
      delivered.push(f);
      continue;
    }
    const explicit = !!key || independent.test(body) || qualified;
    if (!explicit && !completed.test(main)) continue;
    const positive =
      success.test(text) ||
      (!!key &&
        !/授权|authori[sz]/i.test(key) &&
        /^(?:成功|完成|结清)$/.test(text));
    if (positive && !qualified && !unsuccessful(raw)) paid.push(f);
    else if (explicit && !unsuccessful(raw)) uncertain.push(f);
  }
  return { uncertain, delivered, paid };
}

type State = ReturnType<typeof outcome>;

// Resolve contradictory outcomes before consulting totals or payment labels.
// A conditional instruction does not change an independently due amount.
export function statusVeto(
  state: State,
  veto?: PaymentVeto,
): PaymentVeto | undefined {
  if (veto?.code === "unpaid" && state.paid.length)
    return { code: "unknown", sources: veto.sources };
  if (veto) return veto;
  if (state.uncertain.some((f) => !guidance.test(f.value)))
    return { code: "unknown", sources: state.uncertain.flatMap(reviewSources) };
}

export function requireProof(
  document: DocumentFacts,
  merchant: string | undefined,
  state: State,
): PaymentVeto | undefined {
  const { observations, settled, rejected } = document;
  if (rejected) return rejected;
  if (state.uncertain.length)
    return { code: "unknown", sources: state.uncertain.flatMap(reviewSources) };
  const posting = observations.some(
    (o) => o.rank && (o.signed || o.role === "actual" || o.role === "basket"),
  );
  if (settled || posting) return;
  const nominal = observations.filter(
    (o) =>
      o.rank &&
      o.role === "nominal" &&
      /^(?:交易|消费|支付|付款)金额$/.test(o.key),
  );
  if (!nominal.length) return;
  if (state.delivered.length)
    return { code: "unknown", sources: state.delivered.flatMap(reviewSources) };
  const wallet =
    merchant &&
    document.paymentDate &&
    document.priceCurrency &&
    !document.unitConflict &&
    nominal.length === 1 &&
    nominal[0].cents === document.purchasePriceCents;
  if (!wallet)
    return { code: "unknown", sources: nominal.flatMap((o) => o.sources) };
}
