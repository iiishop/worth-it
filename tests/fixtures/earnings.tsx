import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { LiveEarningsHero } from "../../src/components/LiveEarningsHero";
import "../../src/theme/base.css";

const root = createRoot(document.getElementById("root")!);
function show(
  cost: number | null = 40000,
  masked = false,
  empty = false,
  net = 1575000,
) {
  flushSync(() =>
    root.render(
      <LiveEarningsHero
        schedule={
          empty
            ? null
            : {
                net,
                calendar: {},
                payDay: 10,
                shifts: [
                  [32400, 43200],
                  [48600, 64800],
                ],
              }
        }
        cost={cost}
        masked={masked}
        onConfigure={() => show()}
        onPeriod={() => show()}
        onCost={() => show(42000)}
        onWork={() => show()}
      />,
    ),
  );
}
Object.assign(window, { show });
show();
