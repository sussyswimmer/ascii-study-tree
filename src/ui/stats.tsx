// The Stats panel (spec 2.10, "How P6 shows stats"): the filters on top, nine views as tabs, one at a time. It reads the rows once (store.getStats) and
// again as the garden changes; every number is worked out in state/stats-rules.ts and every chart is laid out and drawn by render/charts.ts. This file
// joins the two: which numbers go in which chart, its readout, its table for screen readers and its CSV.

import { type ComponentChildren, createContext, type InputHTMLAttributes } from "preact";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  amount,
  barChart,
  calendarHeatmap,
  cellAt,
  type Chart,
  colsFor,
  donutChart,
  drawChart,
  histogram,
  hitAt,
  hourHeatmap,
  isolate,
  lineChart,
  LOOK,
  stackedBarChart,
  type Tile,
  timeAxis,
  trailingMean,
} from "../render/charts";
import { mondayOf } from "../state/garden-rules";
import { TERM_KEY } from "../state/engine-rules";
import {
  afterBlockedCsv,
  animalsCsv,
  blocked,
  blockedDaysCsv,
  blockedRulesCsv,
  branchesCsv,
  bySubject,
  calendarCsv,
  clockText,
  type CsvChart,
  csvName,
  decorationsCsv,
  distraction,
  filterChoices,
  gardenStats,
  hourText,
  isFiltered,
  lockin,
  lostHoursCsv,
  lostSessionsCsv,
  overview,
  overviewCsv,
  pickSection,
  records,
  recordsCsv,
  resolveRange,
  rhythm,
  rhythmCsv,
  RUN_BINS,
  runsCsv,
  sectionsCsv,
  speciesCsv,
  type StatsQuery,
  type StatsRange,
  subjectsCsv,
  trend,
  trendCsv,
} from "../state/stats-rules";
import { type Garden, type StatsData, store } from "../state/store";
import { Card } from "./bits";
import {
  bucketText,
  countText,
  dayText,
  dayWords,
  decorGroupText,
  evenTiles,
  halfTyped,
  keepOffered,
  type MarkLayout,
  rangeAsk,
  rarityTitle,
  savedText,
  spanText,
  STATS_RANGES,
  STATS_TABS,
  type StatsTab,
  stepMark,
  stepTab,
  termOpened,
  termSettle,
  termTyped,
  paperColor,
  WEEKDAYS,
} from "./shell-rules";

/** While the panel is open the rows are read again as things change, at most this often. */
const REREAD_MS = 4000;
/** Sessions drawn in the Distraction view, the latest ones; the CSV has them all. */
const SESSIONS_SHOWN = 30;
/** Idle and distracted time, as the composer's bar colours them. */
const IDLE_COLOR = LOOK.ink2;
const DISTRACTED_COLOR = "#9c4511";
/** The weekly trend's smooth line: the mean of this many days back from a week's last day (13 weeks), drawn once it has this many to stand on. */
const SMOOTH = { days: 91, least: 28, name: "13-week average" };
/** A run this many minutes long counts as lock-in: the first of the three marks the view counts runs from. */
const LOCKIN_MIN = 25;
/** Sections have no colour of their own: in a ring they take the charts' two plain ones by turns, and the shades tell them apart. */
const SECTION_COLORS = [LOOK.accent, LOOK.ink];
/** The answers to the lock-in overlay. */
const BACK_COLOR = LOOK.accent;
const ALLOW_COLOR = DISTRACTED_COLOR;

/** The tab and filters last used: kept while the app runs, never saved. */
const kept: { tab: StatsTab; query: StatsQuery } = { tab: "overview", query: { range: "7d" } };

/** Charts wait for the bundled font, or a fallback's glyphs would be drawn. */
let fontReady = false;
const font: Promise<unknown> = document.fonts.load(`16px "${LOOK.family}"`).then(
  () => (fontReady = true),
  () => (fontReady = true),
);

const mins = (seconds: number): number => seconds / 60;
const time = (seconds: number): string => amount(mins(seconds), "minutes");

// ---- the rows ----

/** The rows, read when the panel opens and again after changes, never two reads at once. */
function useStats(today: string): { data: StatsData | undefined; error: string } {
  const [data, setData] = useState<StatsData | undefined>(undefined);
  const [error, setError] = useState("");
  const again = useRef<() => void>(() => {});
  useEffect(() => {
    let alive = true;
    let reading = false;
    let wanted = false;
    let last = -Infinity;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async (): Promise<void> => {
      timer = undefined;
      reading = true;
      wanted = false;
      last = performance.now();
      try {
        const next = await store.getStats();
        if (!alive) return;
        setData(next);
        setError("");
      } catch (e) {
        console.error("Tilth: the stats could not be read.", e);
        if (alive) setError("Your stats could not be read. Your study is safe.");
      } finally {
        reading = false;
        if (alive && wanted) ask();
      }
    };
    const ask = (): void => {
      if (reading) wanted = true;
      else timer ??= setTimeout(() => void read(), Math.max(0, last + REREAD_MS - performance.now()));
    };
    again.current = ask;
    const offs = [store.onChange(ask)];
    store.onTick(ask).then(
      (stop) => (alive ? offs.push(stop) : stop()),
      (e: unknown) => console.error("Tilth: the stats cannot hear ticks.", e),
    );
    ask();
    return () => {
      alive = false;
      clearTimeout(timer);
      for (const off of offs) off();
    };
  }, []);
  // A new day: today, the ranges and the goal move on.
  useEffect(() => again.current(), [today]);
  return { data, error };
}

// ---- one chart ----

interface Table {
  /** The first column names its row. */
  head: readonly string[];
  rows: readonly (readonly string[])[];
}

type Save = (name: string, text: string) => void;

