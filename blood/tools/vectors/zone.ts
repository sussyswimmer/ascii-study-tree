// Writes pkg/base/vectors/zone.json: how this Node reads the local clock in zones with every kind of clock change.
// Run in blood/: node tools/vectors/zone.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { addDays, dayFromNumber, dayNumber, daysBetween, localDateOf, mondayOf, weekdayOf } from "../../../src/state/garden-rules.ts";
import { clockText, machineTime } from "../../../src/state/stats-rules.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const offset = (ms: number): number => -new Date(ms).getTimezoneOffset() * 60;

/** Each clock change between two times, as [from ms, offset s], the offset at `from` first. */
function spans(from: number, to: number): [number, number][] {
  const out: [number, number][] = [[from, offset(from)]];
  for (let at = from; at < to; at += HOUR) {
    if (offset(at) === offset(at + HOUR)) continue;
    let lo = at;
    let hi = at + HOUR;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (offset(mid) === offset(at)) lo = mid;
      else hi = mid;
    }
    out.push([hi, offset(hi)]);
  }
  return out;
}

const both: [number, number] = [Date.UTC(2025, 11, 15), Date.UTC(2028, 0, 15)];
const ZONES: [string, [number, number]][] = [
  ["Asia/Ho_Chi_Minh", both],
  ["America/New_York", both],
  ["Europe/London", both],
  // Half an hour forward and back.
  ["Australia/Lord_Howe", both],
  ["Asia/Kathmandu", both],
  // Clocks change at midnight: 00:00 to 01:00 in spring, and in autumn 01:00 to 00:00 (Havana) or 24:00 to 23:00 (Santiago, Cairo).
  ["America/Havana", both],
  ["America/Santiago", both],
  ["Africa/Cairo", both],
  // Two changes a few weeks apart.
  ["Africa/Casablanca", both],
  // 2011-12-30 never happened here.
  ["Pacific/Apia", [Date.UTC(2011, 11, 20), Date.UTC(2012, 0, 10)]],
];

const zones = ZONES.map(([name, [from, to]]) => {
  process.env.TZ = name;
  const list = spans(from, to);
  const times = new Set<number>();
  for (const [at] of list.slice(1)) for (const d of [-DAY, -HOUR, -31 * MIN, -1, 0, 1, 29 * MIN + 59_999, HOUR - 1, HOUR, DAY]) times.add(at + d);
  const step = Math.max(HOUR * 5, Math.floor((to - from) / 60)) + 7 * MIN + 1234;
  for (let at = from; at < to; at += step) times.add(at);
  const days = new Set<string>();
  for (const [at] of list.slice(1)) for (const d of [-2, -1, 0, 1, 2]) days.add(addDays(localDateOf(at), d));
  for (let at = from + 2 * DAY; at < to; at += step * 4) days.add(localDateOf(at));
  return {
    name,
    spans: list.map(([from_ms, offset_s]) => ({ from_ms, offset_s })),
    times: [...times].sort((a, b) => a - b).map((ms) => ({ ms, offset_s: offset(ms), day: localDateOf(ms), hour: machineTime.hour(ms), minute: new Date(ms).getMinutes(), week_hour: machineTime.weekHour(ms), next_hour: machineTime.nextHour(ms), clock: clockText(ms) })),
    starts: [...days].sort().map((day) => {
      const [y, m, d] = day.split("-").map(Number);
      return { day, ms: new Date(y, m - 1, d).getTime() };
    }),
    apart: list.slice(1).map(([at]) => ({ from: at - HOUR, to: at + 23 * HOUR, days: daysBetween(at - HOUR, at + 23 * HOUR) })),
  };
});

const dates = ["1970-01-01", "1969-12-31", "2000-02-29", "2024-02-28", "2026-01-01", "2026-03-01", "2026-12-31", "2027-01-03", "2027-01-04", "2028-02-29", "2100-02-28", "1900-03-01"].map((d) => {
  const n = dayNumber(d);
  if (dayFromNumber(n) !== d) throw new Error(d);
  return { date: d, n, weekday: weekdayOf(d), monday: mondayOf(d), next: addDays(d, 1), last: addDays(d, -1), far: addDays(d, 400) };
});

mkdirSync("pkg/base/vectors", { recursive: true });
writeFileSync("pkg/base/vectors/zone.json", `${JSON.stringify({ zones, dates })}\n`);
