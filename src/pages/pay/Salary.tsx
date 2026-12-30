import { AccountPicker, usePayment } from "../../components/AccountPicker";
import { liveQuery } from "dexie";
import {
  useEffect,
  useContext,
  useState,
  useRef,
  useMemo,
  useLayoutEffect,
} from "react";
import { ArrowLeft } from "lucide-react";
import { motion, AnimatePresence, useIsPresent } from "motion/react";
import { Layer } from "../../components/Layer";
import { library } from "../../data/library";
import { type PayrollProfile } from "../../domain/payroll";
import { shanghaiDate } from "../../domain/civil";
import { pulse } from "../../services/haptics";
import { useQuiet } from "../../theme/motion";
import { usePayroll } from "./Privacy";
import {
  build,
  fields,
  extras,
  kinds,
  modes,
  template,
  type Fields,
} from "./fields";
import { parseAmount } from "../../services/shareText";
import { formatCurrency } from "../../domain/currency";
import { recordSalary, clockTime, forecast, savePlan, StalePlan } from "./plan";
import { Finance, salaryEstimate, scheduleFor } from "./Today";
import { earningsAt, clock } from "../../components/earningsClock";
import { Breakdown, yuan } from "./Breakdown";

const days = Object.fromEntries(
  Array.from({ length: 31 }, (_, i) => [i + 1, i + 1 + " 日"]),
);
const titles = ["收入与奖金", "五险一金与扣除", "时间与入账"];
function preview(f: Fields, year: number, original?: PayrollProfile) {
  try {
    const profile = build(f, original);
    const rows = forecast(profile, year);
    return { profile, rows };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "请检查配置" };
  }
}
function StepContent({ children }: { children: React.ReactNode }) {
  const present = useIsPresent();
  return (
    <div inert={!present} aria-hidden={!present}>
      {children}
    </div>
  );
}
type Month = ReturnType<typeof forecast>[number];

function monthAmount(row?: Month) {
  return !row ? "待补全" : row.last ? yuan(row.net) : "无发薪";
}

// Use the active attendance period for today's earnings, even when editing
// a different payout month or when the period pays out next year.
function Comparison({
  before,
  after,
  index,
  original,
  proposed,
}: {
  before?: Month[];
  after?: Month[];
  index: number;
  original?: PayrollProfile;
  proposed?: PayrollProfile;
}) {
  const finance = useContext(Finance);
  const data = finance?.data,
    startup = finance?.startup;
  const cost = useMemo(() => {
    if (!data || !startup) return null;
    try {
      return salaryEstimate(data, startup);
    } catch {
      return null;
    }
  }, [data, startup]);
  const now = Date.now();
  const date = shanghaiDate(now);
  function observe(plan?: PayrollProfile, rows?: Month[]) {
    if (!plan) return;
    try {
      const schedule = scheduleFor(plan, date, rows);
      if (!schedule) return;
      const frame = earningsAt(
        schedule,
        cost?.summary.query.asOfDate === date ? cost.cost : null,
        now,
      );
      if (!frame.live.missing) return frame;
    } catch {
      return;
    }
  }
  const from = observe(original, before),
    to = observe(proposed, after);
  const frame = to ?? from;
  const showTarget = frame?.cost && from?.hasWork && (!proposed || to?.hasWork);
  return (
    <div className="payCompare">
      <span>{index + 1} 月到手</span>
      <span>{original && "原方案"}</span>
      <span>
        {after?.[index].events.some((e) => e.needsReview)
          ? "负差待核"
          : "预计到手"}
      </span>
      <span>税后 · 元</span>
      <span>{original && monthAmount(before?.[index])}</span>
      <strong>{monthAmount(after?.[index])}</strong>
      <span>{frame ? clock(frame.seconds).slice(0, 5) : "今日"} 已赚</span>
      <span>{from && yuan(from.live.today)}</span>
      <b>{to ? yuan(to.live.today) : "—"}</b>
      {!!showTarget && (
        <>
          <span>{cost?.partial ? "部分回本" : "预估回本"}</span>
          <span>{from.breakEvenTime ?? "工时不足"}</span>
          <b>{to ? (to.breakEvenTime ?? "工时不足") : "—"}</b>
        </>
      )}
    </div>
  );
}

