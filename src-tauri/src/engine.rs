//! The open session's tracker state and the rules for applying samples to it (CLAUDE.md 2.7
//! "How P5 detects"). Pure: no I/O, no clock; `db.rs` persists what it says. Its TypeScript twin
//! is `src/state/engine-rules.ts`.
//!
//! Rules `[DEFAULT, 2026-12-21]`, all times in Unix ms:
//! - A sample covers `d` ms: the time since the session's previous sample, at most 10 s
//!   (`SAMPLE_CAP_MS`). The first sample of a session covers 0. A gap over 30 s
//!   (`SLEEP_GAP_MS`) covers 0 and ends the current run ('sleep'). A clock set back covers 0.
//!   Every sample becomes the new "previous sample", whatever it covered.
//! - The runs say when a sleep was, for the stats (CLAUDE.md 2.10 "Distraction"). With no run
//!   open when it began, a run of no length, ended 'sleep', stands at the sample before it. When
//!   the sample after it is not focused, one more of no length stands at that sample, ended by
//!   its class, so what follows is not taken for sleep. A run of no length holds no focus, so it
//!   changes no credit, bonus or longest run.
//! - A manual session: STUDY and NEUTRAL time is focused (extends the open run, or starts one);
//!   IDLE time is idle and ends the run ('idle'); DISTRACT time is distracted and ends the run
//!   ('distract').
//! - An auto session: STUDY time is focused (run) and moves its last study time to the sample's;
//!   IDLE time is idle ('idle'), DISTRACT time distracted ('distract'); NEUTRAL time counts
//!   nowhere and ends the run ('neutral'). Its idle and distracted time are kept as they stood
//!   at its last STUDY sample, since the session ends there (`kept_idle_ms`).
//! - A run lies on the session's focus axis: it starts at `axis_ms` (the focused time before
//!   it) and holds `focus_ms`. On the wall clock it starts at `at - d` of the sample that
//!   started it and ends at `started_at + focus_ms`, so a run's length is its focused time even
//!   where a sample was capped, and runs never overlap.
//! - Crediting (`run_bonus`): minute `m` of a session ends at focused ms `60000 m`; it gets the
//!   run bonus when the run holding that ms has more than 25 minutes (1,500,000 ms) of focus at
//!   that point. A session that is one run from its start gets it from minute 26, as in P3.
//! - The auto session's subject (`subject`) is the mapped subject with the most STUDY time; on
//!   a tie the one seen first. A mapped STUDY sample counts as seen even when it covers 0 ms.
//!   None when no STUDY sample was mapped.
//! - An auto session is due to close when 5 minutes (`AUTO_CLOSE_MS`) have passed since its
//!   last STUDY sample (`at - last_study_at >= AUTO_CLOSE_MS`).

use chrono::NaiveDate;

use crate::classify::{Class, State};
use crate::growth::MAX_GAP_S;

/// The most one sample covers.
pub const SAMPLE_CAP_MS: i64 = 10_000;
/// A gap longer than this between samples counts nothing and ends the run.
pub const SLEEP_GAP_MS: i64 = 30_000;
/// An auto session closes this long after its last STUDY sample.
pub const AUTO_CLOSE_MS: i64 = 300_000;
/// A credited minute gets the run bonus when its run has more focus than this at its end.
pub const RUN_BONUS_AFTER_MS: i64 = 1_500_000;
/// Focused ms per credited minute.
pub const MINUTE_MS: i64 = 60_000;
/// After Back to work, the same rule cannot bring the overlay back for this long.
pub const BACK_QUIET_MS: i64 = 10_000;
/// After Allow 5 min, the rule cannot bring the overlay for this long.
pub const ALLOW5_QUIET_MS: i64 = 300_000;

/// Why a run ended (`runs.ended_by`).
pub mod ended_by {
    pub const IDLE: &str = "idle";
    pub const DISTRACT: &str = "distract";
    /// An auto session's NEUTRAL sample.
    pub const NEUTRAL: &str = "neutral";
    pub const SLEEP: &str = "sleep";
    pub const STOP: &str = "stop";
    pub const RESTART: &str = "restart";
    /// An auto session closed 5 minutes after its last STUDY sample.
    pub const CLOSE: &str = "close";
    /// An auto session closed by a manual Start.
    pub const MANUAL: &str = "manual";
    /// The first half of a run cut by a split.
    pub const SPLIT: &str = "split";
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Manual,
    Auto,
}

