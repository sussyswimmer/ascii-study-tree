//! Goals, streak days, the streak and freezes (CLAUDE.md 2.5, P3). Pure: no I/O, no clock.
//! Every function takes the local date it works on, so tests pin it.
//!
//! Rules `[DEFAULT, 2026-12-21]`:
//! - Goals: settings `goal.1` (Monday) to `goal.7` (Sunday), whole minutes 0 to 1440 written as
//!   decimal digits. Missing (or unreadable) goals are 120 Monday to Friday, 60 at the weekend.
//!   A goal of 0 makes a rest day.
//! - A streak day is a day whose counted seconds reach its goal, the goal being above 0.
//! - The streak walks back from today. Today adds 1 once it is a streak day and until then
//!   neither adds nor breaks. An earlier day adds 1 when it is a streak day; a rest day (its
//!   row's goal, or the current goal of its weekday when it has no row, is 0) is skipped; any
//!   other day is missed: kept without adding when a freeze covers it, else the walk stops.
//!   Days before the first day that ever had counted time neither count nor break.
//! - Freezes: one per ISO week (Monday to Sunday). Going through the past days from the first
//!   counted day, oldest first, a missed day with no freeze is covered by one when the kept run
//!   before it has at least 1 streak day and no day of its week has a freeze yet. A freeze once
//!   written is undone only when its day becomes a streak day after all (an inbox session
//!   planted later, `db.rs` add_to_day), which hands the week's freeze back.
//! - The best streak is the highest the streak has stood on any day, by the same rules.
//! - Past days from the first counted day get a row as soon as they are seen (`unrowed`), with
//!   the goal their weekday has then, so changing a goal never rewrites the past. Only today
//!   (and days before the first counted day, which never count) go by the goal set now.

use std::collections::{BTreeMap, HashSet};

use chrono::{Datelike, IsoWeek, NaiveDate};
use serde::Serialize;

/// The longest goal, in minutes (a whole day).
pub const GOAL_MAX_MIN: i64 = 1440;
/// Goals in minutes when none is set, Monday first.
pub const DEFAULT_GOALS: [i64; 7] = [120, 120, 120, 120, 120, 60, 60];
/// The error for a goal setting that is not a whole number of minutes from 0 to 1440.
pub const BAD_GOAL: &str = "A goal is 0 to 1440 minutes.";

/// The settings key of a weekday's goal: `goal.1` (Monday) to `goal.7` (Sunday).
pub fn goal_key(weekday: usize) -> String {
    format!("goal.{}", weekday + 1)
}

/// The weekday (0 = Monday) whose goal this settings key holds, if it is one.
pub fn goal_weekday(key: &str) -> Option<usize> {
    let n = key.strip_prefix("goal.")?;
    match n {
        "1" | "2" | "3" | "4" | "5" | "6" | "7" => n.parse::<usize>().ok().map(|n| n - 1),
        _ => None,
    }
}

/// A goal setting read as minutes: one or more ASCII digits (no sign, no spaces) whose value is
/// 0 to 1440. Leading zeros are allowed ("060" is 60).
pub fn parse_goal(value: &str) -> Option<i64> {
    if value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let digits = value.trim_start_matches('0');
    if digits.len() > 4 {
        return None;
    }
    let n = if digits.is_empty() {
        0
    } else {
        digits.parse::<i64>().ok()?
    };
    (n <= GOAL_MAX_MIN).then_some(n)
}

/// The seven goals in minutes, Monday first, from a settings lookup. A missing or unreadable
/// value is the default.
pub fn goals_from<'a>(get: impl Fn(&str) -> Option<&'a str>) -> [i64; 7] {
    let mut goals = DEFAULT_GOALS;
    for (i, goal) in goals.iter_mut().enumerate() {
        if let Some(v) = get(&goal_key(i)).and_then(parse_goal) {
            *goal = v;
        }
    }
    goals
}

/// 0 = Monday ... 6 = Sunday.
pub fn weekday(date: NaiveDate) -> usize {
    date.weekday().num_days_from_monday() as usize
}

/// A date as the `daily` table and the IPC keep it: `YYYY-MM-DD`.
pub fn date_key(date: NaiveDate) -> String {
    date.format("%Y-%m-%d").to_string()
}

/// A `YYYY-MM-DD` date, or None.
pub fn parse_date(s: &str) -> Option<NaiveDate> {
    if s.len() != 10 {
        return None;
    }
    NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()
}

