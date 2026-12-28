import { day } from "../../domain/model";
import type { OcrLine } from "../orderScreenshotTypes";
export const date = /((?:19|20)\d{2})[-./年](\d{1,2})[-./月](\d{1,2})日?/;
export function orderDate(lines: OcrLine[], channel: string | null) {
  let best = 0,
    result: string | null = null;
  for (const [i, { text }] of lines.entries()) {
    const m = text.match(date);
    if (!m) continue;
    const label = (text.slice(0, m.index) || lines[i - 1]?.text || "").replace(
      /\s/g,
      "",
    );
    const rank = /预计|配送|发货|签收|成交|预售/.test(label)
      ? 0
      : /(?:付款|支付)时间/.test(label)
        ? 4
        : /下单时间/.test(label)
          ? 3
          : /创建时间/.test(label)
            ? 2
            : !channel || (channel === "拼多多" && /拼单时间/.test(label))
              ? 1
              : 0;
    const iso = [m[1], m[2].padStart(2, "0"), m[3].padStart(2, "0")].join("-");
    if (rank > best && day.safeParse(iso).success) {
      best = rank;
      result = iso;
    }
  }
  return result;
}