impl Source {
    pub fn as_str(self) -> &'static str {
        match self {
            Source::Manual => "manual",
            Source::Auto => "auto",
        }
    }

    pub fn parse(s: &str) -> Option<Source> {
        match s {
            "manual" => Some(Source::Manual),
            "auto" => Some(Source::Auto),
            _ => None,
        }
    }
}

/// One unbroken run of focus.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Run {
    pub started_at: i64,
    /// The session's focused ms before this run.
    pub axis_ms: i64,
    pub focus_ms: i64,
    /// None while the run goes on.
    pub ended_by: Option<&'static str>,
}

impl Run {
    pub fn ended_at(&self) -> i64 {
        self.started_at + self.focus_ms
    }
}

/// What a sample did to the runs, for the database to write.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Change {
    Started(usize),
    Ended(usize),
}

/// The open session's tracker state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Live {
    pub source: Source,
    pub started_at: i64,
    /// The previous sample's time.
    pub last_at: Option<i64>,
    pub focus_ms: i64,
    pub idle_ms: i64,
    pub distract_ms: i64,
    pub runs: Vec<Run>,
    /// The last sample's class.
    pub state: Option<State>,
    /// Auto: the last STUDY sample's time.
    pub last_study_at: Option<i64>,
    /// Auto: idle and distracted ms as they stood at the last STUDY sample.
    pub idle_at_study: i64,
    pub distract_at_study: i64,
    /// Auto: STUDY ms per mapped subject, in the order first seen.
    pub study: Vec<(String, i64)>,
}

impl Live {
    pub fn new(source: Source, started_at: i64) -> Live {
        Live {
            source,
            started_at,
            // No sample yet: the first one covers 0 and sets the origin.
            last_at: None,
            focus_ms: 0,
            idle_ms: 0,
            distract_ms: 0,
            runs: Vec::new(),
            state: None,
            last_study_at: None,
            idle_at_study: 0,
            distract_at_study: 0,
            study: Vec::new(),
        }
    }

    /// A manual session picked up from its row with no memory of it: its focus as one run from
    /// its start (P3), still going.
    pub fn resume_manual(started_at: i64, focused_s: i64, idle_s: i64, distracted_s: i64) -> Live {
        let mut live = Live::new(Source::Manual, started_at);
        live.focus_ms = focused_s.max(0) * 1000;
        live.idle_ms = idle_s.max(0) * 1000;
        live.distract_ms = distracted_s.max(0) * 1000;
        if live.focus_ms > 0 {
            live.runs.push(Run {
                started_at,
                axis_ms: 0,
                focus_ms: live.focus_ms,
                ended_by: None,
            });
        }
        live
    }

    /// The run still going, if any: always the last.
    pub fn open_run(&self) -> Option<usize> {
        match self.runs.last() {
            Some(r) if r.ended_by.is_none() => Some(self.runs.len() - 1),
            _ => None,
        }
    }

    /// Ends the open run, if any.
    pub fn end_run(&mut self, by: &'static str) -> Option<Change> {
        let i = self.open_run()?;
        self.runs[i].ended_by = Some(by);
        Some(Change::Ended(i))
    }

    /// Adds `d` focused ms ending at `at`: to the open run, or to a new one from `at - d`.
    fn focus(&mut self, d: i64, at: i64, changes: &mut Vec<Change>) {
        match self.open_run() {
            Some(i) => self.runs[i].focus_ms += d,
            None => {
                self.runs.push(Run {
                    started_at: at - d,
                    axis_ms: self.focus_ms,
                    focus_ms: d,
                    ended_by: None,
                });
                changes.push(Change::Started(self.runs.len() - 1));
            }
        }
        self.focus_ms += d;
    }

    /// The ms a sample at `at` covers, and whether the gap before it was a sleep. Moves the
    /// previous sample to `at`.
    pub fn cover(&mut self, at: i64) -> (i64, bool) {
        let gap = self.last_at.map_or(0, |prev| at - prev);
        self.last_at = Some(at);
        if gap > SLEEP_GAP_MS {
            (0, true)
        } else {
            (gap.clamp(0, SAMPLE_CAP_MS), false)
        }
    }

