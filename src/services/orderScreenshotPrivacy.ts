// Apply before selecting any title, specification or merchant, including
// thumbnail model hints. Never include the rejected value in diagnostics.
export function isPrivateOrderText(text: string): boolean {
  const compact = text.normalize("NFKC").replace(/[\s\p{Cf}·•()—_-]/gu, "");
  return [
    /收件|收货|寄件|送至|配送(?:至|信息|地址|地点)|自提|取件|提货|地址|住址|姓名|联系人|联络人|电话|手机号|联系方式|先生|女士|昵称|@/,
    /银行|尾号|卡号|储蓄卡|信用卡|借记卡|身份证|(?:交易|订单|支付|物流|运单|快递|流水|商户)(?:编|单|流水|序列)?号/,
    /(?:\d|[*×xX]){11,}|\d{3}[*×xX]{2,}\d{2}/,
    /省|自治区|街道|小区|社区|单元|宿舍|公寓|大厦|工业园|家居城|商城|鞋城|手机城|花园|酒店|广场|村|镇|乡|[\p{Script=Han}](?:(?<!超)市(?!场)|区|县|路(?!由器)|街|巷|弄)|[一二三四五六七八九十百零\dA-Z]+[栋幢楼室座院]|[一二三四五六七八九十百零\d]+号(?!耳机$|键盘$|电池$|球衣$)/u,
  ].some((pattern) => pattern.test(compact));
}