/// Whether `focused_s` reaches a goal above 0.
pub fn is_streak_day(focused_s: i64, goal_s: i64) -> bool {
    goal_s > 0 && focused_s >= goal_s
}

/// One `daily` row.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Day {
    pub focused_s: i64,
    pub goal_s: i64,
    pub streak_day: bool,
    pub freeze_used: bool,
}

/// The streak as `get_garden` reports it.
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Streak {
    pub current: i64,
    pub best: i64,
    /// 1 if today's week has no freeze used yet, else 0.
    pub freeze_left: i64,
}

/// What a walk found: the days that take a freeze now, oldest first, and the streak once they
/// have it.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Walk {
    pub freezes: Vec<NaiveDate>,
    pub streak: Streak,
}

/// Walks the history up to `today`. `days` are the `daily` rows by date; `goals` are the
/// current goals in minutes, Monday first, used for days that have no row. Rows after today
/// are ignored, but a freeze in today's week counts for `freeze_left` wherever it falls.
pub fn walk(days: &BTreeMap<NaiveDate, Day>, goals: &[i64; 7], today: NaiveDate) -> Walk {
    let mut frozen: HashSet<IsoWeek> = days
        .iter()
        .filter(|(_, d)| d.freeze_used)
        .map(|(date, _)| date.iso_week())
        .collect();
    let first = days
        .iter()
        .find(|(date, d)| d.focused_s > 0 && **date <= today)
        .map(|(date, _)| *date);
    let mut freezes = Vec::new();
    let mut run = 0;
    let mut best = 0;
    if let Some(first) = first {
        let mut date = first;
        while date < today {
            let row = days.get(&date);
            let goal_s = row.map_or(goals[weekday(date)] * 60, |d| d.goal_s);
            if row.is_some_and(|d| d.streak_day) {
                run += 1;
            } else if goal_s <= 0 || row.is_some_and(|d| d.freeze_used) {
                // A rest day, or a missed day a freeze already covers: kept, not added.
            } else if run >= 1 && !frozen.contains(&date.iso_week()) {
                frozen.insert(date.iso_week());
                freezes.push(date);
            } else {
                run = 0;
            }
            best = best.max(run);
            match date.succ_opt() {
                Some(next) => date = next,
                None => break,
            }
        }
        if days.get(&today).is_some_and(|d| d.streak_day) {
            run += 1;
        }
        best = best.max(run);
    }
    Walk {
        freezes,
        streak: Streak {
            current: run,
            best,
            freeze_left: i64::from(!frozen.contains(&today.iso_week())),
        },
    }
}

/// The past days (before `today`) from the first day that ever had counted time that have no
/// row yet, oldest first. Each gets a row with the goal its weekday has now, so a later change
/// of goal never rewrites a day that has passed (CLAUDE.md 2.5).
pub fn unrowed(days: &BTreeMap<NaiveDate, Day>, today: NaiveDate) -> Vec<NaiveDate> {
    let Some(mut date) = days
        .iter()
        .find(|(date, d)| d.focused_s > 0 && **date <= today)
        .map(|(date, _)| *date)
    else {
        return Vec::new();
    };
    let mut out = Vec::new();
    while date < today {
        if !days.contains_key(&date) {
            out.push(date);
        }
        match date.succ_opt() {
            Some(next) => date = next,
            None => break,
        }
    }
    out
}

/// The local date of `ms` in a zone a fixed `offset_min` minutes ahead of UTC. For tests and
/// for fakes; the app uses the system's zone.
pub fn fixed_zone(ms: i64, offset_min: i64) -> NaiveDate {
    let days = (ms + offset_min * 60_000).div_euclid(86_400_000);
    NaiveDate::from_ymd_opt(1970, 1, 1).expect("the epoch is a date")
        + chrono::TimeDelta::days(days)
}

/// The local day of each moment, as a function of Unix ms. Must never go backwards as the
/// moment goes forwards.
pub type DateOf<'a> = &'a dyn Fn(i64) -> NaiveDate;