    /// A run of no length at `at`, already ended (see the module notes on sleep).
    fn mark(&mut self, at: i64, by: &'static str) -> Change {
        self.runs.push(Run {
            started_at: at,
            axis_ms: self.focus_ms,
            focus_ms: 0,
            ended_by: Some(by),
        });
        Change::Started(self.runs.len() - 1)
    }

    /// A sleep began at `from`, the sample before it: ends the open run there, or leaves a mark.
    /// A mark already standing at `from` is told to say 'sleep' instead, so no two runs start
    /// at the same time and their order never rests on their ids.
    fn sleep(&mut self, from: i64) -> Change {
        if let Some(change) = self.end_run(ended_by::SLEEP) {
            return change;
        }
        match self.runs.last_mut() {
            Some(r) if r.started_at == from => {
                r.ended_by = Some(ended_by::SLEEP);
                Change::Ended(self.runs.len() - 1)
            }
            _ => self.mark(from, ended_by::SLEEP),
        }
    }

    /// Applies one classed sample at `at`.
    pub fn apply(&mut self, class: &Class, at: i64) -> Vec<Change> {
        let mut changes = Vec::new();
        let before = self.last_at;
        let (d, slept) = self.cover(at);
        if slept {
            changes.push(self.sleep(before.unwrap_or(at)));
            match (self.source, class.state) {
                (_, State::Idle) => changes.push(self.mark(at, ended_by::IDLE)),
                (_, State::Distract) => changes.push(self.mark(at, ended_by::DISTRACT)),
                (Source::Auto, State::Neutral) => changes.push(self.mark(at, ended_by::NEUTRAL)),
                _ => {}
            }
        }
        self.state = Some(class.state);
        match (self.source, class.state) {
            (Source::Manual, State::Study | State::Neutral) | (Source::Auto, State::Study) => {
                self.focus(d, at, &mut changes);
            }
            (_, State::Idle) => {
                self.idle_ms += d;
                changes.extend(self.end_run(ended_by::IDLE));
            }
            (_, State::Distract) => {
                self.distract_ms += d;
                changes.extend(self.end_run(ended_by::DISTRACT));
            }
            (Source::Auto, State::Neutral) => {
                changes.extend(self.end_run(ended_by::NEUTRAL));
            }
        }
        if self.source == Source::Auto && class.state == State::Study {
            self.last_study_at = Some(at);
            self.idle_at_study = self.idle_ms;
            self.distract_at_study = self.distract_ms;
            if let Some(subject) = &class.subject_id {
                match self.study.iter_mut().find(|(s, _)| s == subject) {
                    Some((_, ms)) => *ms += d,
                    None => self.study.push((subject.clone(), d)),
                }
            }
        }
        changes
    }

    /// Adds `ms` of wall-clock focus at `at` (a manual session with the tracker off, P2). The
    /// first run of a session starts at the session's start, as P3 wrote it. Where the clock has
    /// gone on more than `MAX_GAP_S` past the time that counted, the machine slept: the run ends
    /// there, and the next one starts after it.
    pub fn add_clock(&mut self, ms: i64, at: i64) -> Vec<Change> {
        let mut changes = Vec::new();
        let ms = ms.max(0);
        if ms == 0 && self.open_run().is_none() {
            return changes;
        }
        if self.runs.is_empty() {
            self.runs.push(Run {
                started_at: self.started_at,
                axis_ms: self.focus_ms,
                focus_ms: ms,
                ended_by: None,
            });
            self.focus_ms += ms;
            changes.push(Change::Started(0));
        } else {
            self.focus(ms, at, &mut changes);
        }
        if let Some(i) = self.open_run()
            && at - self.runs[i].ended_at() > MAX_GAP_S * 1000
        {
            changes.extend(self.end_run(ended_by::SLEEP));
        }
        changes
    }

    /// Whole focused seconds.
    pub fn focus_s(&self) -> i64 {
        self.focus_ms / 1000
    }

    /// Idle ms as the session keeps them: an auto session's as they stood at its last STUDY
    /// sample, a manual session's all.
    pub fn kept_idle_ms(&self) -> i64 {
        match self.source {
            Source::Manual => self.idle_ms,
            Source::Auto => self.idle_at_study,
        }
    }

