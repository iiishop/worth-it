import { Choice } from "../components/Parts";
import { incomeTypes, expenses, type Selection } from "./flowDraft";
export function FlowChoice({
  value,
  select,
  children,
}: {
  children?: React.ReactNode;
  value: Selection;
  select: (next: Selection) => void;
}) {
  const { direction } = value;
  const income = direction === "income";
  return (
    <div className="flowChoice">
      <Choice
        label="记账方向"
        style="strip modes directions"
        value={direction}
        options={[
          ["living", "支出"],
          ["income", "入账"],
          [
            "non_living_outflow",
            <>
              <span className="wideDirection">投资损益与非消费</span>
              <span className="shortDirection">损益与其他</span>
            </>,
          ],
        ]}
        select={(v) =>
          v !== direction &&
          select({ ...value, direction: v as Selection["direction"] })
        }
      />
      {direction === "living" ? (
        children && (
          <>
            <small>计入生活支出</small>
            {children}
          </>
        )
      ) : (
        <>
          <small className={income ? "incoming" : "outgoing"}>
            {income ? "增加结余" : "投资损益与非消费 · 减少结余"}
            ，不计入生活支出
          </small>
          <Choice
            label="流水类型"
            value={value[direction]}
            options={
              income
                ? Object.entries(incomeTypes)
                : [
                    ...Object.entries(expenses),
                    ["investment_gain", "投资收益 ↗"],
                  ]
            }
            select={(category) =>
              select(
                category === "investment_gain"
                  ? { ...value, direction: "income", income: category }
                  : { ...value, [direction]: category },
              )
            }
          />
        </>
      )}
    </div>
  );
}
