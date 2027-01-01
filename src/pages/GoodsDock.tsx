import { useState, type RefObject } from "react";
import { ChevronLeft, ChevronRight, Delete, X } from "lucide-react";
import { day, monthDay, plusDays } from "../domain/civil";
import { pulse } from "../services/haptics";

export type GoodsTool = "paid" | "date" | "review" | "text";

function Calendar({
  date,
  today,
  select,
}: {
  date: string;
  today: string;
  select: (value: string) => void;
}) {
  const [first, move] = useState(() =>
    monthDay(day.safeParse(date).success ? date : today, 0, 1),
  );
  const offset = (new Date(first).getUTCDay() + 6) % 7;
  const count = Number(monthDay(first, 0, 31).slice(-2));
  return (
    <div className="goodsCalendar">
      <div>
        <button
          aria-label="上个月"
          disabled={first === "0001-01-01"}
          onClick={() => move(monthDay(first, -1, 1))}
        >
          <ChevronLeft size={18} />
        </button>
        <strong>
          {first.slice(0, 4)} 年 {Number(first.slice(5, 7))} 月
        </strong>
        <button
          aria-label="下个月"
          disabled={first === "9999-12-01"}
          onClick={() => move(monthDay(first, 1, 1))}
        >
          <ChevronRight size={18} />
        </button>
        <button onClick={() => select(today)}>今天</button>
      </div>
      {Array.from("一二三四五六日", (label) => (
        <small key={label}>{label}</small>
      ))}
      {Array.from({ length: count }, (_, i) => {
        const value = plusDays(first, i);
        return (
          <button
            key={value}
            style={i ? undefined : { gridColumnStart: offset + 1 }}
            aria-label={value}
            aria-pressed={date === value}
            onClick={() => select(value)}
          >
            {i + 1}
          </button>
        );
      })}
    </div>
  );
}

// Feed the same native input path as typing, including selection, grouping and #47.
function typeKey(el: HTMLInputElement, key: string) {
  el.focus({ preventScroll: true });
  const deleting = key === "删除";
  let start = el.selectionStart ?? el.value.length;
  let end = el.selectionEnd ?? start;
  if (key === "清空") {
    start = 0;
    end = el.value.length;
  } else if (deleting && start === end) {
    if (!start) return;
    start -= el.value[start - 1] === "," ? 2 : 1;
  }
  const data = key.length === 1 ? key : "";
  el.setRangeText(data, Math.max(0, start), end, "end");
  el.dispatchEvent(
    new InputEvent("input", {
      bubbles: true,
      data,
      inputType: data ? "insertText" : "deleteContentBackward",
    }),
  );
  pulse();
}

function OrderImage({ source }: { source: string }) {
  const [zoom, setZoom] = useState(false);
  return (
    <div className="orderImage">
      <button
        aria-label={zoom ? "查看全图" : "放大查看"}
        aria-pressed={zoom}
        onClick={() => setZoom(!zoom)}
      >
        <img src={source} alt="当前识图原图" />
      </button>
    </div>
  );
}

export function GoodsDock({
  busy,
  tool,
  paid,
  date,
  today,
  source,
  select,
  edit,
  done,
}: {
  busy: boolean;
  tool: Exclude<GoodsTool, "text">;
  paid: RefObject<HTMLInputElement | null>;
  date: string;
  today: string;
  source?: string;
  select: (date: string) => void;
  edit: () => void;
  done: () => void;
}) {
  return (
    <div className="goodsDock" inert={busy}>
      {tool === "paid" ? (
        <div className="goodsKeys" role="group" aria-label="实付键盘">
          {[
            "1",
            "2",
            "3",
            "删除",
            "4",
            "5",
            "6",
            "清空",
            "7",
            "8",
            "9",
            "完成",
            "0",
            ".",
          ].map((key) => (
            <button
              key={key}
              aria-label={key}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => {
                if (key === "完成") done();
                else if (paid.current) typeKey(paid.current, key);
              }}
            >
              {key === "删除" ? <Delete size={20} /> : key}
            </button>
          ))}
        </div>
      ) : tool === "date" ? (
        <Calendar date={date} today={today} select={select} />
      ) : (
        <section className="goodsOriginal">
          <div className="between">
            <strong>核对订单原图</strong>
            <button aria-label="返回填写" onClick={done}>
              <X size={18} />
            </button>
          </div>
          {source && <OrderImage source={source} />}
          <button className="primary" onClick={edit}>
            修改实付
          </button>
        </section>
      )}
    </div>
  );
}