export function Salary() {
  const {
    profile: stored,
    open,
    resume,
    pending,
    close,
    exited,
  } = usePayroll();
  const [previous, setPrevious] = useState<{
    profile: PayrollProfile;
    rows: Month[];
  }>();
  const [receipt, setReceipt] = useState<PayrollProfile>();
  const profile =
    receipt && (!stored || stored.revision < receipt.revision)
      ? receipt
      : stored;
  const quiet = useQuiet();
  const today = shanghaiDate(Date.now()),
    year = Number(today.slice(0, 4));
  const [index, select] = useState(Number(today.slice(5, 7)) - 1);
  const defaultSlot = usePayment("CNY");
  const [draft, edit] = useState<{ source?: PayrollProfile; f: Fields }>();
  const [step, go] = useState(0);
  const [busy, wait] = useState(false),
    saving = useRef(false);
  const [error, report] = useState("");
  const [custom, customize] = useState(false);
  const [discard, confirm] = useState(false);
  const [conflict, refresh] = useState(false);
  const top = useRef<HTMLElement>(null);
  const original = draft ? draft.source : profile;
  const f = useMemo(
    () =>
      draft?.f ??
      (profile
        ? fields(profile)
        : { ...fields(), potBalanceId: defaultSlot ?? "" }),
    [draft, profile, defaultSlot],
  );
  const result = useMemo(
    () => (open ? preview(f, year, original) : { error: "" }),
    [open, f, year, original],
  );
  const saved = useMemo(() => {
    if (!open || !profile) return;
    try {
      return forecast(profile, year);
    } catch {
      return;
    }
  }, [profile, year, open]);
  const editing = !!draft || !profile;
  const manual = !!f.manual;
  const scroll = useRef(0);
  const [kind, pick] = useState<keyof typeof kinds>();
  const [backward, reverse] = useState(false);
  const parentScroll = useRef(0);
  const focus = useRef("");
  const restoredField = useRef("");
  useLayoutEffect(() => {
    if (!open) return;
    const panel = top.current?.closest(".detail");
    if (!panel) return;
    panel.scrollTop = scroll.current;
    const key = restoredField.current;
    if (key) {
      panel
        .querySelector<HTMLElement>('[data-field="' + key + '"]')
        ?.focus({ preventScroll: true });
      restoredField.current = "";
    }
    function remember() {
      scroll.current = panel!.scrollTop;
    }
    panel.addEventListener("scroll", remember);
    return () => {
      panel.removeEventListener("scroll", remember);
      restoredField.current = focus.current;
    };
  }, [open, step, editing, manual, kind]);
  function editKind(next?: keyof typeof kinds) {
    reverse(!next);
    if (next) {
      parentScroll.current = top.current?.closest(".detail")?.scrollTop ?? 0;
      scroll.current = 0;
      focus.current = next + "Base";
    } else {
      scroll.current = parentScroll.current;
      focus.current = kind ?? "";
    }
    pick(next);
    pulse();
  }
  function update(patch: Fields) {
    edit({ source: original, f: { ...f, ...patch } });
    resume(true);
    report("");
  }
  function change(next: number) {
    reverse(next < step);
    focus.current = "";
    scroll.current = 0;
    go(next);
    pulse();
  }
  function reset() {
    pick(undefined);
    focus.current = "";
    edit(undefined);
    customize(false);
    resume(false);
    go(0);
    confirm(false);
    refresh(false);
    report("");
    scroll.current = 0;
  }
  function back() {
    if (saving.current) return;
    if (discard) {
      confirm(false);
      return;
    }
    if (kind) {
      editKind();
      return;
    }
    if (editing && !manual && step) {
      change(step - 1);
      return;
    }
    scroll.current = top.current?.closest(".detail")?.scrollTop ?? 0;
    if (!pending) reset();
    setPrevious(undefined);
    setReceipt(undefined);
    close();
  }
  function field(key: string, label: string, type = "text") {
    return (
      <label className="payLine">
        {label}
        <input
          data-field={key}
          type={type}
          inputMode={type === "text" ? "decimal" : undefined}
          autoComplete="off"
          placeholder={type === "text" ? "0.00" : undefined}
          value={f[key] ?? ""}
          onChange={(e) => update({ [key]: e.target.value })}
        />
      </label>
    );
  }
  function choice(key: string, label: string, options: Record<string, string>) {
    return (
      <label className="payLine">
        {label}
        <select
          aria-label={label}
          value={f[key]}
          onChange={(e) => {
            pulse();
            update(
              key === "city"
                ? template(f, e.target.value)
                : { [key]: e.target.value },
            );
          }}
        >
          {Object.entries(options).map(([v, t]) => (
            <option key={v} value={v}>
              {t}
            </option>
          ))}
        </select>
      </label>
    );
  }
  function toggle(key: string, label: string) {
    return (
      <label className="payLine">
        {label}
        <input
          type="checkbox"
          role="switch"
          checked={!!f[key]}
          onChange={(e) => {
            pulse();
            update({ [key]: e.target.checked ? "yes" : "" });
          }}
        />
      </label>
    );
  }
  const outdated =
    f.city === "Shanghai" ||
    (f.city === "Beijing" && (today < "2026-07-01" || today > "2027-06-30"));
  async function save() {
    if (!result.profile || saving.current) return;
    saving.current = true;
    wait(true);
    report("");
    try {
      const next = await savePlan(library, original, result.profile);
      reset();
      pulse("Success");
      // Keep the transaction receipt until the live query catches up.
      setPrevious(
        original && saved ? { profile: original, rows: saved } : undefined,
      );
      setReceipt(next);
    } catch (e) {
      refresh(e instanceof StalePlan);
      report(
        e instanceof StalePlan
          ? "方案已更改，请重新读取"
          : "没能保存，填写内容还在 · 重试",
      );
      pulse("Warning");
    } finally {
      saving.current = false;
      wait(false);
    }
  }
  const time = (
    <>
      <h3>每天的班段</h3>
      {original && original.shifts.length > 2 && (
        <small>
          原班段{" "}
          {original.shifts
            .map(([a, b]) => clockTime(a) + "–" + clockTime(b))
            .join("、")}
          。修改上下班或午休将重排为所填起止范围内的班段。
        </small>
      )}
      {field("start", "上班时间", "time")}
      {field("end", "下班时间", "time")}
      {f.end < f.start && <small>次日下班</small>}
      {toggle("break", "午休")}
      {f.break && (
        <>
          {field("from", "午休开始", "time")}
          {field("to", "午休结束", "time")}
        </>
      )}
      <label className="payLine">
        每周工作制
        <select
          aria-label="每周工作制"
          value={
            !custom && (f.days === "12345" || f.days === "123456")
              ? f.days
              : "custom"
          }
          onChange={(e) => {
            customize(e.target.value === "custom");
            if (e.target.value !== "custom") update({ days: e.target.value });
            pulse();
          }}
        >
          <option value="12345">双休</option>
          <option value="123456">单休</option>
          <option value="custom">自定义工作日</option>
        </select>
      </label>
      {custom || !(f.days === "12345" || f.days === "123456") ? (
        <div className="payWeek">
          {"一二三四五六日".split("").map((name, i) => {
            const day = String((i + 1) % 7),
              on = f.days.includes(day);
            return (
              <button
                key={day}
                aria-label={"周" + name}
                aria-pressed={on}
                onClick={() => {
                  pulse();
                  update({
                    days: on
                      ? f.days.replace(day, "")
                      : (f.days + day).split("").sort().join(""),
                  });
                }}
              >
                {name}
              </button>
            );
          })}
        </div>
      ) : null}
      <small>按本机节假日与调休安排，缺日历时按周历估算</small>
      <h3>发薪安排</h3>
      {choice("cutoff", "考勤截止日", { ...days, 31: "月末" })}
      {choice("offset", "发薪月份", { 0: "当月", 1: "次月" })}
      {choice("payDay", "发薪日", days)}
      {choice("move", "遇休息日", {
        before: "提前",
        after: "顺延",
        none: "保持原日",
      })}
      <AccountPicker
        currency="CNY"
        label="工资收款账户"
        value={f.potBalanceId || undefined}
        select={(id) => update({ potBalanceId: id ?? "" })}
      />
      {toggle("auto", "发薪日自动记账")}
      <small>仅在本机记账，不会收款。未确认实发时不入账。</small>
    </>
  );
  const annual = f.mode === "annual_bonus";
  const income = (
    <>
      {field("base", "税前月薪")}
      {field("allowance", "每月补贴")}
      {field("performance", annual ? "年度绩效" : "每月绩效")}
      {choice("mode", "绩效口径", modes)}
      {f.mode === "post_tax_net" && <small>仅填工资条上已完税的净额</small>}
      {field("bonus", "年终奖")}
      {choice(
        "month",
        "奖金发放月",
        Object.fromEntries(
          Array.from({ length: 12 }, (_, i) => [i + 1, i + 1 + " 月"]),
        ),
      )}
      {toggle("separate", "年终奖单独计税")}
      {(annual || f.separate) && (
        <>
          {toggle("eligible", "符合条件且今年未用过单计资格")}
          <small>
            {!f.eligible || year > 2027
              ? "未确认或已过期，按并入综合所得试算"
              : "年度绩效与年终奖同月发放，共用一次资格"}
          </small>
        </>
      )}
    </>
  );
  const benefits = (
    <>
      {choice("city", "缴费模板", {
        custom: "照工资条填",
        Beijing: "北京 · 公积金",
        Shanghai: "上海 · 历史社保",
      })}
      {f.city === "Shanghai" && (
        <small>
          个人 2022.11、单位 2024.03
          历史比例，仅补养老、医疗、失业空项。请核对现行值。
        </small>
      )}
      {f.city === "Beijing" && (
        <small>
          北京公积金 2026.07–2027.06，基数 2540–36348 元，比例 5%–12%
          自填。其他项待补。
        </small>
      )}
      {outdated && toggle("verified", "已核对历史参考与工资条")}
      {field("common", "缴费基数")}
      <small>
        留空按月薪。比例填百分数，个人实缴优先，按可扣额试算。未填项目不计入。
      </small>
      {(Object.keys(kinds) as (keyof typeof kinds)[]).map((k) => (
        <button
          key={k}
          className="payLine payLink"
          aria-label={kinds[k]}
          data-field={k}
          onClick={() => editKind(k)}
        >
          {kinds[k]}
          <span>
            {f[k + "Actual"]
              ? "实缴 " + f[k + "Actual"]
              : f[k + "Self"]
                ? f[k + "Self"] + "%"
                : "待填"}
            　›
          </span>
        </button>
      ))}
      <h3>专项附加扣除</h3>
      <small>每月申报金额 · 租房与房贷二选一</small>
      {Object.entries(extras).map(([key, name]) => (
        <div key={key}>{field(key, name)}</div>
      ))}
    </>
  );
  const next = !manual && step < 2;
  const editor = kind && (
    <>
      <h3>{kinds[kind]}</h3>
      {kind === "fund" && f.city === "Beijing" && (
        <small>
          北京参考 · 核定基数按 2540–36348 元计算。切回照工资条填可解除限制。
        </small>
      )}
      {field(kind + "Base", "核定基数")}
      {field(kind + "Self", "个人比例 %")}
      {field(kind + "Unit", "单位比例 %")}
      {field(kind + "Actual", "个人实缴")}
      <button onClick={() => editKind()}>返回缴费明细</button>
    </>
  );
  return (
    <AnimatePresence onExitComplete={exited}>
      {open && (
        <Layer
          key="panel"
          detail
          slide
          restoreFocus={false}
          label="工资方案"
          close={back}
        >
          <article
            className="payPage"
            ref={top}
            onFocusCapture={(e) => {
              const key = e.target.dataset.field;
              if (key) focus.current = key;
            }}
          >
            <header>
              <button aria-label="返回" disabled={busy} onClick={back}>
                <ArrowLeft />
              </button>
              <h2>{editing ? "工资设置" : "工资拆解"}</h2>
            </header>
            {discard ? (
              <>
                <p>放弃本次填写？已保存的方案不变。</p>
                <button onClick={() => confirm(false)}>继续填写</button>
                <button onClick={reset}>确认放弃</button>
              </>
            ) : (
              <>
                {editing ? (
                  <fieldset disabled={busy}>
                    {!kind && (
                      <>
                        <div className="payModes">
                          {["直接填到手", "按税前试算"].map((t, i) => (
                            <button
                              key={t}
                              aria-pressed={manual === (i === 0)}
                              onClick={() => {
                                change(0);
                                update({ manual: i ? "" : "yes" });
                              }}
                            >
                              {t}
                            </button>
                          ))}
                        </div>
                        {!manual && (
                          <>
                            <h3>
                              第 {step + 1} 步 · {titles[step]}
                            </h3>
                            <small>共 3 步 · 人民币元</small>
                            {titles.map(
                              (title, i) =>
                                i !== step &&
                                (i < step || profile) && (
                                  <button
                                    className="payLine payLink"
                                    key={title}
                                    onClick={() => change(i)}
                                    aria-label={title}
                                  >
                                    {title}
                                    <span>
                                      {i === 0
                                        ? f.base || "待填"
                                        : i === 1
                                          ? {
                                              Beijing: "北京",
                                              Shanghai: "上海",
                                              custom: "工资条",
                                            }[f.city]
                                          : f.start + "–" + f.end}{" "}
                                      ›
                                    </span>
                                  </button>
                                ),
                            )}
                          </>
                        )}
                      </>
                    )}
                    <Comparison
                      before={saved}
                      after={result.rows}
                      index={index}
                      original={profile}
                      proposed={result.profile}
                    />
                    <div className="payStage">
                      <AnimatePresence
                        initial={false}
                        mode="popLayout"
                        custom={backward}
                      >
                        <motion.div
                          key={kind ?? (manual ? "net" : step)}
                          initial={{
                            x: quiet || backward ? 0 : 16,
                            opacity: 0,
                          }}
                          animate={{ x: 0, opacity: 1 }}
                          variants={{
                            leave: (back: boolean) => ({
                              x: quiet || !back ? 0 : 16,
                              opacity: 0,
                              transition: {
                                duration: quiet ? 0.08 : 0.21,
                                ease: [0.32, 0.72, 0, 1],
                              },
                            }),
                          }}
                          exit="leave"
                          transition={{
                            duration: quiet ? 0.08 : backward ? 0.21 : 0.28,
                            ease: [0.32, 0.72, 0, 1],
                          }}
                        >
                          <StepContent>
                            {editor ??
                              (manual ? (
                                <>
                                  {field("net", "税后到手")}
                                  <small>手填 · 不推算税，人民币元</small>
                                  {time}
                                </>
                              ) : (
                                [income, benefits, time][step]
                              ))}
                          </StepContent>
                        </motion.div>
                      </AnimatePresence>
                    </div>
                    <div className="payActions">
                      {!kind && !next && (
                        <small>保存只更新估算，确认实发后才入账</small>
                      )}
                      {(result.error || error) && (
                        <p role="alert">{error || result.error}</p>
                      )}
                      {outdated && !manual && !f.verified && (
                        <p>请先在缴费步骤核对历史模板</p>
                      )}
                      {!kind &&
                        (conflict ? (
                          <button onClick={reset}>重新读取</button>
                        ) : next ? (
                          <button
                            className="primary"
                            onClick={() => change(step + 1)}
                          >
                            下一步
                          </button>
                        ) : (
                          <button
                            className="primary"
                            disabled={
                              !result.profile ||
                              (!manual && !!outdated && !f.verified)
                            }
                            onClick={save}
                          >
                            {busy ? "保存中" : "保存工资方案"}
                          </button>
                        ))}
                      {!kind && pending && (
                        <button onClick={() => confirm(true)}>放弃填写</button>
                      )}
                    </div>
                  </fieldset>
                ) : (
                  <div className="payLine">
                    <small role="status">
                      {receipt ? "工资方案已保存" : "本机工资方案"}
                    </small>
                    <button
                      onClick={() => {
                        edit({ source: profile, f: fields(profile) });
                        change(0);
                      }}
                    >
                      调整工资
                    </button>
                  </div>
                )}
                {!editing &&
                  receipt &&
                  previous &&
                  profile?.revision === receipt.revision &&
                  saved && (
                    <Comparison
                      before={previous.rows}
                      after={saved}
                      index={index}
                      original={previous.profile}
                      proposed={profile}
                    />
                  )}
                {!editing && saved && profile ? (
                  <Breakdown
                    profile={profile}
                    rows={saved}
                    year={year}
                    index={index}
                    select={select}
                  >
                    {saved[index].events.map((event) => (
                      <SalaryReceipt
                        key={profile.revision + event.start}
                        event={event}
                        profile={profile}
                        today={today}
                      />
                    ))}
                  </Breakdown>
                ) : (
                  result.rows && (
                    <Breakdown
                      profile={result.profile}
                      rows={result.rows}
                      year={year}
                      index={index}
                      select={select}
                    />
                  )
                )}
              </>
            )}
          </article>
        </Layer>
      )}
    </AnimatePresence>
  );
}

