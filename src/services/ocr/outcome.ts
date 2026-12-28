import { sameBaseline, follows, type Field } from "../receiptLayout";
import type { PaymentVeto } from "../payment";
import type { DocumentFacts } from "./document";
import { completed, merchantLabel, productLabel } from "./fields";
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
const metadata =
  /^(?:宝|名称|全称|时间|日期|金额|总额|原价|实付|方式|渠道|账户|账号|卡号|尾号|币种|货币|币别|单位|详情|明细|信息|记录|列表|清单|登记|单(?:号|$|\s)|号|联|原付|编号|流水|凭证|回执|回单|收据|小票|方|对方|商户|商家|门店|店铺|人|说明|规则|帮助|指南|教程|备注|协议|客服|优惠|立减|折扣|红包|平台|机构|密码|安全|保障|合计|总计|总价|小计|date|time|amount|method|details|number|id|reference|receipt|currency|account|history|summary|fee)/i;
const head = new RegExp(`^(?:已预?授权|${subject.source})`, "i");
function independent(text: string) {
  const match = text.match(head);
  if (!match) return false;
  if (/^结算\s*[A-Z]{3}\b/.test(text)) return false;
  return !metadata.test(text.slice(match[0].length).trim());
}
const progress =
  /^(?:(?:处理|审核|核验|复核|冻结|挂起|排队|清算|入账|扣款|确认|核对|校验)中|待(?:确认|复核|审核|核验|扣|入账|到账|结算|清算|支付|付款|处理)|(?:暂|尚|还)?未[扣付支结入到完成通批核授]|异常|冻结|挂起|暂停|风控|拦截|受限|限额|延迟|延期|次日[扣入到]|pending|processing|onhold|frozen|suspended|underreview|awaiting|notcharged|notcaptured|unsettled|状态未知|退款未|退款申请中)/i;
const guidance =
  /^(?:如|若|假如|if|when)|如何|常见问题|指南|规则|帮助|怎么办|[?？]|(?:成功|完成|已付[款]?)(?:后|才|方可|即可|便可|就能)/i;
// Look only at the field's own value or a geometrically bound continuation.
// A present but unreadable status must never behave like an absent one.
export function outcome(fields: Field[], runs: ReadonlyMap<Field, string>) {
  const conflicts: Field[] = [],
    uncertain: Field[] = [],
    delivered: Field[] = [],
    paid: Field[] = [];
  for (const [index, f] of fields.entries()) {
    const raw = (f.key + " " + f.value).trim();
    if (
      f.guidance ||
      merchantLabel.test(raw) ||
      productLabel.test(raw) ||
      /(?<![*x])[×*x]\s*\d/i.test(raw.replace(/[（(][^（）()]*[）)]/g, ""))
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
          (independent(sentence) || progress.test(text)))) &&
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
