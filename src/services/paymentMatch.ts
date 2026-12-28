import { baselines } from "./receiptLayout";
import type {
  AccountRecord,
  Currency,
  PotBalanceRecord,
  PotRecord,
} from "../domain/accountModel";
import type { OcrLine } from "./orderScreenshotTypes";

export interface PaymentContext {
  currency: Currency;
  accounts: AccountRecord[];
  pots: PotRecord[];
  balances: PotBalanceRecord[];
}

const method =
  /^(?:支付|付款|扣款)\s*(?:方式|账户|渠道|银行卡|卡)\s*(?::|\s|$)/;
const channel =
  /^(微信支付|支付宝|云闪付|拼多多支付|多多支付|美团支付|京东支付|抖音支付|华为支付|小米支付|快捷支付|银行卡支付|Apple Pay|微信)/i;
const instrument =
  /(?:银行卡|信用卡|贷记卡|储蓄卡|借记卡|银行|农信|农商行|邮储|招行|工行|建行|农行|中行|交行|广发|浦发|民生|兴业|平安|中信|光大|华夏|浙商|恒丰|渤海|微众|网商)$/;
const nonPayment =
  /手机|电话|收货|收件|联系|订单|单号|物流|运单|快递|取件|会员|礼品卡|购物卡|储值卡|身份证|证件|账号|设备|车牌|券码/;
const cardSuffix = /^(?:的)?(?:银行卡|信用卡|贷记卡|储蓄卡|借记卡)$/;
const tail = /尾号[:为*•·\s]*(\d{4})(?!\d)/;
const wallet = /^(?:零钱|余额)(?:支付)?$/;

function paymentRows(lines: readonly Pick<OcrLine, "text">[]) {
  const positioned = lines.filter((l): l is OcrLine => "box" in l && !!l.box);
  const rows =
    positioned.length === lines.length
      ? baselines(positioned)
      : lines.map((l) => [l]);
  const fields = rows.map((row) =>
    row
      .map((l) => l.text)
      .join(" ")
      .normalize("NFKC")
      .trim(),
  );
  const methods = fields
    .filter((row) => method.test(row))
    .map((row) => row.replace(method, "").trim())
    .filter(Boolean);
  return {
    rows: methods.length ? methods : fields,
    explicit: methods.length > 0,
  };
}

const negative = /[未没不非无否]/;
const grammaticalNegatives = new Set(
  "没有 不是 并非 未能 并未 并不 从未 未曾 没用 不用 不能 不可 不要 不得 不必 不再 不会 无法 无须 无需 否认 否定".split(
    " ",
  ),
);

function negated(part: string, names: readonly string[]) {
  if (!negative.test(part)) return false;
  // Inspect the entire clause, including qualifiers after the card number.
  // Leave a gap so removing a known name cannot join unrelated words.
  let text = part.replace(/\s/g, "");
  for (const name of names) text = text.replaceAll(name, " ");
  if (!negative.test(text)) return false;
  if (typeof Intl.Segmenter !== "function") return true;

  const words = new Intl.Segmenter("zh", { granularity: "word" });
  for (const { segment, index, isWordLike } of words.segment(text)) {
    if (!negative.test(segment)) continue;
    // 银行 can qualify an issuer name, but 银行卡 is a generic instrument.
    if (
      !isWordLike ||
      segment.length < 2 ||
      grammaticalNegatives.has(segment) ||
      !/^银行(?!卡)/.test(text.slice(index + segment.length))
    )
      return true;
  }
  return false;
}

