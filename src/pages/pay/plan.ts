import { trialDue } from "../../data/posting";
import { pairLedger } from "../../domain/settlement";
import { paySchema } from "../../domain/recurring";
import type { Currency } from "../../domain/currency";
import {
  profileSchema,
  projectMonth,
  type PayrollProfile,
} from "../../domain/payroll";
import { bracket, type Ytd } from "../../domain/salary";
import { monthDay, plusDays } from "../../domain/civil";
import type { Library } from "../../data/library";

export function initialPlan() {
  return profileSchema.parse({
    id: "primary",
    revision: 1,
    pay: { employer: "本单位", base: 0 },
    manualNet: 0,
    cutoff: 31,
    payDay: 15,
    monthOffset: 0,
    move: "before",
    calendar: { weekdays: [1, 2, 3, 4, 5] },
    shifts: [
      [32400, 43200],
      [48600, 64800],
    ],
    autoPost: false,
  });
}
export class StalePlan extends Error {}
export async function savePlan(
  db: Library,
  original: PayrollProfile | undefined,
  draft: PayrollProfile,
) {
  const next = profileSchema.parse({
    ...draft,
    revision: (original?.revision ?? 0) + 1,
  });
  return db.transaction("rw", [db.profiles, ...db.balanceTables], async () => {
    const current = await db.profiles.get(next.id);
    if (JSON.stringify(current) !== JSON.stringify(original))
      throw new StalePlan();
    if (next.potBalanceId) await checkSlot(db, next.potBalanceId, "CNY");
    await db.profiles.put(next);
    return next;
  });
}
export function clockTime(seconds: number) {
  return new Date(seconds * 1000).toISOString().slice(11, 16);
}
export function schedule(
  start: string,
  end: string,
  lunch?: [string, string],
): PayrollProfile["shifts"] {
  const seconds = (value: string) => {
    if (!value) throw new Error("请补全班段时间");
    const [h, m] = value.split(":").map(Number);
    return h * 3600 + m * 60;
  };
  const a = seconds(start),
    b = seconds(end);
  const distance = (t: number) => (t - a + 86400) % 86400;
  if (a === b) throw new Error("上班与下班时间不能相同");
  if (!lunch) return [[a, b]];
  const [c, d] = lunch.map(seconds);
  if (!distance(c) || distance(c) >= distance(d) || distance(d) >= distance(b))
    throw new Error("午休起止须按顺序落在班内");
  return [
    [a, c],
    [d, b],
  ];
}

// Iterate service periods on both sides of January. A shifted payday can
// leave an empty month or put two payroll events in one tax month.
export function forecast(profile: PayrollProfile, year: number) {
  const months = Array.from(
    { length: 12 },
    () => [] as ReturnType<typeof projectMonth>[],
  );
  let previous: Ytd | undefined;
  for (let i = -1; i <= 12; i++) {
    const event = projectMonth(
      profile,
      monthDay(year + "-01-01", i - profile.monthOffset, 1),
      previous,
    );
    if (!event.date.startsWith(String(year))) continue;
    previous = event.ytd;
    months[Number(event.date.slice(5, 7)) - 1].push(event);
  }
  return months.map((events) => {
    const last = events.at(-1);
    const sum = (
      key: "net" | "gross" | "personal" | "fund" | "withheld" | "bonusTax",
    ) => events.reduce((n, e) => n + e[key], 0);
    return {
      events,
      last,
      net: sum("net"),
      gross: sum("gross"),
      personal: sum("personal"),
      fund: sum("fund"),
      withheld: sum("withheld"),
      bonusTax: sum("bonusTax"),
      ...bracket(last?.taxable ?? 0),
    };
  });
}
export function periodLabel(e: ReturnType<typeof projectMonth>) {
  return e.start + " 至 " + plusDays(e.end, -1) + " · " + e.date + " 发薪";
}

export async function checkSlot(db: Library, id: string, currency: Currency) {
  const slot = await db.potBalances.get(id);
  const pot = slot && (await db.pots.get(slot.potId));
  const account = pot && (await db.accounts.get(pot.accountId));
  if (!account || account.archived || slot?.currency !== currency)
    throw Error("账户已变更，请重新选择");
}

// A manual confirmation authorizes this period only, even when auto-post is off.
export function recordSalary(
  db: Library,
  profile: PayrollProfile,
  period: string,
  date: string,
  today: string,
  net: number,
  potBalanceId?: string,
) {
  const run = paySchema.parse({
    id: JSON.stringify([profile.id, period]),
    date,
    net,
    potBalanceId,
    confirmed: true,
  });
  return db.transaction(
    "rw",
    [
      db.profiles,
      db.payRuns,
      db.postings,
      db.settings,
      db.fxCache,
      db.cashFlows,
      ...db.balanceTables,
    ],
    async () => {
      if ((await db.profiles.get(profile.id))?.revision !== profile.revision)
        throw new StalePlan();
      if (await db.payRuns.get(run.id)) throw Error("本期工资已确认");
      if (potBalanceId) await checkSlot(db, potBalanceId, "CNY");
      const cash = await db.cashFlows.toArray();
      const { rows, flows } = trialDue(
        today,
        (await db.preferences()).baseCurrency,
        await db.fxCache.toArray(),
        [],
        [run],
        pairLedger(await db.postings.toArray(), cash),
      );
      if (!flows.length) throw Error("请核对发薪日与汇率");
      const declined = await db.settleDue(flows, rows, cash);
      if (declined.size) throw Error("请核对已有工资流水或收款账户");
      await db.payRuns.add(run);
      await db.postings.bulkAdd(rows);
      return rows[0].kind === "salary" && !!rows[0].manualFlowId;
    },
  );
}