    pub fn kept_distract_ms(&self) -> i64 {
        match self.source {
            Source::Manual => self.distract_ms,
            Source::Auto => self.distract_at_study,
        }
    }

    /// The longest run's focus, in ms.
    pub fn longest_run_ms(&self) -> i64 {
        self.runs.iter().map(|r| r.focus_ms).max().unwrap_or(0)
    }

    /// Whether credited minute `m` (1-based) gets the run bonus (see the module notes).
    pub fn run_bonus(&self, m: i64) -> bool {
        run_bonus_at(
            self.runs.iter().map(|r| (r.axis_ms, r.focus_ms)),
            m * MINUTE_MS,
        )
    }

    /// The auto session's subject (see the module notes).
    pub fn subject(&self) -> Option<&str> {
        let mut best: Option<&(String, i64)> = None;
        for entry in &self.study {
            if best.is_none_or(|b| entry.1 > b.1) {
                best = Some(entry);
            }
        }
        best.map(|(s, _)| s.as_str())
    }

    /// Whether an auto session is due to close at `at`.
    pub fn due_to_close(&self, at: i64) -> bool {
        self.source == Source::Auto && self.last_study_at.is_some_and(|t| at - t >= AUTO_CLOSE_MS)
    }
}

/// Whether the focused ms `point` lies in a run (given as `(axis_ms, focus_ms)`) that has more
/// than `RUN_BONUS_AFTER_MS` of focus at that point.
pub fn run_bonus_at(runs: impl Iterator<Item = (i64, i64)>, point: i64) -> bool {
    for (axis, focus) in runs {
        if axis < point && point <= axis + focus {
            return point - axis > RUN_BONUS_AFTER_MS;
        }
    }
    false
}

/// A run of a closed session as the inbox reads it: wall-clock start and end, its length being
/// its focus.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Span {
    pub started_at: i64,
    pub ended_at: i64,
}

impl Span {
    pub fn len(&self) -> i64 {
        (self.ended_at - self.started_at).max(0)
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// One credited minute of a planted inbox session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Minute {
    /// Where on the wall clock its last focused ms falls.
    pub at: i64,
    pub run_bonus: bool,
}

/// The credited minutes of a session planted from the inbox: `focused_s / 60` minutes laid
/// along its runs in time order. Minute `k` ends at the `60000 k`-th focused ms along the runs;
/// its moment is that ms on the wall clock and its run bonus that of its run. Should the runs
/// hold less focus than the session (they never should), the minutes past them fall at the
/// last run's end, or at `fallback`, with no bonus.
pub fn minutes_along(runs: &[Span], focused_s: i64, fallback: i64) -> Vec<Minute> {
    let count = focused_s.max(0) * 1000 / MINUTE_MS;
    let end = runs.last().map_or(fallback, |r| r.ended_at);
    let mut out = Vec::with_capacity(count as usize);
    let mut i = 0;
    let mut axis = 0;
    for k in 1..=count {
        let point = k * MINUTE_MS;
        while i < runs.len() && axis + runs[i].len() < point {
            axis += runs[i].len();
            i += 1;
        }
        match runs.get(i) {
            Some(r) => out.push(Minute {
                at: r.started_at + (point - axis),
                run_bonus: point - axis > RUN_BONUS_AFTER_MS,
            }),
            None => out.push(Minute {
                at: end,
                run_bonus: false,
            }),
        }
    }
    out
}

/// A planted inbox session's focused seconds on each local day, in date order: its first
/// `focused_s` seconds of focus along its runs, split at local midnights, each day getting the
/// whole seconds its stretch of the focus axis spans (so the days add up to `focused_s`
/// exactly). Seconds past the runs go to the last run's end day, or `fallback`'s.
pub fn seconds_by_day(
    runs: &[Span],
    focused_s: i64,
    fallback: i64,
    date_of: &dyn Fn(i64) -> NaiveDate,
) -> Vec<(NaiveDate, i64)> {
    let limit = focused_s.max(0) * 1000;
    let mut out: Vec<(NaiveDate, i64)> = Vec::new();
    let mut add = |day: NaiveDate, s: i64| {
        if s == 0 {
            return;
        }
        match out.iter_mut().find(|(d, _)| *d == day) {
            Some((_, have)) => *have += s,
            None => out.push((day, s)),
        }
    };
    let mut axis = 0;
    'runs: for r in runs {
        for (day, len) in crate::streak::split_by_day(r.started_at, r.ended_at, date_of) {
            let take = len.min(limit - axis);
            if take <= 0 {
                break 'runs;
            }
            add(day, (axis + take) / 1000 - axis / 1000);
            axis += take;
        }
    }
    let rest = focused_s.max(0) - axis / 1000;
    if rest > 0 {
        let at = runs.last().map_or(fallback, |r| r.ended_at);
        add(date_of(at - 1), rest);
    }
    out.sort_by_key(|(d, _)| *d);
    out
}