// Keep OCR word gaps until we can distinguish a new field from a split
// instrument, number or qualifier. A trailing unknown qualifier stays attached.
function* clauses(row: string, names: readonly string[]) {
  // Collapse only gaps within a recognized number. Keep bank labels with
  // their number, even when OCR puts the label in a separate box.
  const normalized = row.replaceAll(new RegExp(tail, "g"), "尾号$1");
  for (const part of normalized.split(/[+,;|、/。!?]+/)) {
    if (negated(part, names)) continue;
    const words = part.trim().split(/\s+/);
    const lastNumber = words.reduce(
      (last, word, i) => (tail.test(word) ? i : last),
      -1,
    );
    let current = "";
    for (const [index, word] of words.entries()) {
      const complete = tail.test(current);
      const nextSubject =
        tail.test(word) ||
        (!word.startsWith("的") &&
          (instrument.test(word) || nonPayment.test(word)));
      const newField =
        channel.test(word) || (complete && index <= lastNumber && nextSubject);
      if (current && (newField || /(?:零钱|余额)(?:支付)?\)*$/.test(current))) {
        yield current;
        current = "";
      }
      current = current ? current + " " + word : word;
    }
    if (current) yield current;
  }
}

function extract(phrase: string, allowBare: boolean, explicit: boolean) {
  const provider = phrase.match(channel)?.[1];
  // Parentheses may be nested or unmatched. Only discard punctuation inside
  // this clause, so a channel never grants ownership to a neighbouring field.
  const body = phrase.replace(channel, "").replace(/[()]/g, "").trim();
  if (provider && wallet.test(body.replace(/^[:·-]\s*/, "")))
    return { source: provider.replace(/支付$/, "") };
  const hit = body.match(tail);
  if (!hit)
    return {
      unnumbered:
        explicit &&
        !nonPayment.test(body) &&
        (instrument.test(body) ||
          /银行卡|信用卡|贷记卡|储蓄卡|借记卡/.test(body)),
    };
  const before = body.slice(0, hit.index).replace(/[\s:·-]/g, "");
  const after = body.slice(hit.index! + hit[0].length).replace(/\s/g, "");
  if (nonPayment.test(before + after) || (after && !cardSuffix.test(after)))
    return;
  if (before ? !instrument.test(before) : !(after || provider || allowBare))
    return;
  return {
    digits: hit[1],
    credit: /信用卡|贷记卡/.test(body),
    debit: /储蓄卡|借记卡/.test(body),
  };
}

// Only IDs leave this step. The picker may preselect a singleton, never the first of several.
export function matchPayment(
  lines: readonly Pick<OcrLine, "text">[],
  { currency, accounts, pots, balances }: PaymentContext,
) {
  const { rows, explicit } = paymentRows(lines);
  const names = accounts
    .filter((a) => !a.archived && negative.test(a.name))
    .map((a) => a.name.normalize("NFKC").replace(/\s/g, ""))
    .filter((name) => name.length >= 2);
  const tails = new Set<string>(),
    sources = new Set<string>();
  let credit = false,
    debit = false,
    unnumbered = false;
  for (const row of rows) {
    const bare = /^(?:尾号[:为*•·\s]*\d{4}\s*)+$/.test(row);
    let numbered = false;
    for (const phrase of clauses(row, names)) {
      const evidence = extract(phrase, explicit || bare || numbered, explicit);
      if (evidence?.source) sources.add(evidence.source);
      if (evidence?.unnumbered) unnumbered = true;
      if (evidence?.digits) {
        numbered = true;
        tails.add(evidence.digits);
        credit ||= evidence.credit;
        debit ||= evidence.debit;
      }
    }
  }
  if (
    tails.size > 1 ||
    sources.size > 1 ||
    (credit && debit) ||
    (sources.size && (tails.size || unnumbered))
  )
    return [];
  const [source] = sources;
  const cards = accounts.filter((a) => {
    if (a.archived) return false;
    if (tails.size)
      return (
        a.type !== "ewallet" &&
        a.type !== "cash" &&
        !!a.last4 &&
        tails.has(a.last4) &&
        (!credit || a.type === "credit") &&
        (!debit || a.type === "debit")
      );
    return !!source && a.type === "ewallet" && a.name.includes(source);
  });
  const ids = new Set(cards.map((c) => c.id));
  const groups = new Set(
    pots.filter((p) => ids.has(p.accountId)).map((p) => p.id),
  );
  return balances
    .filter((b) => b.currency === currency && groups.has(b.potId))
    .map((b) => b.id);
}
