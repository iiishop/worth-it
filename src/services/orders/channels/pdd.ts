import { readCard, type CardInput } from "../layout";

export function pdd(input: CardInput) {
  // Free shipping can appear on either side of the actual payment.
  // Never multiply the payment by a package count from the specification.
  return readCard(input, {
    source: "pdd",
    channel: "拼多多",
    skip: /拼小圈|拼单|免拼/,
    settlement: {
      normalize: (text) => text.replace(/\(免运费\)/g, ""),
      joins: (key, note) => /^实付/.test(key) && /^\(?免运费\)?$/.test(note),
    },
  });
}
