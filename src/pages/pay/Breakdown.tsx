import { ChevronLeft, ChevronRight } from "lucide-react";
import { bracket, contribution } from "../../domain/salary";
import { formatMoney } from "../../domain/cost";
import type { PayrollProfile } from "../../domain/payroll";
import { forecast, periodLabel } from "./plan";
import { pulse } from "../../services/haptics";
export const yuan = (n: number) =>
  (n < 0 ? "−¥" : "¥") + formatMoney(Math.abs(n));
type Rows = ReturnType<typeof forecast>;
function Curve({
  rows,
  index,
  select,
}: {
  rows: Rows;
  index: number;
  select: (i: number) => void;
}) {
  const amounts = rows.filter((r) => r.last).map((r) => r.net);
  const hi = Math.max(...amounts),
    lo = Math.min(...amounts);
  const x = (i: number) => 10 + i * 24;
  const y = (i: number) =>
    hi === lo ? 48 : 8 + (80 * (hi - rows[i].net)) / (hi - lo);
  const rate = (i: number) => 144 - rows[i].rate * 0.76;
  const pick = (e: React.PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    select(
      Math.max(
        0,
        Math.min(
          11,
          Math.round((((e.clientX - box.left) * 284) / box.width - 10) / 24),
        ),
      ),
    );
  };
  return (
    <>
      <small className="payLine">
        预计实发 · 元 <span>{yuan(lo)}</span> — <span>{yuan(hi)}</span>
      </small>
      <svg
        className="payChart"
        viewBox="0 0 284 148"
        preserveAspectRatio="none"
        aria-hidden="true"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          pick(e);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) pick(e);
        }}
      >
        <path d="M0 101H284" stroke="var(--hairline)" />
        <path d={"M" + x(index) + " 0V148"} stroke="var(--line)" />
        {rows.map(
          (r, i) =>
            r.last && (
              <g key={i}>
                {i > 0 && rows[i - 1].last && (
                  <>
                    <path
                      d={`M${x(i - 1)} ${y(i - 1)}L${x(i)} ${y(i)}`}
                      stroke="var(--value)"
                      strokeWidth="2"
                    />
                    <path
                      d={`M${x(i - 1)} ${rate(i - 1)}H${x(i)}V${rate(i)}`}
                      stroke="var(--rose)"
                      strokeDasharray="4 3"
                      fill="none"
                      strokeWidth="2"
                    />
                    {r.rate !== rows[i - 1].rate && (
                      <path
                        d={`M${x(i)} ${rate(i) - 4}l4 4 -4 4 -4 -4Z`}
                        fill="var(--rose)"
                      />
                    )}
                  </>
                )}
                <circle
                  cx={x(i)}
                  cy={y(i)}
                  r={i === index ? 4 : 2.5}
                  stroke="var(--value)"
                  strokeWidth="2"
                  fill={i === index ? "var(--value)" : "var(--canvas)"}
                />
              </g>
            ),
        )}
      </svg>
      <div className="payAxis">
        {rows.map((_, i) => (
          <span key={i}>{i + 1}</span>
        ))}
      </div>
      <small>虚线 · 累计预扣率 %　◆ 换档</small>
    </>
  );
}
export function Breakdown({
  profile,
  rows,
  year,
  index,
  select,
  children,
}: {
  children?: React.ReactNode;
  profile: PayrollProfile;
  rows: Rows;
  year: number;
  index: number;
  select: (i: number) => void;
}) {
  const r = rows[index],
    prev = rows[index - 1];
  const manual = profile.manualNet !== undefined;
  const choose = (i: number) => {
    if (i >= 0 && i < 12 && i !== index) {
      select(i);
      pulse();
    }
  };
  const payment = r.last;
  const bonus =
    (profile.annual?.bonus ?? 0) +
    (profile.pay.performanceTaxMode === "annual_bonus"
      ? profile.pay.performance
      : 0);
  const total = (separate: boolean) =>
    forecast(
      {
        ...profile,
        pay: { ...profile.pay, separateBonus: separate, eligible: separate },
      },
      year,
    ).reduce((n, row) => n + row.bonusTax + row.withheld, 0);
  const merged = bonus ? total(false) : 0,
    separate = bonus ? total(true) : 0;
  const funds = profile.pay.contributions
    .filter((v) => v.kind === "fund" || v.kind === "supplementaryFund")
    .map(contribution);
  const personalFund =
    funds.reduce((sum, v) => sum + v.employee, 0) * r.events.length;
  const review = r.events.some((e) => e.needsReview);
  const paidPerformance =
    profile.pay.performanceTaxMode === "post_tax_net"
      ? profile.pay.performance * r.events.length
      : 0;
  const steps: [string, number][] = [
    ["税前应发", r.gross - paidPerformance],
    ["个人五险一金", -r.personal],
    ["当月累计预扣", -r.withheld],
    ["奖金税", -r.bonusTax],
    ["税后绩效", paidPerformance],
    ["税后代扣", -profile.pay.postTax * r.events.length],
  ];
  const scale = Math.max(1, r.gross, r.gross - r.net);
  let balance = 0;
  return (
    <section
      className="paySection"
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") choose(index - 1);
        if (e.key === "ArrowRight") choose(index + 1);
      }}
    >
      <div className="payLine payMonth">
        <button
          aria-label="上月"
          disabled={!index}
          onClick={() => choose(index - 1)}
        >
          <ChevronLeft />
        </button>
        <b>
          {year} 年 {index + 1} 月
        </b>
        <button
          aria-label="下月"
          disabled={index === 11}
          onClick={() => choose(index + 1)}
        >
          <ChevronRight />
        </button>
      </div>
      <small>
        {manual
          ? "预计到手 · 手填 · 不推算税"
          : review
            ? "负差待核 · 不计作收入"
            : "预计实发 · 全年按同薪试算"}
      </small>
      <strong
        className="payHero"
        style={{
          fontSize:
            "min(2rem, " + 154 / Math.max(8, yuan(r.net).length) + "cqi)",
        }}
      >
        {payment ? yuan(r.net) : "本月无发薪"}
      </strong>
      {r.events.map((e) => (
        <small key={e.start}>
          {periodLabel(e)}
          {!e.known && " · 周历估算"}
        </small>
      ))}
      {children}
      {!manual && (
        <>
          <Curve rows={rows} index={index} select={choose} />
          <p>
            {index + 1} 月 ·{" "}
            {payment ? (
              <>
                {prev?.last && prev.rate !== r.rate && prev.rate + "% → "}
                {r.rate}%{" "}
                {prev?.last && (
                  <>
                    {" "}
                    · 环比{" "}
                    <span className="payDelta">
                      {r.net > prev.net ? "+" : ""}
                      {yuan(r.net - prev.net)}
                    </span>
                  </>
                )}
              </>
            ) : (
              "无发薪"
            )}
          </p>
          <details>
            <summary>逐月明细</summary>
            {rows.map((m, i) => (
              <button
                className="payLine"
                key={i}
                aria-current={index === i ? "true" : undefined}
                onClick={() => choose(i)}
              >
                {i + 1} 月 {i === index ? "✓" : ""}
                <span>
                  {m.events.some((e) => e.needsReview) && "待核 "}
                  {m.last ? yuan(m.net) : "无发薪"}
                </span>
                {m.last && (
                  <small>
                    预扣 {yuan(m.withheld)} · {m.rate}%
                  </small>
                )}
              </button>
            ))}
          </details>
          {payment && (
            <>
              <details>
                <summary>为什么跳档</summary>
                {r.events.map((e) => (
                  <p key={e.start}>
                    累计应税 {yuan(e.taxable)}，仅超过{" "}
                    {yuan(bracket(e.taxable).threshold)} 的部分适用{" "}
                    {bracket(e.taxable).rate}%。累计已扣 {yuan(e.paid)}
                    ，此前已扣 {yuan(e.paid - e.withheld)}，本次预扣{" "}
                    {yuan(e.withheld)}。
                  </p>
                ))}
              </details>
              <h3>工资拆解</h3>
              {steps.map(([name, n], i) => {
                if (!n && i > 2) return null;
                balance += n;
                return (
                  <div key={name}>
                    <div className="payLine">
                      {name}
                      <b>
                        {n < 0 ? "−" : i && n ? "+" : ""}
                        {yuan(Math.abs(n))}
                      </b>
                    </div>
                    <div className="payRail">
                      <div
                        style={{
                          marginLeft:
                            (100 * Math.max(0, balance - Math.max(n, 0))) /
                              scale +
                            "%",
                          width:
                            Math.min(100, (100 * Math.abs(n)) / scale) + "%",
                          background: n < 0 ? "var(--rose)" : "var(--value)",
                        }}
                      />
                    </div>
                  </div>
                );
              })}
              <div className="payLine">
                {review ? "负差待核" : "实发到手"}
                <b>{yuan(r.net)}</b>
              </div>
              <div className="payRail">
                <div
                  style={{
                    width: (100 * Math.max(0, r.net)) / scale + "%",
                  }}
                />
              </div>
              <details>
                <summary>
                  另入双边公积金　{funds.length ? yuan(r.fund) : "待补"}
                </summary>
                {funds.length ? (
                  <div className="payLine">
                    个人 {yuan(personalFund)}　单位{" "}
                    {yuan(r.fund - personalFund)}
                  </div>
                ) : (
                  <small>在缴费步骤填写公积金基数和比例</small>
                )}
              </details>
            </>
          )}
          <details>
            <summary>年终奖怎么计税</summary>
            {!bonus ? (
              "填入年终奖或年度绩效后对比"
            ) : year > 2027 ? (
              "单计政策待核，按并入试算"
            ) : (
              <>
                <div className="payLine">
                  并入全年税额<b>{yuan(merged)}</b>
                </div>
                <div className="payLine">
                  单计全年税额<b>{yuan(separate)}</b>
                </div>
                <p>
                  符合资格时，单计{merged >= separate ? "少" : "多"}缴{" "}
                  {yuan(Math.abs(merged - separate))} · 有效至 2027 年底
                </p>
              </>
            )}
          </details>
        </>
      )}
    </section>
  );
}
