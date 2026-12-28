import { readCard, type CardInput } from "../layout";
import { withoutSavings, savings } from "../money";

export function jd(input: CardInput) {
  // A JD "到手" estimate can precede the final total. A detached price
  // after savings is not binding unless the total label survives.
  return readCard(input, {
    source: "jd",
    channel: "京东",
    skip: /换新补贴|京豆|^秒送$/,
    settlement: {
      normalize: withoutSavings,
      joins: (key, note, value) =>
        /^实付/.test(key) && savings.test(note) && /^合计/.test(value),
    },
  });
}
