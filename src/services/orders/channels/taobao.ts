import { readCard, type CardInput } from "../layout";
import { withoutSavings, savings } from "../money";

export function taobao(input: CardInput) {
  // Taobao prints the paid figure immediately after an inline saving,
  // with no second total label. Keep payment discounts independent.
  return readCard(input, {
    source: "taobao",
    channel: input.channel === "天猫" ? "天猫" : "淘宝",
    skip: /极速退款|退货宝/,
    settlement: {
      normalize: withoutSavings,
      joins: (key, note) => /^实付/.test(key) && savings.test(note),
    },
  });
}
