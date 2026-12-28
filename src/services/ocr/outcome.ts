import type { Field } from "../receiptLayout";
import { merchantLabel, productLabel } from "./fields";
import { completion, status } from "./settlement";

// Fulfilment is useful to locate the store but is not a financial event.
export const fulfillment =
  /^(?:订单)?(?:已)?(?:发货|签收|送达|收货|配送|出库|发出|shipped|delivered)$/i;

// A bound completion can disambiguate a total. Receipt amounts do not
// require a status, a particular date label, or an exhaustive page parse.
export function completionFields(
  fields: Field[],
  runs: ReadonlyMap<Field, string>,
) {
  return fields.filter((f) => {
    const text = (f.key + " " + f.value).trim();
    if (f.guidance || merchantLabel.test(text) || productLabel.test(text))
      return false;
    const key = text.match(status)?.[0];
    return (
      completion(text) ??
      Boolean(key && runs.has(f) && completion(key + runs.get(f)))
    );
  });
}
