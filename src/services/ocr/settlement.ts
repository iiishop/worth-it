import { continuesValue, sameBaseline, type Field } from "../receiptLayout";

// Only bridge a short actor/reason within a clause. Digits, punctuation
// and field labels are boundaries, even if OCR removed all whitespace.
const subject =
  /交易|支付|付款|扣款|扣费|订单|结算|授权|transaction|payment|charge|debit|order|settlement|authori[sz]ation/i;
const slot = /状态|结果|status|result/i;
export const status = new RegExp(
  `^(?:当前|收款|${subject.source})?\\s*(?:${slot.source})`,
  "iu",
);
const negative = /尚未|还未|没有|没能|未|不|无/;
const modifier = /能|获(?:得)?|被|予|经/;
const result =
  /成功|完成|通过|批准|核准|授权|扣款|扣费|支付|付款|付清|结清|缴清|到账|入账|成立|生效|收款|结算|全额/;
const englishResult =
  /paid|approved|authori[sz]ed|completed|succeeded|successful|settled|processed|accepted/;
const actor =
  /(?:(?!金额|时间|日期|名称|方式|商户|商品|amount|date)\p{L}){0,10}/u;
const denied = new RegExp(
  `(?:${negative.source})(?:(?:${modifier.source})${actor.source})?(?:${result.source})|(?:not|un|never)(?:been)?(?:${englishResult.source})`,
  "iu",
);
const failure =
  /被拒|遭拒|拒付|拒绝|作废|无效|驳回|撤销|撤回|余额不足|撤单|冲正|中止|终止|失败|取消|关闭|超时|倒计时|剩余|截止|declined|rejected|void(?:ed)?|invalid|failed|cancelled|canceled|revoked|reversed|aborted|terminated|incomplete|due/i;
const pending = new RegExp(
  `货到付款|到付|待收款|待付|(?:等待|待|仍需|还需|需|请|去|剩余)${actor.source}(?:付款|支付|结算|扣款|收款|付清|结清|缴清|完成|全额)|预订|awaitingpayment|cashondelivery|pendingpayment`,
  "iu",
);
const participant = /渠道|银行|发卡行|收单行|机构/;
const event = new RegExp(
  `^(?:${actor.source}(?:${subject.source})(?:${slot.source})?|(?:${slot.source})|因|被|遭|${participant.source})[:：]?${actor.source}(?:${failure.source}|${denied.source})`,
  "iu",
);
const standalone = new RegExp(
  `^(?:已经?)?(?:${denied.source}|${failure.source})`,
  "iu",
);
const support =
  /^(?:如|若|假如|一旦|预计|请问|如何|怎么|查看|指南|帮助|if|when|howto)|怎么办|如何处理|(?:教程|(?<!售后)指南|(?<!退款)帮助|常见问题|示例|规则|[？?])$/iu;

const condition =
  /(?:[，,。；;]|(?<=成功|完成))\s*(?:假如|如|若|if|when|(?=[^，,。；;\d]*前请勿))/i;
export function principalClause(raw: string) {
  return raw.split(condition, 1)[0];
}
export function clauses(raw: string) {
  const notes: string[] = [];
  const body = raw.replace(/[（(]([^（）()]*)[）)]/gu, (_, note) => {
    notes.push(note.trim());
    return "";
  });
  return [body.trim(), ...notes];
}
export function unsuccessful(raw: string) {
  const text = principalClause(raw.replace(/[\s\p{Cf}]/gu, ""));
  if (/^(?:如|若|假如|一旦|if|when)/i.test(text)) return false;
  return clauses(text)
    .flatMap((s) => s.split(/[，,。；;]/))
    .some(
      (part) =>
        !support.test(part) &&
        (event.test(part) || standalone.test(part) || pending.test(part)),
    );
}

// Retain the original cells for review. Receipt fields may divide a
// sentence at whitespace or a label, and may span multiple baselines.
export function settlementContext(
  fields: Field[],
  content: (f: Field) => boolean,
) {
  const failed = new Set<Field>(),
    conditional = new Set<Field>();
  let band: Field[] = [];
  for (const f of fields) {
    if (content(f) || f.guidance) {
      band = [];
      continue;
    }
    const prior = band.at(-1);
    if (
      prior &&
      (!sameBaseline(band[0].sources[0], f.sources[0]) ||
        (!continuesValue(prior, f) && !isSubject.test(prior.key + prior.value)))
    )
      band = [];
    const value = f.key + f.value;
    const prefix = band.map((part) => part.key + part.value).join("");
    if (condition.test(prefix) || support.test(prefix)) {
      conditional.add(f);
    } else if (unsuccessful(value)) failed.add(f);
    else if (!unsuccessful(prefix) && unsuccessful(prefix + value)) {
      for (const part of band) failed.add(part);
      failed.add(f);
    }
    band.push(f);
  }
  return { failed, conditional };
}
const isSubject = new RegExp(
  `^(?:${subject.source})(?:${slot.source})?[:：]?$`,
  "i",
);

// A role-only statement can be flagged by the privacy filter on the
// generic actor alone. Never expose its text or arbitrary qualifiers.
const roleOnly = new RegExp(
  `^(?:(?:${subject.source})?(?:${slot.source})?[:：]?(?:已)?(?:被)?(?:${participant.source})(?:${failure.source}|${negative.source}(?:${result.source})))$`,
  "iu",
);
export function reviewSources(field: Field) {
  if (!field.masked) return field.sources;
  const sentence = field.sources
    .map((s) => s.text)
    .join("")
    .replace(/\s/g, "");
  return roleOnly.test(sentence) ? field.sources : [];
}
