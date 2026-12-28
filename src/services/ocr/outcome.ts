import { isCurrencyMarker } from "../screenshotPrice";
import { sameBaseline, follows, type Field } from "../receiptLayout";
import type { PaymentVeto } from "../payment";
import type { DocumentFacts } from "./document";
import {
  completed,
  merchantLabel,
  productLabel,
  declaration,
  timestamp,
  receiptTitle,
} from "./fields";
import {
  completion,
  subject,
  reviewSources,
  status,
  unsuccessful,
} from "./settlement";

// Fulfilment is useful to locate the store but is not a financial event.
export const fulfillment =
  /^(?:订单)?(?:已)?(?:发货|签收|送达|收货|配送|出库|发出|shipped|delivered)$/i;
const head = new RegExp(`^(?:已预?授权|${subject.source})`, "i");
// A posting can coexist with arbitrary labels. Only a financial predicate
// or an explicit result field can contradict that stronger evidence.
const action =
  /支付|付款|扣款|扣费|交易|结算|处理|审核|核验|核实|复核|冻结|挂起|排队|清算|入账|到账|确认|核对|校验|授权|退款|申请/;
const aspect = new RegExp(
  `(?:正在|尚在|仍在|正处于|处于)(?:${action.source})|(?:${action.source})中`,
);
const pending =
  /^(?:本笔|该笔|此笔|当前|这笔|本次)?(?:交易|支付|付款|扣款|扣费|订单|结算|款项|资金)?(?:已|暂时|暂|尚|还)?(?:待(?:确认|复核|审核|核验|扣|入账|到账|结算|清算|支付|付款|处理)|未[扣付支结入到完成通批核授]|异常|冻结|挂起|暂停|风控|拦截|受限|限额|延迟|延期|(?:次日|稍后)(?:自动|为您)?[扣入到]|仅?预?授权|状态未知|退款未|退款申请中)/;
const english =
  /^(?:(?:transaction|payment|order|charge|settlement|funds)(?:is)?)?(?:pending|processing|onhold|frozen|suspended|underreview|awaiting|notcharged|notcaptured|unsettled|inprogress|verifying|authori[sz]ation|preauthori[sz]ed)/i;
function inProgress(sentence: string) {
  const text = sentence.replace(/\s/g, "");
  return aspect.test(text) || pending.test(text) || english.test(text);
}
const guidance =
  /^(?:如|若|假如|if|when)|如何|常见问题|指南|规则|帮助|怎么办|[?？]|(?:成功|完成|已付[款]?)(?:后|才|方可|即可|便可|就能)/i;
