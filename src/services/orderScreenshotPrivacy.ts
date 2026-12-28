import type { OcrLine } from "./orderScreenshotTypes";

// Keep the input intact for geometry. Use the same key for inline and
// wrapped contacts, including when a line break falls beside a separator.
function compactText(text: string) {
  return text
    .normalize("NFKC")
    .replace(/[•●·]{2,}/gu, (mask) => "*".repeat(mask.length))
    .replace(/[\s\p{Cf}\p{Pd}\p{Ps}\p{Pe}\p{Pc}·•●・./]/gu, "");
}

// Apply before selecting any title, specification or merchant, including
// thumbnail model hints. Never include the rejected value in diagnostics.
export function isPrivateOrderText(text: string): boolean {
  const compact = compactText(text);
  if (compact === "已收货") return false;
  // Also reject embedded numbers and long payment identifiers.
  if (/[\d*]{11,}|\d{3}\*{2,}\d{2}/.test(phonePart(compact))) return true;
  return [
    /(?:持有|开户|投资|受益|委托|申请)人|邮箱|收件|收货|寄件|送至|配送(?:至|信息|地址|地点)|自提|取件|提货|地址|住址|姓名|用户名|客户号|证件号|账号|账户|帐号|帐户|收款人|联系人|联络人|电话|手机号|^手机(?=[:*×\d]|$)|联系方式|先生|女士|昵称|@/,
    /银行|尾号|卡号|储蓄卡|信用卡|借记卡|身份证|(?:交易|订单|支付|物流|运单|快递|流水|商户)(?:编|单|流水|序列)?号/,
    /省|自治区|街道|小区|社区|单元|宿舍|公寓|大厦|工业园|家居城|商城|鞋城|手机城|花园|酒店|广场|村|镇|乡|[\p{Script=Han}](?:(?<!超)市(?!场|值|价)|区|县|路(?!由)|街|巷|弄)|[一二三四五六七八九十百零\dA-Z]+[栋幢楼室座院]|[一二三四五六七八九十百零\d]+号(?![\p{L}]{2,}$)/u,
  ].some((pattern) => pattern.test(compact));
}

// Join only contiguous telephone fragments. Keep the original indices so
// the name and the entire number have the same exclusion geometry.
const mobile = /^(?:\+?0{0,2}86)?1[\d*]{10}$/;
function phonePart(compact: string) {
  return compact
    .replace(/^(?:联系电话|手机号码?|电话|联系方式):?/, "")
    .replace(/[×xX]/g, "*");
}

const inlineName =
  /^(?:[\p{Script=Han}]{2,6}|[a-zA-Z]{2,32})(?=\+?0{0,2}86|1)/u;
export function privateRows(
  rows: OcrLine[],
  sensitive = isPrivateOrderText,
  normalize = compactText,
) {
  const blocked = new Set(rows.filter((row) => sensitive(row.text)));
  const parts = rows.map((row) => phonePart(normalize(row.text)));
  for (let start = 0; start < rows.length; start++) {
    let number = "";
    for (let end = start; end < rows.length && end - start < 18; end++) {
      const part =
        end === start ? parts[end].replace(inlineName, "") : parts[end];
      if (!/^[+\d*]*$/.test(part)) break;
      number += part;
      if (!mobile.test(number)) continue;
      for (const row of rows.slice(start, end + 1)) blocked.add(row);
      const before = rows[start - 1];
      if (
        before &&
        !inlineName.test(parts[start]) &&
        /^[\p{Script=Han}·*]{2,6}$|^[a-zA-Z]{2,32}$/u.test(
          before.text.replace(/\s/g, ""),
        )
      )
        blocked.add(before);
      start = end;
      break;
    }
  }
  return blocked;
}

// A blank identity key owns the next unlabelled value. Keep this separate
// from the broader address mask: complete labelled amounts remain usable.
export function identityKey(text: string) {
  return /^(?:(?:持有|开户|投资|受益|委托|申请)人|邮箱|收件人|收货人|联系人|(?:客户|用户)?姓名|昵称|(?:资金)?[账帐](?:户名?|号)|客户号|收款人|证件号|电话|手机号?|(?:收货|联系)?地址):?$/.test(
    compactText(text),
  );
}
