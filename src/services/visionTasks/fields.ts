import { z } from "zod";
import type { Currency } from "../../domain/currency";

// Only allow small, single-line display fields. Discard suspicious values
// entirely, including partially masked identifiers. Never retain raw output.
export function safeText(value: string | null | undefined) {
  if (!value?.trim() || value.length > 160 || /[\p{Cc}\p{Cf}]/u.test(value))
    return null;
  const compact = value
    .normalize("NFKC")
    .replace(/[\s\p{Pd}\p{Ps}\p{Pe}._·/]/gu, "");
  if (
    /@|[\d*×x•●]{11,}|\d{2}[*×x•●]{2,}\d{2}|收件|收货|联系人|手机号|电话|姓名|昵称|地址|住址|小区|街道|持有人|户名|身份证|卡号|尾号|账号|帐号|验证码|密码|(?:订单|交易|支付|运单|流水)(?:编|单)?号|https?:|data:|bearer|password|account[:#]/iu.test(
      compact,
    )
  )
    return null;
  return value.trim();
}
export const textField = z.string().nullish().catch(null);
export const amountField = z.union([z.string(), z.number()]).nullable();

export function minorUnits(
  amount: string | number | null | undefined,
  unit?: Currency | null,
) {
  if (amount == null || !unit) return null;
  const text = String(amount);
  if (!/^(0|[1-9]\d{0,15})(?:\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  if (unit === "JPY" && Number(fraction) !== 0) return null;
  const result = Number(
    unit === "JPY" ? whole : whole + fraction.padEnd(2, "0"),
  );
  return Number.isSafeInteger(result) ? result : null;
}
