import { z } from "zod";
export const day = z.iso.date();
function shanghaiStamp(now: number) {
  return new Date(now + 28800000).toISOString();
}
export function shanghaiTime(now: number) {
  return shanghaiStamp(now).slice(11, 16);
}
export function shanghaiDate(now: number) {
  return shanghaiStamp(now).slice(0, 10);
}
export function daysBetween(a: string, b: string) {
  return (Date.parse(day.parse(b)) - Date.parse(day.parse(a))) / 86400000;
}
export function plusDays(date: string, n: number) {
  return day.parse(
    new Date(Date.parse(day.parse(date)) + n * 86400000)
      .toISOString()
      .split("T")[0],
  );
}
export function monthDay(date: string, offset: number, anchor: number) {
  if (
    !Number.isInteger(anchor) ||
    anchor < 1 ||
    anchor > 31 ||
    !Number.isInteger(offset)
  )
    throw RangeError("无效日期锚点");
  const d = new Date(day.parse(date));
  d.setUTCMonth(d.getUTCMonth() + offset + 1, 0);
  d.setUTCDate(Math.min(anchor, d.getUTCDate()));
  return day.parse(d.toISOString().split("T")[0]);
}