// Look only at the field's own value or a geometrically bound continuation.
// A present but unreadable status must never behave like an absent one.
export function outcome(fields: Field[], runs: ReadonlyMap<Field, string>) {
  let band = "";
  const conflicts: Field[] = [],
    uncertain: Field[] = [],
    delivered: Field[] = [],
    paid: Field[] = [];
  for (const [index, f] of fields.entries()) {
    const previous = fields[index - 1];
    if (!previous || !sameBaseline(previous.sources.at(-1)!, f.sources[0]))
      band = "";
    const raw = (f.key + " " + f.value).trim();
    if (
      f.guidance ||
      merchantLabel.test(raw) ||
      productLabel.test(raw) ||
      /(?<![*x])[×*x]\s*\d/i.test(raw.replace(/[（(][^（）()]*[）)]/g, ""))
    ) {
      band = "";
      continue;
    }
    band += raw;

    if (
      previous &&
      /^(?:not|never|un)$/i.test(previous.value) &&
      follows(previous, f)
    )
      continue;
    // A success key may be immediately followed by a second status field.
    const embedded = completed.test(f.key) && status.test(f.value);
    if (embedded) paid.push(f);
    const statement = embedded ? f.value : raw;
    const key = statement.match(status)?.[0];
    const body = statement.slice(key?.length ?? 0).replace(/^[:：\s]+/, "");
    const next = fields[index + 1];
    let sentence = statement;
    if (
      next &&
      !next.guidance &&
      !productLabel.test(next.key + " " + next.value) &&
      !merchantLabel.test(next.key + " " + next.value)
    ) {
      const following = (next.key + " " + next.value).trim();
      const adjacent = sameBaseline(f.sources.at(-1)!, next.sources[0]);
      if (
        (key &&
          !body &&
          follows(f, next) &&
          (!next.key || completed.test(next.key))) ||
        (statement.match(head)?.[0] === statement &&
          (adjacent || /^(?:实付|实际支付|(?:date|time)\b)/i.test(following)))
      )
        sentence += following;
    }
    // Additional detached annotations qualify the same event. A new
    // key or a content field ends the statement, even on the same row.
    if (completion(sentence) !== undefined) {
      for (
        let j = index + (sentence === statement ? 1 : 2);
        j < fields.length;
        j++
      ) {
        const part = fields[j];
        if (part.key || part.guidance || !/^[（(，,；;·]/.test(part.value))
          break;
        sentence += part.value;
      }
    }
    const text = body.replace(/\s/g, "");
    if (fulfillment.test(text)) {
      delivered.push(f);
      continue;
    }
    const positive =
      completion(sentence) ??
      (key && runs.has(f) ? completion(key + runs.get(f)) : undefined);
    if (positive === true) paid.push(f);
    else if (positive === false) conflicts.push(f);
    else if (
      (key ||
        (!guidance.test(text) &&
          (inProgress(sentence) ||
            (!guidance.test(band) && inProgress(band))))) &&
      !unsuccessful(raw)
    )
      uncertain.push(f);
  }
  return { conflicts, uncertain, delivered, paid };
}

type State = ReturnType<typeof outcome>;

// Resolve contradictory outcomes before consulting totals or payment labels.
// A conditional instruction does not change an independently due amount.
export function statusVeto(
  state: State,
  veto?: PaymentVeto,
): PaymentVeto | undefined {
  if (state.conflicts.length && (!veto || veto.code === "unpaid"))
    return { code: "unknown", sources: state.conflicts.flatMap(reviewSources) };
  if (veto?.code === "unpaid" && state.paid.length)
    return { code: "unknown", sources: veto.sources };
  if (veto) return veto;
  if (state.uncertain.some((f) => !guidance.test(f.value)))
    return { code: "unknown", sources: state.uncertain.flatMap(reviewSources) };
}

// Occupancy used to choose titles also includes masks and discarded
// numbers. Account for each field separately before inferring a posting.
const metadata =
  /^(?:(?:款项|交易|收款|付款)登记|备注|附言|商品说明|交易类型|账单分类|消费分类|发票|积分|余额|付款方式|支付方式|支付安全|支付渠道|收款方信息|订单编号|支付工具|payment details|payment method|category|memo|invoice|balance)/i;
// A channel heading may precede the receipt title. Do not classify a
// whole sentence ending in a payment verb as a channel inside the bill.
const channel = /^(?:\p{L}+钱包|支付\p{L})$/u;
const instruction =
  /^(?:如何|若|如需|帮助|查看|联系客服|申请退款|返回|分享|复制|下载|how to|help)|(?:指南|教程|规则|常见问题)$/i;
const adjacentMetadata =
  /^(?:备注|附言|商品说明|交易类型|账单分类|消费分类|付款方式|支付方式)$/;
const reference =
  /^(?:交易|支付|付款|订单|商户|银行|银行卡)?(?:参考号|单号|编号|流水号?|尾号|卡号|号)/;
function unexplainedFields(
  document: DocumentFacts,
  fields: Field[],
  header: RegExp,
  merchantSources: Field["sources"],
) {
  const accounted = new Set([
    ...merchantSources,
    ...(merchantSources.length ? document.nameSources : []),
    ...document.observations
      .filter((o) => o.role !== "unlabelled")
      .flatMap((o) => o.sources),
  ]);
  return fields.filter((f, i) => {
    const text = (f.key + " " + f.value).trim();
    if (
      !text ||
      f.zone === "footer" ||
      f.guidance ||
      instruction.test(text) ||
      f.sources.every((r) => accounted.has(r))
    )
      return false;
    if (
      header.test(text) ||
      receiptTitle.test(text) ||
      metadata.test(text) ||
      reference.test(text) ||
      (f.zone === "hero" &&
        (channel.test(text) ||
          (i === 0 &&
            /^\p{L}+支付$/u.test(text) &&
            header.test(fields[i + 1]?.value ?? ""))))
    )
      return false;
    const previous = fields[i - 1];
    if (
      previous &&
      adjacentMetadata.test(previous.value) &&
      sameBaseline(previous.sources[0], f.sources[0])
    )
      return false;
    if (
      f.sources.every((r) => metadata.test(r.text) || isCurrencyMarker(r.text))
    )
      return false;
    if (
      /^(?:paid|payment)$/i.test(text) &&
      f.sources.some((r) => timestamp.test(r.text))
    )
      return false;
    if (
      f.value &&
      (merchantLabel.test(f.key) ||
        productLabel.test(f.key) ||
        /^(?:主菜品?|菜品)/.test(f.key))
    )
      return false;
    if (
      (timestamp.test(text) ||
        declaration.test(text) ||
        /^\d{1,2}:\d{2}/.test(text)) &&
      f.sources.every((r) => document.consumed.has(r))
    )
      return false;
    return true;
  });
}

export function requireProof(
  document: DocumentFacts,
  merchant: { value: string; sources: Field["sources"] } | undefined,
  state: State,
  fields: Field[],
  header: RegExp,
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
  const unexplained = unexplainedFields(
    document,
    fields,
    header,
    merchant?.sources ?? [],
  );
  if (unexplained.length)
    return { code: "unknown", sources: unexplained.flatMap(reviewSources) };
  const wallet =
    merchant?.value &&
    document.paymentDate &&
    document.priceCurrency &&
    !document.unitConflict &&
    nominal.length === 1 &&
    nominal[0].cents === document.purchasePriceCents;
  if (!wallet)
    return { code: "unknown", sources: nominal.flatMap((o) => o.sources) };
}