interface FigureProps {
  id: string;
  title: string;
  /** Lays the chart out in this many columns, and for a chart with a height in at most `fit` rows. A new function means a new chart. */
  build(cols: number, fit: number | undefined): Chart;
  table: Table;
  /** `what` is what the button saves, when that is more than this chart's title says. */
  csv?: { name: string; text(): string; what?: string };
  save: Save;
  layout?: MarkLayout;
  /** Said under the chart while nothing is picked: what stands out in it. */
  rest?: string;
  note?: string;
}

/** The tallest the view can be in this window, in CSS px: what the panel may take, less its head, filters and tabs. 0 until it is measured. */
const ViewRoom = createContext(0);
/** The line that reads a mark out, under every chart, in CSS px; and a chart's name with the space round it. */
const READ_PX = 28;
const HEAD_PX = 52;

/** The width a chart may take, in CSS px, the density it is drawn at, and how far down the view it starts. */
function useRoom<T extends HTMLElement>(): { ref: { current: T | null }; width: number; dpr: number; top: number } {
  const ref = useRef<T>(null);
  const [room, setRoom] = useState({ width: 0, dpr: window.devicePixelRatio || 1, top: 0 });
  // After every render: what stands above a chart may have changed its height without the chart's own box changing.
  useLayoutEffect(() => {
    const el = ref.current;
    const view = el?.closest(".stats-body");
    if (!el || !view) return;
    const top = Math.round(el.getBoundingClientRect().top - view.getBoundingClientRect().top + view.scrollTop);
    setRoom((r) => (r.top === top ? r : { ...r, top }));
  });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = (): void => {
      const { paddingLeft, paddingRight } = getComputedStyle(el);
      const next = { width: el.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight), dpr: window.devicePixelRatio || 1 };
      setRoom((r) => (r.width === next.width && r.dpr === next.dpr ? r : { ...r, ...next }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    // Zooming, or a move to another display, changes the density and may leave the width as it was.
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  return { ref, ...room };
}

/** A chart on its canvas, with its CSV button, the line that reads the picked mark out in words, and its numbers as a table for screen readers. */
function Figure(p: FigureProps) {
  const { ref, width, dpr, top } = useRoom<HTMLDivElement>();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(fontReady);
  const [picked, setPicked] = useState<number | undefined>(undefined);
  const cols = colsFor(width, dpr);
  // A chart with a height is kept whole in sight with its readout: under what stands above it when it starts on the first screen, else on a screen of its own.
  const room = useContext(ViewRoom);
  const least = (LOOK.plotMin + 4) * LOOK.cell.h;
  const fit = room > 0 ? Math.floor((room - (top + least + READ_PX <= room ? top : HEAD_PX) - READ_PX) / LOOK.cell.h) : undefined;
  const chart = useMemo(() => (width > 0 ? p.build(cols, fit) : undefined), [p.build, cols, fit, width > 0]);
  // A mark that is gone (a shorter range) is let go.
  const at = picked !== undefined && chart && picked < chart.marks.length ? picked : undefined;

  useEffect(() => {
    let alive = true;
    if (!ready) void font.then(() => alive && setReady(true));
    return () => {
      alive = false;
    };
  }, [ready]);
  useLayoutEffect(() => {
    if (ready && chart && canvas.current) drawChart(canvas.current, chart, dpr, at);
  }, [ready, chart, dpr, at]);

  const point = (e: PointerEvent): void => {
    if (!chart || !canvas.current) return;
    const box = canvas.current.getBoundingClientRect();
    const cell = cellAt(e.clientX - box.left, e.clientY - box.top, dpr);
    setPicked(hitAt(chart, cell.col, cell.row));
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    if (!chart || e.ctrlKey || e.altKey || e.metaKey) return;
    const next = stepMark(p.layout ?? "row", at, chart.marks.length, e.key);
    if (next === undefined) return;
    e.preventDefault();
    setPicked(next);
    // A chart taller than the panel scrolls to the mark, clear of the readout that stays at the bottom.
    const hit = chart.hits.find((h) => h.index === next);
    const body = canvas.current?.closest(".stats-body");
    if (!hit || !body || !canvas.current) return;
    const view = body.getBoundingClientRect();
    const top = canvas.current.getBoundingClientRect().top + hit.row * LOOK.cell.h;
    const bottom = top + Math.min(hit.h, 12) * LOOK.cell.h;
    if (top < view.top + 8) body.scrollTop += top - view.top - 8;
    else if (bottom > view.bottom - 48) body.scrollTop += bottom - view.bottom + 48;
  };

  const table = useMemo(() => <DataTable title={p.title} table={p.table} />, [p.title, p.table]);
  const csv = p.csv;
  const hasMarks = chart !== undefined && chart.marks.length > 0;
  return (
    <section class="chart" aria-labelledby={`chart-${p.id}`}>
      <header class="chart-head">
        <h3 id={`chart-${p.id}`}>{p.title}</h3>
        {csv && (
          <button type="button" class="btn small" aria-label={`Save ${csv.what ?? p.title} as CSV`} title="Save as CSV" onClick={() => p.save(csv.name, csv.text())}>
            CSV
          </button>
        )}
      </header>
      {p.note && <p class="chart-note">{p.note}</p>}
      <div
        ref={ref}
        class="chart-box"
        role="group"
        aria-label={`${p.title}, chart. The arrow keys read it out.`}
        tabIndex={hasMarks ? 0 : undefined}
        onKeyDown={onKeyDown}
        onBlur={() => setPicked(undefined)}
      >
        <canvas ref={canvas} class="chart-canvas" aria-hidden="true" onPointerMove={point} onPointerDown={point} onPointerLeave={() => setPicked(undefined)} />
      </div>
      <p class={at === undefined ? "chart-read" : "chart-read on"} aria-live="polite">
        {at !== undefined ? chart?.marks[at] : (p.rest ?? "")}
      </p>
      {table}
    </section>
  );
}

function DataTable({ title, table }: { title: string; table: Table }) {
  return (
    <div class="unseen">
      <table>
        <caption>{title}</caption>
        <thead>
          <tr>
            {table.head.map((h, i) => (
              <th key={i} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, r) => (
            <tr key={r}>
              {row.map((cell, i) =>
                i === 0 ? (
                  <th key={i} scope="row">
                    {cell}
                  </th>
                ) : (
                  <td key={i}>{cell}</td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface Fact {
  label: string;
  value: string;
  note?: string;
}

/** A few numbers in words above a view's charts. */
function Facts({ facts }: { facts: readonly Fact[] }) {
  return (
    <dl class="stat-facts">
      {facts.map((f) => (
        <div key={f.label}>
          <dt>{f.label}</dt>
          <dd>
            {f.value}
            {f.note && <span class="fact-note"> {f.note}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const Empty = ({ children }: { children: ComponentChildren }) => <p class="stats-empty">{children}</p>;
const NOTHING = <Empty>{LOOK.empty}</Empty>;

// ---- the views ----

interface ViewProps {
  data: StatsData;
  query: StatsQuery;
  range: StatsRange;
  save: Save;
}

/** A chart's CSV: its name for the range or the day, and its text, made only when it is asked for. */
const csvOf = (chart: CsvChart, when: StatsRange | string, text: () => string): { name: string; text(): string } => ({ name: csvName(chart, when), text });

/** What the first tiles of the Overview are headed: the range they count. */
const RANGE_TITLES: Readonly<Record<StatsQuery["range"], string>> = { today: "Today", "7d": "The last 7 days", "30d": "The last 30 days", term: "This term", all: "All time", custom: "The days picked" };

/** A tile's table: the measures in words. */
const tileTable = (tiles: readonly Tile[]): Table => ({ head: ["Measure", "Value", "Note"], rows: tiles.map((t) => [t.label, t.value, t.note ?? ""]) });

function OverviewView({ data, query, range, save }: ViewProps) {
  const v = overview(data, query, range);
  if (v.empty) return NOTHING;
  const { today, streak } = v;
  // What the range and the filters give, then what stands whatever is picked.
  const picked: Tile[] = [
    { label: "Focused time", value: time(v.totalS) },
    { label: "Sessions", value: String(v.sessions) },
    { label: "Average session", value: v.averageS === null ? "None" : time(v.averageS) },
    { label: "Focus", value: v.ratio === null ? "None" : amount(v.ratio * 100, "percent"), note: "of session time", meter: v.ratio === null ? undefined : { value: v.ratio, of: 1 } },
  ];
  const now: Tile[] = [
    {
      label: "Today",
      value: time(today.focusedS),
      note: today.goalS <= 0 ? "Rest day" : `of ${time(today.goalS)}${today.streakDay ? ", met" : ""}`,
      meter: today.goalS > 0 ? { value: today.focusedS, of: today.goalS, color: today.streakDay ? LOOK.goal : undefined } : undefined,
    },
    { label: "Streak", value: countText(streak.current, "day"), note: `Best ${countText(streak.best, "day")}` },
  ];
  return (
    <>
      <Figure
        id="overview"
        title={RANGE_TITLES[query.range]}
        build={(cols) => evenTiles(cols, picked)}
        table={tileTable(picked)}
        csv={{ ...csvOf("overview", range, () => overviewCsv(v)), what: "Overview" }}
        save={save}
      />
      <Figure
        id="now"
        title="Goal and streak"
        build={(cols) => evenTiles(cols, now)}
        table={tileTable(now)}
        save={save}
        rest={isFiltered(query) || query.range !== "today" ? "These count everything, whatever is picked above." : undefined}
      />
    </>
  );
}

function SubjectsView({ data, query, range, save }: ViewProps) {
  const v = bySubject(data, query, range);
  if (v.empty) return NOTHING;
  const { topSubject, topSection } = v;
  const percent = (share: number): string => amount(share * 100, "percent");
  const table: Table = { head: ["Subject", "Section", "Time", "Share"], rows: v.subjects.map((s) => [s.label, s.section, time(s.focusedS), percent(s.share)]) };
  const inSections = v.sections.length > 1 || (topSection !== null && topSection.id !== "");
  const sectionTable: Table = { head: ["Section", "Time", "Share"], rows: v.sections.map((s) => [s.label, time(s.focusedS), percent(s.share)]) };
  // More subjects than a ring can name: it shows the sections instead, a few parts of the whole, and the bars above keep every subject.
  const ringOfSections = v.subjects.length > LOOK.slices && v.sections.length > 1;
  return (
    <>
      <Figure
        id="subjects"
        title="Time by subject"
        build={(cols) => barChart({ cols, unit: "minutes", bars: v.subjects.map((s) => ({ label: s.label, value: mins(s.focusedS), color: paperColor(s.color), note: `${percent(s.share)} of the time` })) })}
        table={table}
        csv={csvOf("time-by-subject", range, () => subjectsCsv(v))}
        save={save}
        rest={topSubject ? `Most studied: ${isolate(topSubject.label)}, ${time(topSubject.focusedS)}.` : undefined}
      />
      {ringOfSections ? (
        <Figure
          id="share"
          title="Share of the time by section"
          build={(cols) => donutChart({ cols, unit: "minutes", center: "in all", slices: v.sections.map((s, i) => ({ label: s.label, value: mins(s.focusedS), color: SECTION_COLORS[i % SECTION_COLORS.length] })) })}
          table={sectionTable}
          csv={csvOf("time-by-section", range, () => sectionsCsv(v))}
          save={save}
          rest={topSection ? `Most studied: ${isolate(topSection.label)}, ${time(topSection.focusedS)}.` : undefined}
        />
      ) : (
        <Figure
          id="share"
          title="Share of the time"
          build={(cols) => donutChart({ cols, unit: "minutes", center: "in all", slices: v.subjects.map((s) => ({ label: s.label, value: mins(s.focusedS), color: paperColor(s.color) })) })}
          table={table}
          csv={csvOf("time-by-subject", range, () => subjectsCsv(v))}
          save={save}
        />
      )}
      {inSections && !ringOfSections && (
        <Figure
          id="sections"
          title="Time by section"
          build={(cols) => barChart({ cols, unit: "minutes", bars: v.sections.map((s) => ({ label: s.label, value: mins(s.focusedS), note: `${percent(s.share)} of the time` })) })}
          table={sectionTable}
          csv={csvOf("time-by-section", range, () => sectionsCsv(v))}
          save={save}
          rest={topSection ? `Most studied: ${isolate(topSection.label)}, ${time(topSection.focusedS)}.` : undefined}
        />
      )}
    </>
  );
}

function TrendView({ data, query, range, save }: ViewProps) {
  const v = trend(data, query, range);
  if (v.empty) return NOTHING;
  const daily = v.unit === "day";
  const axis = timeAxis(v.points, v.unit);
  const points = v.points.map((p, i) => ({ label: bucketText(p, v.unit), ...axis[i] }));
  const focused = v.points.map((p) => mins(p.focusedS));
  // A day's column stands out once the day reached its goal.
  const met = v.points.map((p) => p.goalS !== null && p.goalS > 0 && p.focusedS >= p.goalS);
  const goals = v.points.map((p) => (p.goalS === null ? null : mins(p.goalS)));
  const hasGoal = goals.some((g) => g !== null && g > 0);
  const top = v.days.reduce((a, d) => (d.focusedS > a.focusedS ? d : a));
  const known = (n: number | null): string => (n === null ? "" : time(n));
  // Week by week the line is smoothed over 13 weeks, from the days themselves: single weeks jump about too much to show a direction.
  const dayAt = new Map(v.days.map((d, i) => [d.date, i]));
  const smooth = daily
    ? []
    : trailingMean(
        v.days.map((d) => mins(d.focusedS)),
        v.points.map((p) => dayAt.get(p.to) ?? -1),
        SMOOTH.days,
        SMOOTH.least,
      );
  // The calendar as weeks down and weekdays across, so its table stays short enough to walk through.
  const weeks = new Map<string, string[]>();
  for (const d of v.days) {
    const monday = mondayOf(d.date);
    const row = weeks.get(monday) ?? [];
    weeks.set(monday, row);
    const i = Math.round((Date.parse(d.date) - Date.parse(monday)) / 86_400_000);
    row[i] = time(d.focusedS);
  }
  return (
    <>
      <Figure
        id="trend"
        title={daily ? "Focused time each day" : "Focused time a day, week by week"}
        build={(cols, fit) =>
          lineChart({
            cols,
            fit,
            unit: "minutes",
            points,
            // The same three in both: the measure itself stands quiet, its smoothed line leads in ink, and the goal is the dashed straw line.
            series: daily
              ? [
                  { name: "focused", as: "columns", values: focused, lit: met, litName: "goal met" },
                  { name: "7-day average", color: LOOK.ink, values: v.points.map((p) => (p.average === null ? null : mins(p.average))) },
                ]
              : [
                  { name: "week's average", as: "ground", values: focused },
                  { name: SMOOTH.name, color: LOOK.ink, values: smooth },
                ],
            goal: hasGoal ? { name: daily ? "goal" : "goal a day", values: goals } : undefined,
          })
        }
        table={
          daily
            ? { head: ["Day", "Focused", "7-day average", "Goal"], rows: v.points.map((p) => [dayWords(p.from), time(p.focusedS), known(p.average), known(p.goalS)]) }
            : {
                head: ["Week", "Focused a day", "13-week average a day", "Goal a day"],
                rows: v.points.map((p, i) => [spanText(p.from, p.to), time(p.focusedS), smooth[i] === null ? "" : amount(smooth[i] ?? 0, "minutes"), known(p.goalS)]),
              }
        }
        csv={csvOf("trend", range, () => trendCsv(v))}
        save={save}
        rest={isFiltered(query) ? "The goal is for the whole day, so it is hidden while a filter is on." : daily ? undefined : "Each week's average a day, and the line through the 13 weeks up to it."}
      />
      <Figure
        id="calendar"
        title="Calendar"
        layout="weeks"
        build={(cols) => calendarHeatmap({ cols, unit: "minutes", days: v.days.map((d) => ({ date: d.date, label: dayWords(d.date), value: mins(d.focusedS) })) })}
        table={{ head: ["Week of", ...WEEKDAYS.map((d) => d.long)], rows: [...weeks].map(([monday, row]) => [dayText(monday), ...WEEKDAYS.map((_, i) => row[i] ?? "")]) }}
        csv={csvOf("calendar", range, () => calendarCsv(v))}
        save={save}
        rest={`Most in a day: ${time(top.focusedS)}, ${dayWords(top.date)}.`}
      />
    </>
  );
}

function LockinView({ data, query, range, save }: ViewProps) {
  const v = lockin(data, query, range);
  if (v.empty) return NOTHING;
  return (
    <>
      <Facts
        facts={[
          ...(v.longest ? [{ label: "Longest unbroken run", value: time(v.longest.seconds), note: `${isolate(v.longest.subject)}, ${dayText(v.longest.day)}` }] : []),
          { label: "25 min or more", value: countText(v.over25, "run"), note: `of ${v.runs}` },
          { label: "60 min or more", value: countText(v.over60, "run") },
          { label: "90 min or more", value: countText(v.over90, "run") },
        ]}
      />
      <Figure
        id="runs"
        title="How long your runs last"
        build={(cols, fit) =>
          histogram({
            cols,
            fit,
            unit: "count",
            noun: ["run", "runs"],
            from: RUN_BINS.findIndex((b) => b.min >= LOCKIN_MIN),
            bins: v.bins.map((b) => ({ label: `${b.label} min`, tick: b.label.replace(" to ", "-").replace(" or more", "+").replace("Under ", "<"), value: b.count })),
          })
        }
        table={{ head: ["Minutes", "Runs"], rows: v.bins.map((b) => [b.label, String(b.count)]) }}
        csv={csvOf("run-lengths", range, () => runsCsv(v))}
        save={save}
        rest={`Minutes without a break, and how many runs lasted that long. Runs of ${LOCKIN_MIN} minutes or more are solid.`}
      />
    </>
  );
}

function BlockedView({ data, query, range, save }: ViewProps) {
  const v = blocked(data, query, range);
  if (v.empty) return NOTHING;
  const axis = timeAxis(v.byDay, v.unit);
  const answered = v.reclaimedS > 0 || v.givenAwayS > 0;
  return (
    <>
      <Facts
        facts={[
          { label: "Blocked attempts", value: String(v.attempts) },
          { label: "Most blocked", value: v.top.map((r) => isolate(r.label)).join(", ") },
        ]}
      />
      <Figure
        id="rules"
        title="Attempts by app or site"
        build={(cols) =>
          stackedBarChart({
            cols,
            unit: "count",
            points: v.byRule.map((r) => ({ label: r.label })),
            series: [
              { name: "Back to work", color: BACK_COLOR, values: v.byRule.map((r) => r.back) },
              { name: "Allow 5 min", color: ALLOW_COLOR, values: v.byRule.map((r) => r.allow5) },
              { name: "No answer", color: LOOK.ink3, values: v.byRule.map((r) => r.ignored) },
            ],
          })
        }
        table={{ head: ["App or site", "Attempts", "Back to work", "Allow 5 min", "No answer"], rows: v.byRule.map((r) => [r.label, r.attempts, r.back, r.allow5, r.ignored].map(String)) }}
        csv={csvOf("blocked-by-rule", range, () => blockedRulesCsv(v))}
        save={save}
      />
      <Figure
        id="blocked-days"
        title={v.unit === "day" ? "Attempts each day" : "Attempts each week"}
        build={(cols, fit) =>
          barChart({ cols, fit, unit: "count", direction: "columns", height: 8, color: ALLOW_COLOR, bars: v.byDay.map((d, i) => ({ label: bucketText(d, v.unit), ...axis[i], value: d.attempts })) })
        }
        table={{ head: [v.unit === "day" ? "Day" : "Week", "Attempts"], rows: v.byDay.map((d) => [bucketText(d, v.unit), String(d.attempts)]) }}
        csv={csvOf("blocked-by-day", range, () => blockedDaysCsv(v))}
        save={save}
      />
      {answered ? (
        <Figure
          id="after"
          title="The 5 minutes after your answer"
          build={(cols) =>
            barChart({
              cols,
              unit: "minutes",
              bars: [
                { label: "Reclaimed", value: mins(v.reclaimedS), color: BACK_COLOR, note: `Focused time after ${countText(v.back, "Back to work", "Back to work")}` },
                { label: "Given away", value: mins(v.givenAwayS), color: ALLOW_COLOR, note: `Time not focused after ${countText(v.allow5, "Allow 5 min", "Allow 5 min")}` },
              ],
            })
          }
          table={{
            head: ["Answer", "Presses", "Measure", "Time"],
            rows: [
              ["Back to work", String(v.back), "Reclaimed", time(v.reclaimedS)],
              ["Allow 5 min", String(v.allow5), "Given away", time(v.givenAwayS)],
            ],
          }}
          csv={csvOf("after-blocked", range, () => afterBlockedCsv(v))}
          save={save}
          rest="Reclaimed is focused time after Back to work. Given away is time not focused after Allow 5 min."
        />
      ) : null}
    </>
  );
}

/** A weekday by hour grid as a table: a row a weekday, a column an hour. */
const hoursTable = (grid: readonly (readonly number[])[]): Table => ({
  head: ["Weekday", ...grid[0].map((_, h) => hourText(h))],
  rows: grid.map((row, d) => [WEEKDAYS[d].long, ...row.map((s) => (s > 0 ? time(s) : "0"))]),
});

function RhythmView({ data, query, range, save }: ViewProps) {
  const v = rhythm(data, query, range);
  if (v.empty) return NOTHING;
  return (
    <>
      <Facts facts={v.best.map((b, i) => ({ label: ["Best hour", "Second", "Third"][i], value: b.label, note: time(b.focusedS) }))} />
      <Figure
        id="rhythm"
        title="Focused time by weekday and hour"
        layout="hours"
        build={(cols) => hourHeatmap({ cols, unit: "minutes", values: v.grid.map((row) => row.map(mins)) })}
        table={hoursTable(v.grid)}
        csv={csvOf("rhythm", range, () => rhythmCsv(v))}
        save={save}
      />
    </>
  );
}

function DistractionView({ data, query, range, save }: ViewProps) {
  const v = distraction(data, query, range);
  if (v.empty) return <Empty>No idle or distracted time in this range.</Empty>;
  const shown = v.sessions.slice(-SESSIONS_SHOWN);
  const name = (s: (typeof shown)[number]): string => `${dayWords(s.day)} ${clockText(s.startedAt)}, ${isolate(s.subject)}`;
  const severalYears = shown.length > 0 && shown[0].day.slice(0, 4) !== shown[shown.length - 1].day.slice(0, 4);
  return (
    <>
      <Facts
        facts={[
          { label: "Idle", value: time(v.idleS) },
          { label: "Distracted", value: time(v.distractedS) },
          // The weekday in short, so the three stand on one line beside the two totals.
          ...v.worst.map((w, i) => ({ label: ["Worst hour", "Second", "Third"][i], value: `${WEEKDAYS[w.weekday - 1].short} ${hourText(w.hour)}`, note: time(w.lostS) })),
        ]}
      />
      <Figure
        id="lost-sessions"
        title="Idle and distracted time each session"
        note={v.sessions.length > shown.length ? `The latest ${shown.length} of ${v.sessions.length} sessions that lost time. The CSV has them all.` : undefined}
        build={(cols, fit) =>
          stackedBarChart({
            cols,
            fit,
            unit: "minutes",
            direction: "columns",
            height: 10,
            // A day's sessions stand between two marks on the ground line, named once by the day's number; the months run on the line below.
            points: shown.map((s, i) => {
              const [number, month, year] = dayText(s.day).split(" ");
              const before = i > 0 ? shown[i - 1].day : "";
              const major = before.slice(0, 7) === s.day.slice(0, 7) ? undefined : severalYears ? `${month} ${year}` : month;
              return { label: name(s), group: s.day, tick: number, major };
            }),
            series: [
              { name: "Distracted", color: DISTRACTED_COLOR, values: shown.map((s) => mins(s.distractedS)) },
              { name: "Idle", color: IDLE_COLOR, values: shown.map((s) => mins(s.idleS)) },
            ],
          })
        }
        table={{ head: ["Session", "Focused", "Idle", "Distracted"], rows: shown.map((s) => [name(s), time(s.focusedS), time(s.idleS), time(s.distractedS)]) }}
        csv={csvOf("lost-by-session", range, () => lostSessionsCsv(v))}
        save={save}
      />
      <Figure
        id="lost-hours"
        title="Lost time by weekday and hour"
        layout="hours"
        build={(cols) => hourHeatmap({ cols, unit: "minutes", color: DISTRACTED_COLOR, values: v.grid.map((row) => row.map(mins)) })}
        table={hoursTable(v.grid)}
        csv={csvOf("lost-by-hour", range, () => lostHoursCsv(v))}
        save={save}
      />
    </>
  );
}

/** What total hours bring, as a list: a name, and "here" or the hours it comes at. */
function Unlocks({ id, title, items, onSave }: { id: string; title: string; items: { name: string; here: boolean; note: string }[]; onSave: () => void }) {
  return (
    <section class="chart" aria-labelledby={`chart-${id}`}>
      <header class="chart-head">
        <h3 id={`chart-${id}`}>{title}</h3>
        <button type="button" class="btn small" aria-label={`Save ${title} as CSV`} title="Save as CSV" onClick={onSave}>
          CSV
        </button>
      </header>
      <ul class="stat-unlocks">
        {items.map((x) => (
          <li key={x.name} class={x.here ? "here" : undefined}>
            <span aria-hidden="true">{x.here ? "\u25cf" : "\u25cb"}</span>
            {x.name}
            <span class="fact-note">{x.note}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function GardenView({ garden, save }: { garden: Garden; save: Save }) {
  const v = gardenStats(garden);
  const day = garden.today.date;
  const length = (n: number): string => amount(n, "count");
  // As it reads, so "1 unit" for a height that rounds to 1.
  const unitText = (n: number): string => `${length(n)} ${length(n) === "1" ? "unit" : "units"}`;
  const found = v.species.reduce((n, s) => n + s.found, 0);
  const branches = v.branches.filter((b) => b.length > 0);
  return (
    <>
      <p class="chart-note">Your garden as it stands now. The filters do not change it.</p>
      <Facts
        facts={[
          { label: "Tree height", value: unitText(v.treeHeight) },
          { label: "Growth points", value: String(v.points) },
          { label: "Plants", value: String(v.plants) },
          { label: "Species found", value: `${found} of ${v.species.reduce((n, s) => n + s.total, 0)}` },
        ]}
      />
      {branches.length === 0 ? (
        <Empty>No branches yet. A subject's branch starts after 10 focused minutes.</Empty>
      ) : (
        <Figure
          id="branches"
          title="Branch length by subject"
          build={(cols) => barChart({ cols, unit: "count", bars: v.branches.map((b) => ({ label: b.label, value: Math.round(b.length * 10) / 10, color: paperColor(b.color), note: countText(b.limbs, "limb") })) })}
          table={{ head: ["Subject", "Length in units", "Limbs"], rows: v.branches.map((b) => [b.label, length(b.length), String(b.limbs)]) }}
          csv={csvOf("branches", day, () => branchesCsv(v))}
          save={save}
          rest="A branch, its side branches and their twigs, laid end to end."
        />
      )}
      {found === 0 ? (
        <Empty>No species found yet.</Empty>
      ) : (
        <Figure
          id="species"
          title="Species found by rarity"
          build={(cols) => barChart({ cols, unit: "count", bars: v.species.map((s) => ({ label: rarityTitle(s.rarity), value: s.found, of: s.total })) })}
          table={{ head: ["Rarity", "Found", "Species"], rows: v.species.map((s) => [rarityTitle(s.rarity), String(s.found), String(s.total)]) }}
          csv={csvOf("species", day, () => speciesCsv(v))}
          save={save}
        />
      )}
      <Unlocks
        id="animals"
        title="Animals"
        items={v.animals.map((a) => ({ name: a.name, here: a.unlocked, note: a.unlocked ? "here" : `at ${a.hours}h` }))}
        onSave={() => save(csvName("animals", day), animalsCsv(v))}
      />
      <Unlocks
        id="decorations"
        title="Decorations"
        items={v.decorGroups.map((d) => ({ name: d.name, here: d.here > 0, note: decorGroupText(d) }))}
        onSave={() => save(csvName("decorations", day), decorationsCsv(v))}
      />
    </>
  );
}

function RecordsView({ data, query, save }: { data: StatsData; query: StatsQuery; save: Save }) {
  const v = records(data, query);
  if (v.empty) return <Empty>No records yet.</Empty>;
  const { longestSession: session, bestDay, bestWeek, longestStreak: streak } = v;
  const tiles: Tile[] = [
    { label: "Longest session", value: session ? time(session.focusedS) : "None", note: session ? `${dayText(session.day)}, ${session.subject}` : undefined },
    { label: "Best day", value: bestDay ? time(bestDay.focusedS) : "None", note: bestDay ? dayWords(bestDay.date) : undefined },
    { label: "Best week", value: bestWeek ? time(bestWeek.focusedS) : "None", note: bestWeek ? spanText(bestWeek.from, bestWeek.to) : undefined },
    { label: "Longest streak", value: streak ? countText(streak.days, "day") : "None", note: streak ? spanText(streak.from, streak.to) : undefined },
  ];
  return (
    <Figure
      id="records"
      title="Records"
      note={isFiltered(query) ? "All time, for what is picked above. The streak counts everything." : "All time, whatever range is picked."}
      build={(cols) => evenTiles(cols, tiles)}
      table={tileTable(tiles)}
      csv={csvOf("records", data.today, () => recordsCsv(v))}
      save={save}
    />
  );
}

const VIEWS: Readonly<Record<Exclude<StatsTab, "garden" | "records">, (p: ViewProps) => ComponentChildren>> = {
  overview: OverviewView,
  subjects: SubjectsView,
  trend: TrendView,
  lockin: LockinView,
  blocked: BlockedView,
  rhythm: RhythmView,
  distraction: DistractionView,
};

// ---- the filters ----

type DateFieldProps = { label: string; value: string } & Pick<InputHTMLAttributes<HTMLInputElement>, "max" | "aria-invalid" | "onInput" | "onBlur" | "onKeyDown" | "onPointerDown">;

/** A date field that says when it holds no date: WebKitGTK shows today's date in an empty one, only a little dimmer. */
function DateField({ label, value, ...rest }: DateFieldProps) {
  return (
    <label class="date">
      {label}
      <span class={value === "" ? "date-box unset" : "date-box"}>
        <input class="field" type="date" value={value} {...rest} />
      </span>
    </label>
  );
}

/** The range, beside the panel's name: the one filter every visit uses. */
function Ranges({ query, shown, change }: { query: StatsQuery; shown: StatsRange | null; change(next: StatsQuery): void }) {
  const pickRange = (range: StatsQuery["range"]): void => {
    const next: StatsQuery = { ...query, range };
    // Custom starts from the days that were showing.
    if (range === "custom" && !query.from && !query.to && shown) Object.assign(next, shown);
    change(next);
  };
  return (
    <fieldset class="ranges">
      <legend class="unseen">Range</legend>
      {STATS_RANGES.map((r) => (
        <label key={r.id} class={query.range === r.id ? "range on" : "range"}>
          <input class="unseen" type="radio" name="stats-range" value={r.id} checked={query.range === r.id} onChange={() => pickRange(r.id)} />
          {r.label}
        </label>
      ))}
    </fieldset>
  );
}

/** The range's own dates where it has any to set, what narrows the rows, and the days counted, in words. */
function Filters(p: { data: StatsData; query: StatsQuery; days: string; term: string; change(next: StatsQuery): void }) {
  const { data, query } = p;
  const choices = filterChoices(data, query);
  const [termDraft, setTermDraft] = useState<string | null>(null);
  const [error, setError] = useState("");
  const selects = useRef<HTMLDivElement>(null);
  const edit = useRef(termOpened(p.term));
  const settleTerm = (field: HTMLInputElement): void => {
    const done = termSettle(edit.current, field.value, p.term, data.today, field.validity.badInput);
    edit.current = done.edit;
    setError(done.step === "refuse" ? "Pick a date up to today." : "");
    if (done.step === "back") setTermDraft(null);
    if (done.save === undefined) return;
    store.setSetting(TERM_KEY, done.save).then(
      // The garden brings the saved date back; a plain setting does not make it read again on its own.
      () => store.notify(),
      (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
    );
  };
  // The typed date stands until the garden has it.
  useEffect(() => setTermDraft((draft) => (draft === p.term ? null : draft)), [p.term]);
  return (
    <div class="filters" role="group" aria-label="Filters">
      {query.range === "term" && (
        <div class="filter-row">
          <DateField
            label="Term started"
            value={termDraft ?? p.term}
            max={data.today}
            aria-invalid={error !== ""}
            onPointerDown={() => (edit.current = termOpened(p.term))}
            onKeyDown={(e) => {
              if (e.key === "Enter") settleTerm(e.currentTarget);
              else if (e.key !== "Tab" && e.key !== "Escape") edit.current = termTyped(edit.current);
            }}
            onInput={(e) => {
              setTermDraft(e.currentTarget.value);
              setError("");
              if (!edit.current.typing) settleTerm(e.currentTarget);
            }}
            onBlur={(e) => {
              if (termDraft !== null) settleTerm(e.currentTarget);
              edit.current = { ...edit.current, typing: false };
            }}
          />
          {error && (
            <span class="filter-error" role="alert">
              {error}
            </span>
          )}
        </div>
      )}
      {query.range === "custom" && (
        <div class="filter-row">
          <DateField label="From" value={query.from ?? ""} max={data.today} onInput={(e) => p.change({ ...query, from: e.currentTarget.value })} />
          <DateField label="To" value={query.to ?? ""} max={data.today} onInput={(e) => p.change({ ...query, to: e.currentTarget.value })} />
        </div>
      )}
      <div class="filter-row selects" ref={selects}>
        {choices.sections.length > 0 && (
          <select
            class="field"
            aria-label="Section"
            value={query.sectionId ?? "all"}
            onChange={(e) => p.change(pickSection(data, query, e.currentTarget.value === "all" ? null : e.currentTarget.value))}
          >
            <option value="all">All sections</option>
            {choices.sections.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        )}
        <select
          class="field"
          aria-label="Subject"
          value={query.subjectId ?? "all"}
          onChange={(e) => p.change({ ...query, subjectId: e.currentTarget.value === "all" ? null : e.currentTarget.value })}
        >
          <option value="all">All subjects</option>
          {choices.subjects.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
        <select
          class="field"
          aria-label="Source"
          value={query.source ?? "all"}
          onChange={(e) => {
            const source = e.currentTarget.value;
            p.change({ ...query, source: source === "manual" || source === "auto" ? source : null });
          }}
        >
          <option value="all">All sources</option>
          <option value="manual">Started by you</option>
          <option value="auto">Detected</option>
        </select>
        {isFiltered(query) && (
          <button
            type="button"
            class="btn small quiet"
            onClick={() => {
              p.change({ ...query, sectionId: null, subjectId: null, source: null });
              // The button goes with what it cleared: focus stays in the row.
              selects.current?.querySelector("select")?.focus();
            }}
          >
            Clear
          </button>
        )}
        {/* The days the range comes to, for the views that count by it. */}
        {p.days && <p class="range-days">{p.days}</p>}
      </div>
    </div>
  );
}

// ---- the panel ----

export function StatsPanel({ garden, onClose }: { garden: Garden; onClose(): void }) {
  const { data, error } = useStats(garden.today.date);
  const [tab, setTabState] = useState<StatsTab>(kept.tab);
  const [picked, setPicked] = useState<StatsQuery>(kept.query);
  const [saved, setSaved] = useState<{ text: string; failed: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const tabs = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0);
  const term = garden.settings[TERM_KEY] ?? "";

  // The tallest the view can be: the panel's own limit, less what stands above the view. Charts with a height fit themselves to it.
  useLayoutEffect(() => {
    const view = body.current;
    const panel = view?.closest<HTMLElement>(".stats-panel");
    if (!view || !panel) return;
    const measure = (): void => {
      const style = getComputedStyle(panel);
      const most = parseFloat(style.maxHeight);
      if (!Number.isFinite(most)) return;
      const next = Math.max(0, Math.floor(most - (view.getBoundingClientRect().top - panel.getBoundingClientRect().top) - parseFloat(style.borderBottomWidth)));
      setRoom((r) => (r === next ? r : next));
    };
    measure();
    // The panel may stay as tall as it may be while a row of filters comes or goes: then the view is what changes.
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    observer.observe(view);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  const setTab = (next: StatsTab): void => {
    kept.tab = next;
    setTabState(next);
    setSaved(null);
    if (body.current) body.current.scrollTop = 0;
  };
  const change = (next: StatsQuery): void => {
    kept.query = next;
    setPicked(next);
  };
  // A section or subject merged away or deleted since it was picked is let go, and so is a subject moved out of the section picked.
  const query = useMemo(() => (data ? keepOffered(picked, (q) => filterChoices(data, q)) : picked), [data, picked]);
  const range = useMemo(() => (data && !halfTyped(query) ? resolveRange(data, query, term) : null), [data, query, term]);

  const run = useCallback(async (write: () => Promise<string>) => {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setSaved(null);
    try {
      setSaved({ text: savedText(await write()), failed: false });
    } catch (e) {
      setSaved({ text: e instanceof Error ? e.message : String(e), failed: true });
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }, []);
  const save = useCallback<Save>((name, text) => void run(() => store.saveCsv(name, text)), [run]);

  const viewed = tab === "garden" ? garden : null;
  const view = useMemo(() => {
    if (tab === "garden") return viewed && <GardenView garden={viewed} save={save} />;
    if (!data) return null;
    if (data.sessions.length === 0) return <Empty>Nothing to show yet. Sessions of 10 focused minutes or more show up here.</Empty>;
    if (tab === "records") return <RecordsView data={data} query={query} save={save} />;
    if (!range) return <Empty>{rangeAsk(query, data.today)}</Empty>;
    const View = VIEWS[tab];
    return <View key={tab} data={data} query={query} range={range} save={save} />;
  }, [tab, viewed, data, query, range, save]);

  const onTabKey = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const next = stepTab(
      STATS_TABS.findIndex((t) => t.id === tab),
      STATS_TABS.length,
      e.key,
    );
    if (next === undefined) return;
    e.preventDefault();
    setTab(STATS_TABS[next].id);
    tabs.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };

  return (
    <Card
      label="Stats"
      class="stats-panel"
      rail="stats"
      ownKeys
      onClose={onClose}
      title={
        <div class="stats-title">
          <h2 class="panel-title">Stats</h2>
          {data && <Ranges query={query} shown={range} change={change} />}
          <button type="button" class="btn small" aria-disabled={saving} onClick={() => void run(() => store.exportJson())}>
            Export everything (JSON)
          </button>
        </div>
      }
    >
      {/* Garden and Records do not count by the range, so its days are not said over them. */}
      {data && <Filters data={data} query={query} days={range && tab !== "garden" && tab !== "records" ? spanText(range.from, range.to) : ""} term={term} change={change} />}
      <div ref={tabs} class="tabs" role="tablist" aria-label="Views" onKeyDown={onTabKey}>
        {STATS_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`stats-tab-${t.id}`}
            class={t.id === tab ? "tab on" : "tab"}
            aria-selected={t.id === tab}
            aria-controls="stats-view"
            tabIndex={t.id === tab ? 0 : -1}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div ref={body} class="stats-body" id="stats-view" role="tabpanel" aria-labelledby={`stats-tab-${tab}`} tabIndex={0}>
        {error && (
          <p class="panel-error" role="alert">
            {error}
          </p>
        )}
        <ViewRoom.Provider value={room}>{view}</ViewRoom.Provider>
      </div>
      <div class="stats-foot" role="status">
        {saved && !saved.failed && <p class="stats-saved">{saved.text}</p>}
        {saved?.failed && <p class="panel-error">{saved.text}</p>}
      </div>
    </Card>
  );
}