/// Shares `total` between two parts in proportion `part / whole`: the first part gets the
/// floor, the second the rest. A `whole` of 0 gives the first part nothing.
pub fn share(total: i64, part: i64, whole: i64) -> (i64, i64) {
    if whole <= 0 {
        return (0, total);
    }
    let first = (i128::from(total) * i128::from(part.clamp(0, whole)) / i128::from(whole)) as i64;
    (first, total - first)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::streak::fixed_zone;

    const T: i64 = 1_800_000_000_000;

    fn class(state: State) -> Class {
        Class::of(state)
    }

    fn mapped(state: State, subject: &str) -> Class {
        Class {
            state,
            subject_id: Some(subject.into()),
            rule_id: None,
        }
    }

    /// Feeds `n` samples of `state` 5 s apart from `at` (the first at `at + 5000`); returns the
    /// time of the last.
    fn feed(live: &mut Live, state: State, at: i64, n: i64) -> i64 {
        for i in 1..=n {
            live.apply(&class(state), at + i * 5000);
        }
        at + n * 5000
    }

    #[test]
    fn the_first_sample_covers_nothing_however_late_it_comes() {
        // The defect's stream: Start at T, STUDY at +4.7, +9.7, +14.7, +20.3, +25.3, +30.3 s,
        // then one after a gap of just over 30 s. The twin (engine-rules.ts) gives the same 25 s.
        let mut live = Live::new(Source::Manual, T);
        for at in [4_700, 9_700, 14_700, 20_300, 25_300, 30_300, 60_301] {
            live.apply(&class(State::Study), T + at);
        }
        assert_eq!(live.focus_ms, 25_600);
        assert_eq!(live.focus_s(), 25);
        assert_eq!(live.runs[0].ended_by, Some(ended_by::SLEEP));
        let mut late = Live::new(Source::Manual, T);
        assert_eq!(
            late.cover(T + 15_000),
            (0, false),
            "15 s after Start: still 0"
        );
    }

    #[test]
    fn a_sample_covers_the_gap_capped_at_ten_seconds() {
        let mut live = Live::new(Source::Manual, T);
        assert_eq!(
            live.cover(T),
            (0, false),
            "a sample at the start covers nothing"
        );
        assert_eq!(live.cover(T + 5_000), (5_000, false));
        assert_eq!(live.cover(T + 15_000), (10_000, false));
        assert_eq!(
            live.cover(T + 45_000),
            (10_000, false),
            "30 s exactly is no sleep"
        );
        assert_eq!(live.cover(T + 75_001), (0, true), "past 30 s is a sleep");
        assert_eq!(
            live.cover(T + 70_000),
            (0, false),
            "a clock set back covers nothing"
        );
        assert_eq!(live.cover(T + 72_500), (2_500, false));
    }

    #[test]
    fn manual_study_and_neutral_focus_idle_and_distract_do_not() {
        let mut live = Live::new(Source::Manual, T);
        assert!(
            live.apply(&class(State::Study), T).len() == 1,
            "the first sample covers 0 and starts the run"
        );
        assert_eq!(live.focus_ms, 0);
        let mut at = feed(&mut live, State::Study, T, 12);
        at = feed(&mut live, State::Neutral, at, 2);
        assert_eq!(live.focus_ms, 70_000);
        assert_eq!(live.runs.len(), 1);
        at = feed(&mut live, State::Idle, at, 3);
        at = feed(&mut live, State::Distract, at, 4);
        assert_eq!((live.idle_ms, live.distract_ms), (15_000, 20_000));
        assert_eq!(live.runs[0].ended_by, Some(ended_by::IDLE));
        feed(&mut live, State::Study, at, 2);
        assert_eq!(live.runs.len(), 2);
        assert_eq!(
            live.runs[1].started_at, at,
            "starts where its first sample's cover starts"
        );
        assert_eq!(
            (live.runs[1].axis_ms, live.runs[1].focus_ms),
            (70_000, 10_000)
        );
        assert_eq!(live.focus_s(), 80);
        assert_eq!(live.state, Some(State::Study));
    }

    #[test]
    fn a_distract_sample_ends_the_run_and_so_does_a_sleep() {
        let mut live = Live::new(Source::Manual, T);
        let at = feed(&mut live, State::Study, T, 3);
        let ch = live.apply(&class(State::Distract), at + 5_000);
        assert_eq!(ch, vec![Change::Ended(0)]);
        assert_eq!(live.runs[0].ended_by, Some(ended_by::DISTRACT));
        let ch = live.apply(&class(State::Study), at + 10_000);
        assert_eq!(ch, vec![Change::Started(1)]);
        // A 40 s gap: the run ends as a sleep, and the sample after it starts a new one at 0.
        let ch = live.apply(&class(State::Study), at + 50_000);
        assert_eq!(ch, vec![Change::Ended(1), Change::Started(2)]);
        assert_eq!(live.runs[1].ended_by, Some(ended_by::SLEEP));
        assert_eq!(
            (live.runs[2].started_at, live.runs[2].focus_ms),
            (at + 50_000, 0)
        );
    }

    #[test]
    fn a_sleep_with_no_run_open_is_marked_where_it_began_and_ended() {
        let marks = |live: &Live| -> Vec<(i64, i64, Option<&str>)> {
            live.runs
                .iter()
                .map(|r| (r.started_at - T, r.focus_ms, r.ended_by))
                .collect()
        };
        // Study, idle, a sleep, study: the sleep starts at the last idle sample.
        let mut live = Live::new(Source::Manual, T);
        live.apply(&class(State::Study), T);
        let at = feed(&mut live, State::Study, T, 2);
        let at = feed(&mut live, State::Idle, at, 2);
        let ch = live.apply(&class(State::Study), at + 60_000);
        assert_eq!(ch, vec![Change::Started(1), Change::Started(2)]);
        assert_eq!(
            marks(&live),
            [
                (0, 10_000, Some("idle")),
                (20_000, 0, Some("sleep")),
                (80_000, 0, None)
            ]
        );
        // Study, a sleep, idle: the idle time starts where the samples resume.
        let ch = live.apply(&class(State::Idle), at + 120_000);
        assert_eq!(ch, vec![Change::Ended(2), Change::Started(3)]);
        assert_eq!(
            marks(&live)[2..],
            [(80_000, 0, Some("sleep")), (140_000, 0, Some("idle"))]
        );
        // Another sleep straight after: the mark at that one sample says so, with no second one.
        let ch = live.apply(&class(State::Distract), at + 200_000);
        assert_eq!(ch, vec![Change::Ended(3), Change::Started(4)]);
        assert_eq!(
            marks(&live)[3..],
            [(140_000, 0, Some("sleep")), (220_000, 0, Some("distract"))]
        );
        // Nothing counted: no focus, no idle time from the gaps, no longer run, no bonus.
        assert_eq!(
            (live.focus_ms, live.idle_ms, live.distract_ms),
            (10_000, 10_000, 0)
        );
        assert_eq!(live.longest_run_ms(), 10_000);
        assert!(!live.run_bonus(1));
        // An auto session: NEUTRAL is a break of its own.
        let mut auto = Live::new(Source::Auto, T);
        auto.apply(&class(State::Study), T);
        auto.apply(&class(State::Neutral), T + 5_000);
        auto.apply(&class(State::Neutral), T + 65_000);
        assert_eq!(
            marks(&auto),
            [
                (0, 0, Some("neutral")),
                (5_000, 0, Some("sleep")),
                (65_000, 0, Some("neutral"))
            ]
        );
    }

    #[test]
    fn auto_neutral_counts_nowhere_and_ends_the_run() {
        let mut live = Live::new(Source::Auto, T);
        live.apply(&mapped(State::Study, "econ"), T);
        let at = feed(&mut live, State::Study, T, 4);
        let ch = live.apply(&class(State::Neutral), at + 5_000);
        assert_eq!(ch, vec![Change::Ended(0)]);
        assert_eq!(live.runs[0].ended_by, Some(ended_by::NEUTRAL));
        assert_eq!(
            (live.focus_ms, live.idle_ms, live.distract_ms),
            (20_000, 0, 0)
        );
        assert_eq!(live.last_study_at, Some(at));
    }

    #[test]
    fn auto_keeps_idle_and_distract_as_they_stood_at_the_last_study() {
        let mut live = Live::new(Source::Auto, T);
        live.apply(&class(State::Study), T);
        let mut at = feed(&mut live, State::Idle, T, 2);
        at = feed(&mut live, State::Study, at, 1);
        feed(&mut live, State::Distract, at, 3);
        assert_eq!((live.idle_ms, live.distract_ms), (10_000, 15_000));
        assert_eq!((live.kept_idle_ms(), live.kept_distract_ms()), (10_000, 0));
    }

    #[test]
    fn the_auto_subject_is_the_most_studied_and_ties_go_to_the_first_seen() {
        let mut live = Live::new(Source::Auto, T);
        live.apply(&mapped(State::Study, "a"), T);
        assert_eq!(live.subject(), Some("a"), "seen at 0 ms");
        live.apply(&mapped(State::Study, "b"), T + 5_000);
        assert_eq!(live.subject(), Some("b"));
        live.apply(&mapped(State::Study, "a"), T + 10_000);
        assert_eq!(live.subject(), Some("a"), "a tie: the first seen");
        live.apply(&class(State::Study), T + 15_000);
        live.apply(&mapped(State::Distract, "b"), T + 20_000);
        assert_eq!(
            live.subject(),
            Some("a"),
            "unmapped and non-study time adds to none"
        );
        assert_eq!(Live::new(Source::Auto, T).subject(), None);
    }

    #[test]
    fn auto_is_due_to_close_five_minutes_after_its_last_study() {
        let mut live = Live::new(Source::Auto, T);
        live.apply(&class(State::Study), T);
        live.apply(&class(State::Neutral), T + 5_000);
        assert!(!live.due_to_close(T + 299_999));
        assert!(live.due_to_close(T + 300_000));
        let mut manual = Live::new(Source::Manual, T);
        manual.apply(&class(State::Study), T);
        assert!(!manual.due_to_close(T + 10_000_000));
    }

    #[test]
    fn the_run_bonus_is_by_the_run_not_the_session() {
        // One run from the start: from minute 26, as in P3.
        let mut live = Live::resume_manual(T, 3_600, 0, 0);
        assert!(!live.run_bonus(25));
        assert!(live.run_bonus(26));
        // 20 focused minutes, a break, then a second run: the bonus starts 25 minutes into it,
        // at session minute 46 (its 26th minute), not at session minute 26.
        live = Live::new(Source::Manual, T);
        live.add_clock(20 * MINUTE_MS, T + 20 * MINUTE_MS);
        live.end_run(ended_by::IDLE);
        live.add_clock(40 * MINUTE_MS, T + 70 * MINUTE_MS);
        assert!(!live.run_bonus(26));
        assert!(!live.run_bonus(45));
        assert!(live.run_bonus(46));
        // A minute that straddles two runs goes by the run its last ms lies in.
        live = Live::new(Source::Manual, T);
        live.add_clock(1_530_000, T);
        live.end_run(ended_by::IDLE);
        live.add_clock(60_000, T);
        assert!(
            !live.run_bonus(25),
            "minute 25 ends exactly 25 minutes into the first run"
        );
        assert!(
            !live.run_bonus(26),
            "minute 26 ends 30 s into the second run"
        );
        assert_eq!(live.longest_run_ms(), 1_530_000);
    }

    #[test]
    fn clock_focus_starts_its_first_run_at_the_session_start() {
        let mut live = Live::new(Source::Manual, T);
        assert_eq!(live.add_clock(0, T + 1_000), vec![]);
        assert_eq!(
            live.add_clock(120_000, T + 120_000),
            vec![Change::Started(0)]
        );
        assert_eq!(live.runs[0].started_at, T);
        assert_eq!(live.add_clock(60_000, T + 180_000), vec![]);
        assert_eq!(live.runs[0].ended_at(), T + 180_000);
    }

    #[test]
    fn a_sleep_ends_the_clocks_run() {
        // 70 minutes, 8 hours asleep (2 of them count), 50 minutes.
        let mut live = Live::new(Source::Manual, T);
        live.add_clock(70 * MINUTE_MS, T + 70 * MINUTE_MS);
        let woke = T + 550 * MINUTE_MS;
        assert_eq!(live.add_clock(2 * MINUTE_MS, woke), vec![Change::Ended(0)]);
        assert_eq!(live.runs[0].ended_by, Some(ended_by::SLEEP));
        assert_eq!(live.runs[0].ended_at(), T + 72 * MINUTE_MS);
        assert_eq!(
            live.add_clock(MINUTE_MS, woke + MINUTE_MS),
            vec![Change::Started(1)]
        );
        live.add_clock(49 * MINUTE_MS, woke + 50 * MINUTE_MS);
        assert_eq!(live.runs[1].started_at, woke);
        assert_eq!(live.focus_ms, 122 * MINUTE_MS);
        assert_eq!(live.longest_run_ms(), 72 * MINUTE_MS);
        // A gap that all counts, and the ms a tick leaves over, end nothing.
        assert_eq!(
            live.add_clock(2 * MINUTE_MS, woke + 52 * MINUTE_MS + 999),
            vec![]
        );
        // One that sleeps on the first tick, before any run: the run starts with the session.
        let mut first = Live::new(Source::Manual, T);
        assert_eq!(
            first.add_clock(2 * MINUTE_MS, T + 60 * MINUTE_MS),
            vec![Change::Started(0), Change::Ended(0)]
        );
    }

    fn span(a: i64, b: i64) -> Span {
        Span {
            started_at: a,
            ended_at: b,
        }
    }

    #[test]
    fn minutes_are_laid_along_the_runs() {
        let runs = [
            span(T, T + 90_000),
            span(T + 600_000, T + 600_000 + 1_620_000),
        ];
        let mins = minutes_along(&runs, 1_710, T);
        assert_eq!(mins.len(), 28);
        assert_eq!(mins[0].at, T + 60_000);
        // Minute 2 ends 30 s into the second run.
        assert_eq!(mins[1].at, T + 630_000);
        // The second run has 25 minutes at its 1,590,000th ms; minute 27 ends at its
        // 1,530,000th ms (past 1,500,000) and minute 26 at its 1,470,000th.
        assert!(!mins[25].run_bonus);
        assert!(mins[26].run_bonus);
        // More minutes than the runs hold fall at the last run's end.
        let mins = minutes_along(&[span(T, T + 60_000)], 180, T);
        assert_eq!(
            mins.iter().map(|m| m.at).collect::<Vec<_>>(),
            vec![T + 60_000; 3]
        );
    }

    #[test]
    fn seconds_split_at_midnight_and_add_up() {
        let day = |ms| fixed_zone(ms, 0);
        let midnight = 1_800_057_600_000; // 2027-01-16 00:00 UTC
        let runs = [
            span(midnight - 300_500, midnight + 200_250),
            span(midnight + 400_000, midnight + 401_000),
        ];
        let by = seconds_by_day(&runs, 501, midnight, &day);
        assert_eq!(by, vec![(day(midnight - 1), 300), (day(midnight), 201)]);
        assert_eq!(by.iter().map(|d| d.1).sum::<i64>(), 501);
        // Focus beyond the runs goes to the last run's day.
        let by = seconds_by_day(&[span(midnight - 10_000, midnight - 5_000)], 30, 0, &day);
        assert_eq!(by, vec![(day(midnight - 1), 30)]);
    }

    #[test]
    fn shares_floor_the_first_part() {
        assert_eq!(share(100, 1, 3), (33, 67));
        assert_eq!(share(7, 0, 10), (0, 7));
        assert_eq!(share(7, 10, 10), (7, 0));
        assert_eq!(share(7, 5, 0), (0, 7));
    }
}
