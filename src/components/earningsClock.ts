import { useLayoutEffect, useRef, useState } from "react";
import { pulse } from "../services/haptics";
import {
  computeLiveEarnings,
  computeDailyBreakEven,
  nextPay,
  resolveDay,
  type Calendar,
} from "../domain/cnCalendar";
import { bundled } from "../domain/holidayData";

export type EarningsSchedule = Parameters<typeof computeLiveEarnings>[0] & {
  calendar: Calendar;
  payDay?: number;
  move?: Parameters<typeof nextPay>[2];
};

export function clock(seconds: number) {
  const pad = (n: number) => String(Math.floor(n)).padStart(2, "0");
  const minutes = pad(seconds / 3600) + ":" + pad((seconds % 3600) / 60);
  return seconds % 60 ? minutes + ":" + pad(seconds % 60) : minutes;
}

export function earningsAt(
  schedule: EarningsSchedule,
  cost: number | null,
  now: number,
) {
  const { calendar, payDay, move } = schedule;
  const live = computeLiveEarnings(schedule, calendar, now);
  const { date, parts, midnight } = live;
  const day = resolveDay(date, calendar);
  const hasWork = live.workParts.length > 0;
  const year = Number(date.slice(0, 4));
  const makeup = (calendar.years?.[year] ?? bundled[year])?.work.includes(date);
  const seconds = Math.floor((now - midnight) / 1000);
  const active = ([s, e]: [number, number]) => s <= seconds && seconds < e;
  const working = live.workParts.some(active);
  const isWorkPart = ([s, e]: [number, number]) =>
    live.workParts.some(([ws, we]) => ws === s && we === e);
  const prevPart = [...parts].reverse().find(([, e]) => e <= seconds);
  const nextPart = parts.find(([s]) => s > seconds);
  const inLeaveGap =
    !!prevPart && !!nextPart && !isWorkPart(prevPart) && !isWorkPart(nextPart);
  const onLeave =
    !working &&
    (parts.some(active) ||
      inLeaveGap ||
      (!hasWork && (live.paidLeave || parts.length > 0)));
  const next = live.workParts.find(([s]) => s > seconds);
  const total = parts.reduce((sum, [s, e]) => sum + e - s, 0);
  const elapsed = parts.reduce(
    (sum, [s, e]) => sum + Math.max(0, Math.min(seconds, e) - s),
    0,
  );
  const status = !total
    ? day.statutory && !calendar.overrides?.[date]
      ? "法定假日休息中"
      : "今天休息"
    : working
      ? "工作中"
      : !next
        ? "已下班"
        : !live.workParts.some(([s]) => s < seconds)
          ? clock(next[0]) + " 上班"
          : (seconds >= 39600 && seconds < 54000 ? "午休中" : "休息中") +
            " · " +
            clock(next[0]) +
            " 继续";
  const pay = payDay ? nextPay(date, payDay, move, calendar) : null;
  const result = computeDailyBreakEven(live, cost);
  return {
    live,
    pay,
    cost,
    now,
    working,
    seconds,
    hasWork,
    label: onLeave
      ? "带薪休假"
      : makeup && day.work
        ? "调休补班 · " + status
        : status,
    hours: total ? elapsed / total : null,
    result,
    breakEvenTime:
      result.at === null ? null : clock((result.at - midnight) / 1000),
  };
}

export type EarningsFrame = ReturnType<typeof earningsAt>;

// The final earned second belongs to the interval ending at the crossing,
// even if the clock has already switched to the next status.
export function earnedAtWork(live: EarningsFrame["live"], at: number) {
  const seconds = (at - live.midnight) / 1000;
  return live.workParts.some(
    ([start, end]) => start < seconds && seconds <= end,
  );
}

// One foreground observation stream. Reopening, editing a target or resuming
// starts with a baseline, never with a comparison against the last screen.
const celebrated = new Set<string>();
export function useEarningsClock(
  schedule: EarningsSchedule,
  cost: number | null,
  active: boolean,
  costDate?: string,
) {
  const ref = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(!document.hidden);
  const [inView, setInView] = useState(
    typeof IntersectionObserver === "undefined",
  );
  useLayoutEffect(() => {
    const change = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", change);
    const observer =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver((entries) =>
            setInView(entries[entries.length - 1].isIntersecting),
          )
        : null;
    observer?.observe(ref.current!);
    return () => {
      document.removeEventListener("visibilitychange", change);
      observer?.disconnect();
    };
  }, []);
  const running = visible && active && inView;
  // Parents may recreate equivalent profile objects on every render.
  const key = JSON.stringify([schedule, cost, costDate, running]);
  const [sample, setSample] = useState({ key, now: Date.now(), previous: 0 });
  useLayoutEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let last = 0,
      lastTick = 0;
    function read() {
      const now = Date.now();
      // Wall time determines earnings. A clock adjustment is not earned time.
      const tick = performance.now();
      const drift = Math.abs(now - last - (tick - lastTick));
      const previous = drift < 100 ? last : 0;
      lastTick = tick;
      last = now;
      setSample({ key, now, previous });
      if (running && !document.hidden)
        timer = setTimeout(read, 1000 - (now % 1000));
    }
    read();
    return () => clearTimeout(timer);
  }, [key, running]);
  const { now, previous } = sample;
  const frame = earningsAt(schedule, cost, now);
  const { live, result } = frame;
  const continuous =
    running &&
    sample.key === key &&
    previous >= live.midnight &&
    now > previous &&
    now - previous < 1800;
  const crossing =
    continuous &&
    live.known &&
    (!costDate || costDate === live.date) &&
    result.at !== null &&
    earnedAtWork(live, result.at) &&
    previous < result.at &&
    now >= result.at;
  const [flash, setFlash] = useState(false);
  useLayoutEffect(() => {
    if (!crossing || document.hidden || celebrated.has(live.date)) return;
    celebrated.add(live.date);
    pulse("Success", "earnings");
    setFlash(true);
    return () => setFlash(false);
  }, [crossing, live.date, key]);
  return { ref, frame, continuous, flash: flash && continuous };
}
