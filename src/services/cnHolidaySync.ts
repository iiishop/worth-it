import { z } from "zod";
import type { Library } from "../data/library";
import { day } from "../domain/model";
import { bundled, revision, type YearData } from "../domain/holidayData";
export interface CachedYear {
  year: number;
  checked: number;
  digest: string;
  data: YearData;
  previous?: YearData;
}
export async function readCalendar(db: Library) {
  const years: Record<number, YearData> = {};
  for (const row of await db.holidays.toArray())
    if (row.digest === bundled[row.year]?.digest) years[row.year] = row.data;
  return { years };
}
// Until an approved manifest signing channel exists, ship the trust list with the app.
export async function syncHolidays(
  db: Library,
  year: number,
  enabled = false,
  request = fetch,
  now = Date.now(),
) {
  const approved = bundled[year];
  if (!enabled || !approved) return "offline";
  const reserved = await db.transaction("rw", db.holidayAttempts, async () => {
    const last = await db.holidayAttempts.get(year);
    if (last !== undefined && last + 604800000 > now) return false;
    await db.holidayAttempts.put(now, year);
    return true;
  });
  if (!reserved) return "cached";
  try {
    const response = await request(
      "https://raw.githubusercontent.com/NateScarlet/holiday-cn/" +
        revision +
        "/" +
        year +
        ".json",
      {
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!response.ok || Number(response.headers.get("content-length")) > 65536)
      return "failed";
    const raw = await response.arrayBuffer();
    if (raw.byteLength > 65536) return "failed";
    const { days } = z
      .object({
        year: z.literal(year),
        days: z
          .array(z.object({ date: day, isOffDay: z.boolean() }))
          .nonempty(),
      })
      .parse(JSON.parse(new TextDecoder().decode(raw)));
    if (
      new Set(days.map((d) => d.date)).size !== days.length ||
      days.some((d) => !d.date.startsWith(year + "-"))
    )
      return "failed";
    const digest = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", raw)),
      (b) => b.toString(16).padStart(2, "0"),
    ).join("");
    if (digest !== approved.digest) return "failed";
    const data: YearData = { off: [], work: [] };
    for (const d of days) data[d.isOffDay ? "off" : "work"].push(d.date);
    return await db.transaction("rw", db.holidays, async () => {
      const current = await db.holidays.get(year);
      if (current && current.checked >= now) return "stale";
      await db.holidays.put({
        year,
        data,
        digest,
        checked: now,
        previous: current?.data,
      });
      return "updated";
    });
  } catch {
    return "failed";
  }
}
