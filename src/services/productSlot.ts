import { isPrivateOrderText } from "./orderScreenshotPrivacy";
import type { OcrLine } from "./orderScreenshotTypes";

export function screenContent({ text, box }: OcrLine) {
  return (
    box.y >= 0.05 &&
    box.y <= 0.96 &&
    !/^(?:[\d.]+\s*)?(?:[km]b\s*\/\s*s|[345]G|LTE|Wi-?Fi|[1-9]\d?%|100%|[|!Il\s]+)$/i.test(
      text.trim(),
    )
  );
}

const badge = /^(?:(?:\[|【)?(?:百亿补贴|品牌|官方正品)(?:\]|】)?\s*)+/;
const service = /顺丰包邮|正品险|7天价保|退货包运费/;
const quantity = /^[xX×*]\s*\d+$/;
const price = /^[¥￥]\s*\d/;
const excluded =
  /实付|物流|延误|赠券|配送|退款|优惠|订单|拼单|下单|运费|收货|颜色|规格|[¥￥]/;

// Admit a product slot below a protected delivery section only when its
// neighbours independently locate a merchandise row. Never relax the mask.
export function productSlot(rows: OcrLine[], blocked: Set<OcrLine>) {
  const safe = rows.filter((line) => !blocked.has(line));
  for (const first of safe) {
    const { x, y } = first.box;
    if (
      y < 0.12 ||
      y > 0.55 ||
      x < 0.24 ||
      x > 0.45 ||
      excluded.test(first.text) ||
      service.test(first.text)
    )
      continue;
    const title = first.text.replace(badge, "").trim();
    if (!/[a-z\p{Script=Han}]{2}/iu.test(title)) continue;
    const above = safe.filter((r) => r.box.y < y && y - r.box.y < 0.105);
    const heading = above
      .slice()
      .reverse()
      .find((r) => /品牌|旗舰店|专卖店|[>›»]/.test(r.text));
    const below = safe.filter(
      (r) => r.box.y >= y - 0.018 && r.box.y - y < 0.15,
    );
    const right = below.filter((r) => r.box.x >= 0.65);
    const unit = right.some((r) => price.test(r.text));
    const count = right.some((r) => quantity.test(r.text));
    const services = below.some((r) => service.test(r.text));
    if (
      !unit ||
      !count ||
      (!heading && !services) ||
      (!badge.test(first.text) && !services)
    )
      continue;
    const next = below.find(
      (r) =>
        r.box.y > y + 0.008 &&
        r.box.y - y <= 0.043 &&
        Math.abs(r.box.x - x) < 0.045 &&
        !excluded.test(r.text) &&
        !service.test(r.text) &&
        !quantity.test(r.text) &&
        /[a-z\p{Script=Han}]{2}/iu.test(r.text),
    );
    const combined = [title, next?.text.replace(badge, "")]
      .filter(Boolean)
      .join(" ");
    if (isPrivateOrderText(combined)) continue;
    const store =
      heading?.text.replace(/品牌|[>›»]/g, "").trim() ||
      above
        .slice()
        .reverse()
        .find((r) => /^[a-z]{2,18}$/i.test(r.text))?.text;
    return {
      title: { ...first, text: combined },
      store,
      parts: [first, next, heading].filter((r): r is OcrLine => !!r),
    };
  }
}