/// Splits the span `[from, to)` (Unix ms) at local midnights: each piece's day and length in
/// ms, in order. A day starts at its first millisecond, found by bisection on `date_of`, so any
/// time zone (and a fake one in tests) works.
pub fn split_by_day(from: i64, to: i64, date_of: DateOf<'_>) -> Vec<(NaiveDate, i64)> {
    let mut pieces = Vec::new();
    let mut start = from;
    while start < to {
        let day = date_of(start);
        let end = if date_of(to - 1) == day {
            to
        } else {
            // date_of(lo) == day, date_of(hi) != day.
            let (mut lo, mut hi) = (start, to - 1);
            while hi - lo > 1 {
                let mid = lo + (hi - lo) / 2;
                if date_of(mid) == day {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            hi
        };
        pieces.push((day, end - start));
        start = end;
    }
    pieces
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str) -> NaiveDate {
        parse_date(s).unwrap()
    }

    /// A history from (date, focused minutes, goal minutes, freeze) rows.
    fn days(rows: &[(&str, i64, i64, bool)]) -> BTreeMap<NaiveDate, Day> {
        rows.iter()
            .map(|&(date, f, g, freeze)| {
                (
                    d(date),
                    Day {
                        focused_s: f * 60,
                        goal_s: g * 60,
                        streak_day: is_streak_day(f * 60, g * 60),
                        freeze_used: freeze,
                    },
                )
            })
            .collect()
    }

    // 2026-12-21 is a Monday.
    const MON: &str = "2026-12-21";

    #[test]
    fn goal_settings_parse() {
        assert_eq!(goal_weekday("goal.1"), Some(0));
        assert_eq!(goal_weekday("goal.7"), Some(6));
        for bad in [
            "goal.0", "goal.8", "goal.", "goal.01", "Goal.1", "goal.1 ", "goals.1",
        ] {
            assert_eq!(goal_weekday(bad), None, "{bad}");
        }
        assert_eq!(goal_key(0), "goal.1");
        assert_eq!(parse_goal("0"), Some(0));
        assert_eq!(parse_goal("120"), Some(120));
        assert_eq!(parse_goal("1440"), Some(1440));
        assert_eq!(parse_goal("060"), Some(60));
        assert_eq!(parse_goal("0000"), Some(0));
        assert_eq!(parse_goal("00001440"), Some(1440));
        for bad in [
            "",
            "1441",
            "-1",
            "+5",
            " 60",
            "60 ",
            "1.5",
            "1e3",
            "abc",
            "９",
            "99999999999999999999",
        ] {
            assert_eq!(parse_goal(bad), None, "{bad:?}");
        }
        let set = [("goal.6", "0"), ("goal.2", "45"), ("goal.3", "lots")];
        let goals = goals_from(|k| set.iter().find(|(key, _)| *key == k).map(|(_, v)| *v));
        assert_eq!(goals, [120, 45, 120, 120, 120, 0, 60]);
    }

    #[test]
    fn dates_and_weekdays() {
        assert_eq!(weekday(d(MON)), 0);
        assert_eq!(weekday(d("2026-12-27")), 6);
        assert_eq!(date_key(d(MON)), MON);
        assert_eq!(parse_date("2026-1-2"), None);
        assert_eq!(parse_date("nope"), None);
    }

    #[test]
    fn a_new_garden_has_no_streak_and_a_freeze() {
        let w = walk(&BTreeMap::new(), &DEFAULT_GOALS, d(MON));
        assert_eq!(
            w.streak,
            Streak {
                current: 0,
                best: 0,
                freeze_left: 1
            }
        );
        assert!(w.freezes.is_empty());
        // Days before the first counted day never break: one streak day today is 1.
        let w = walk(&days(&[(MON, 120, 120, false)]), &DEFAULT_GOALS, d(MON));
        assert_eq!(w.streak.current, 1);
    }

    #[test]
    fn today_not_yet_neither_adds_nor_breaks() {
        let h = days(&[
            ("2026-12-18", 120, 120, false),
            ("2026-12-19", 60, 60, false),
            ("2026-12-20", 60, 60, false),
            (MON, 30, 120, false),
        ]);
        let w = walk(&h, &DEFAULT_GOALS, d(MON));
        assert_eq!((w.streak.current, w.streak.best), (3, 3));
        assert!(w.freezes.is_empty());
        // No row today at all: the same.
        let h = days(&[("2026-12-20", 60, 60, false)]);
        assert_eq!(walk(&h, &DEFAULT_GOALS, d(MON)).streak.current, 1);
    }

    #[test]
    fn past_days_without_rows_are_listed_from_the_first_counted_day() {
        // Nothing counted yet: nothing to pin.
        assert!(unrowed(&BTreeMap::new(), d(MON)).is_empty());
        let h = days(&[
            ("2026-12-10", 0, 120, true),
            ("2026-12-14", 30, 120, false),
            ("2026-12-16", 0, 120, true),
            ("2026-12-19", 60, 60, false),
            ("2026-12-23", 60, 60, false),
        ]);
        let got: Vec<String> = unrowed(&h, d(MON)).into_iter().map(date_key).collect();
        // Not before the 14th (a freeze row with no time does not start it), not today.
        assert_eq!(
            got,
            ["2026-12-15", "2026-12-17", "2026-12-18", "2026-12-20"]
        );
    }

    #[test]
    fn rest_days_are_skipped() {
        // Saturday and Sunday are rest days (no rows, goal 0 now); Friday's streak carries.
        let goals = [120, 120, 120, 120, 120, 0, 0];
        let h = days(&[
            ("2026-12-17", 120, 120, false),
            ("2026-12-18", 120, 120, false),
            (MON, 120, 120, false),
        ]);
        let w = walk(&h, &goals, d(MON));
        assert_eq!(w.streak.current, 3);
        assert!(w.freezes.is_empty());
        // A rest day row (goal 0 when it was written) with time on it is skipped too.
        let h = days(&[
            ("2026-12-18", 120, 120, false),
            ("2026-12-19", 500, 0, false),
            (MON, 120, 120, false),
        ]);
        let w = walk(&h, &[120, 120, 120, 120, 120, 60, 0], d(MON));
        assert_eq!(w.streak.current, 2);
        // With the weekend's default goals the two empty days are missed: Saturday takes the
        // week's freeze, Sunday breaks the streak.
        let h = days(&[
            ("2026-12-17", 120, 120, false),
            ("2026-12-18", 120, 120, false),
        ]);
        let w = walk(&h, &DEFAULT_GOALS, d(MON));
        assert_eq!(w.freezes, vec![d("2026-12-19")]);
        assert_eq!((w.streak.current, w.streak.best), (0, 2));
    }

    #[test]
    fn a_freeze_keeps_the_streak_without_adding() {
        // Mon..Wed met, Thu missed, Fri met: the freeze covers Thursday.
        let h = days(&[
            ("2026-12-14", 120, 120, false),
            ("2026-12-15", 120, 120, false),
            ("2026-12-16", 120, 120, false),
            ("2026-12-17", 10, 120, false),
            ("2026-12-18", 120, 120, false),
            ("2026-12-19", 60, 60, false),
            ("2026-12-20", 60, 60, false),
        ]);
        let w = walk(&h, &DEFAULT_GOALS, d(MON));
        assert_eq!(w.freezes, vec![d("2026-12-17")]);
        assert_eq!((w.streak.current, w.streak.best), (6, 6));
        // Today is a new week: its freeze is still there.
        assert_eq!(w.streak.freeze_left, 1);
        // Once written, the same history reads the same and places nothing new.
        let mut h2 = h.clone();
        h2.get_mut(&d("2026-12-17")).unwrap().freeze_used = true;
        let w2 = walk(&h2, &DEFAULT_GOALS, d(MON));
        assert!(w2.freezes.is_empty());
        assert_eq!(w2.streak, w.streak);
        // On Saturday of that week, the week's freeze is gone.
        let w = walk(&h2, &DEFAULT_GOALS, d("2026-12-19"));
        assert_eq!((w.streak.current, w.streak.freeze_left), (5, 0));
    }

    #[test]
    fn two_misses_in_one_week_break_it() {
        let h = days(&[
            ("2026-12-14", 120, 120, false),
            ("2026-12-15", 120, 120, false),
            ("2026-12-17", 120, 120, false),
            ("2026-12-19", 60, 60, false),
        ]);
        // Tue 16 takes the freeze, Thu 18 breaks.
        let w = walk(&h, &DEFAULT_GOALS, d("2026-12-20"));
        assert_eq!(w.freezes, vec![d("2026-12-16")]);
        assert_eq!((w.streak.current, w.streak.best), (1, 3));
        // A missed day in the next week can take that week's freeze.
        let h = days(&[
            ("2026-12-17", 120, 120, false),
            ("2026-12-18", 120, 120, false),
            ("2026-12-19", 60, 60, false),
            ("2026-12-20", 60, 60, false),
            ("2026-12-22", 120, 120, false),
        ]);
        let w = walk(&h, &DEFAULT_GOALS, d("2026-12-23"));
        assert_eq!(w.freezes, vec![d(MON)]);
        assert_eq!((w.streak.current, w.streak.freeze_left), (5, 0));
    }

    #[test]
    fn a_freeze_is_not_used_with_nothing_to_save() {
        // The first counted day is missed, and so is the next: no streak to save.
        let h = days(&[
            ("2026-12-14", 30, 120, false),
            ("2026-12-16", 120, 120, false),
        ]);
        let w = walk(&h, &DEFAULT_GOALS, d("2026-12-17"));
        assert!(w.freezes.is_empty());
        assert_eq!(w.streak.current, 1);
        assert_eq!(w.streak.freeze_left, 1);
        // After a break the run is 0, so the next miss in a fresh week keeps its freeze.
        let h = days(&[
            ("2026-12-10", 120, 120, false),
            ("2026-12-14", 30, 120, false),
        ]);
        let w = walk(&h, &DEFAULT_GOALS, d("2026-12-16"));
        assert_eq!(w.freezes, vec![d("2026-12-11")]);
        assert_eq!(w.streak.current, 0);
        assert_eq!(w.streak.freeze_left, 1);
        // Today itself is never frozen.
        let h = days(&[("2026-12-20", 60, 60, false)]);
        let w = walk(&h, &DEFAULT_GOALS, d(MON));
        assert!(w.freezes.is_empty());
    }

    #[test]
    fn the_best_streak_is_the_longest_run() {
        let mut rows = Vec::new();
        // Five streak days, a break (two misses in one week), then two.
        for day in [
            "2026-11-30",
            "2026-12-01",
            "2026-12-02",
            "2026-12-03",
            "2026-12-04",
        ] {
            rows.push((day, 120, 120, false));
        }
        rows.push(("2026-12-05", 60, 60, false));
        rows.push(("2026-12-06", 60, 60, false));
        // Mon 7 and Tue 8 missed.
        rows.push(("2026-12-09", 120, 120, false));
        rows.push(("2026-12-10", 120, 120, false));
        let h = days(&rows);
        let w = walk(&h, &DEFAULT_GOALS, d("2026-12-11"));
        assert_eq!(w.freezes, vec![d("2026-12-07")]);
        assert_eq!((w.streak.current, w.streak.best), (2, 7));
        // Today counts toward the best once it is a streak day.
        let mut h = h;
        h.insert(
            d("2026-12-11"),
            Day {
                focused_s: 7200,
                goal_s: 7200,
                streak_day: true,
                freeze_used: false,
            },
        );
        let w = walk(&h, &DEFAULT_GOALS, d("2026-12-11"));
        assert_eq!((w.streak.current, w.streak.best), (3, 7));
    }

    #[test]
    fn rows_after_today_are_ignored() {
        let h = days(&[("2026-12-25", 120, 120, false)]);
        let w = walk(&h, &DEFAULT_GOALS, d(MON));
        assert_eq!(w.streak.current, 0);
        assert!(w.freezes.is_empty());
    }

    #[test]
    fn spans_split_at_local_midnights() {
        const DAY: i64 = 86_400_000;
        // A fake zone two hours ahead of UTC.
        let date_of = |ms: i64| fixed_zone(ms, 2 * 60);
        let base = d("2026-12-21");
        // 20_808 days after 1970-01-01 is 2026-12-21.
        assert_eq!(date_of(20_808 * DAY - 2 * 3_600_000), base);
        assert_eq!(date_of(20_808 * DAY - 2 * 3_600_000 - 1), d("2026-12-20"));
        let midnight = 20_808 * DAY - 2 * 3_600_000;
        let pieces = split_by_day(midnight - 1_500_000, midnight + 900_000, &date_of);
        assert_eq!(pieces, vec![(d("2026-12-20"), 1_500_000), (base, 900_000)]);
        assert_eq!(
            split_by_day(midnight, midnight + 60_000, &date_of),
            vec![(base, 60_000)]
        );
        assert!(split_by_day(midnight, midnight, &date_of).is_empty());
        // Across two midnights.
        let pieces = split_by_day(midnight - 1000, midnight + DAY + 1000, &date_of);
        assert_eq!(
            pieces,
            vec![
                (d("2026-12-20"), 1000),
                (base, DAY),
                (d("2026-12-22"), 1000)
            ]
        );
    }
}
