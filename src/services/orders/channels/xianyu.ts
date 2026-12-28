import { readCard, type CardInput } from "../layout";

export function xianyu(input: CardInput) {
  // The seller-account note qualifies the buyer's transaction price.
  return readCard(input, {
    source: "xianyu",
    channel: "闲鱼",
    skip: /联系卖家|卖家账户|买家留言/,
    wrapListing: true,
    settlement: {
      preferred: "成交价",
      normalize: (text) => text.replace(/(成交价)\s*\([^)]*\)/, "$1"),
      joins: (key, note) => key === "成交价" && /^\([^()]*账户\)$/.test(note),
    },
  });
}