function SalaryReceipt({
  event,
  profile,
  today,
}: {
  event: ReturnType<typeof forecast>[number]["events"][number];
  profile: PayrollProfile;
  today: string;
}) {
  const [open, show] = useState(false);
  const [value, set] = useState(formatCurrency(event.net, "CNY"));
  const [slot, choose] = useState(profile.potBalanceId);
  const [message, report] = useState("");
  const [busy, wait] = useState(false);
  const saving = useRef(false);
  const net = parseAmount(value, "CNY");
  const id = JSON.stringify([profile.id, event.nominal.slice(0, 7)]);
  const [failed, setFailed] = useState(false);
  const [confirmed, setConfirmed] = useState<{
    date: string;
    net: number;
  } | null>();
  useEffect(() => {
    const subscription = liveQuery(() => library.payRuns.get(id)).subscribe({
      next(run) {
        setConfirmed(run?.confirmed ? run : null);
      },
      error() {
        setFailed(true);
      },
    });
    return () => subscription.unsubscribe();
  }, [id]);
  if (failed) return <p role="alert">实发记录读取失败，请重新打开核对</p>;
  if (confirmed === undefined) return null;
  if (confirmed)
    return (
      <div className="payActual">
        <div className="payLine">
          已确认实发 · {confirmed.date}
          <b>{yuan(confirmed.net)}</b>
        </div>
        {message && <p role="status">{message}</p>}
      </div>
    );
  if (event.date > today) return null;
  async function save() {
    if (!net || saving.current) return;
    saving.current = true;
    wait(true);
    try {
      const linked = await recordSalary(
        library,
        profile,
        event.nominal.slice(0, 7),
        event.date,
        today,
        net,
        slot,
      );
      report(linked ? "已关联原工资流水，未重复入账" : "工资已入账");
      pulse("Success");
    } catch (e) {
      saving.current = false;
      report(
        e instanceof StalePlan
          ? "方案已变更，请重开核对"
          : e instanceof Error && e.name === "Error"
            ? e.message
            : "入账失败，请核对后重试",
      );
    } finally {
      wait(false);
    }
  }
  return (
    <div className="payActual">
      <button aria-expanded={open} onClick={() => show(!open)}>
        核对到账 · {event.date}
      </button>
      {open && (
        <fieldset disabled={busy || saving.current}>
          <label>
            实发金额 · CNY
            <input
              inputMode="decimal"
              value={value}
              onChange={(e) => set(e.target.value)}
            />
          </label>
          <AccountPicker
            label="本期收款账户"
            value={slot}
            currency="CNY"
            select={choose}
          />
          <button className="primary" disabled={!net} onClick={save}>
            确认实发入账
          </button>
        </fieldset>
      )}
      {message && <p role="status">{message}</p>}
    </div>
  );
}
