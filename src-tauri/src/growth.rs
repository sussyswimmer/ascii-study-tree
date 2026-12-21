//! Growth rules (CLAUDE.md 2.5). Pure: no I/O, no clock. Everything here is unit-tested.
//!
//! P2 rules `[DEFAULT]`:
//! - 1 growth point = 1 focused minute.
//! - A session counts only from 10 focused minutes (decision 4). Nothing is credited before
//!   minute 10; at minute 10 the first 10 minutes are credited at once, then 1 a minute.
//!   Credit only ever grows, so points are never taken back.
//! - Manual sessions only; while one is open, elapsed time counts as focused (idle detection
//!   arrives with the tracker in P5). Each gap between two ticks is measured on the wall clock
//!   and on a monotonic clock and the smaller counts (`take_gap`). A gap longer than
//!   `MAX_GAP_S` means the machine slept or the clock jumped, and only `MAX_GAP_S` of it counts.
//!
//! P3 rules `[DEFAULT, 2026-12-21]` (spec 2.5 "How P3 adds multipliers, goals and streaks"):
//! - Each credited minute `m` (1, 2, ... of the session) is weighed in thousandths of a point:
//!   1250 from minute 26 (an unbroken run of 25+ min; a manual session is one run until P5),
//!   else 1000; times 1.1 when the goal of the minute's day was already met before it (see
//!   `weigh`). So 1000, 1250, 1100 or 1375, never above 1500.
//! - A session keeps a running sum of thousandths; its points are the whole part of the sum,
//!   so nothing rounds twice. The 10 minutes credited at once at minute 10 are weighed one by
//!   one, in order.
//! - A credited minute belongs to the local day of the tick that credits it.

/// Focused seconds before a session counts (decision 4).
pub const MIN_SESSION_S: i64 = 10 * 60;
/// Focused seconds per growth point.
pub const POINT_S: i64 = 60;
/// How often the open session is ticked, in seconds (CLAUDE.md 3.1).
pub const TICK_S: u64 = 60;
/// The most one gap between ticks may add. Matches the 2 minute idle threshold (decision 5).
pub const MAX_GAP_S: i64 = 120;

/// Whether a session with this much focused time counts.
pub fn counted(focused_s: i64) -> bool {
    focused_s >= MIN_SESSION_S
}

/// Whole focused minutes.
pub fn minutes(focused_s: i64) -> i64 {
    focused_s.max(0) / POINT_S
}

/// Minutes of a session that have been credited (and weighed) with this much focused time:
/// none under 10 minutes, then every whole minute (the first 10 all at once).
pub fn credited_minutes(focused_s: i64) -> i64 {
    if counted(focused_s) {
        minutes(focused_s)
    } else {
        0
    }
}

/// The credited minute from which the run bonus applies (an unbroken run of 25+ minutes).
pub const RUN_BONUS_FROM: i64 = 26;
/// Thousandths of a point for a plain minute.
pub const PLAIN_MILLI: i64 = 1000;
/// Thousandths of a point for a minute of an unbroken run of 25+ minutes (x1.25).
pub const RUN_MILLI: i64 = 1250;
/// The most one minute can weigh (x1.5).
pub const MAX_MILLI: i64 = 1500;

/// Whether a day's goal is already met with `before_s` counted seconds. A goal of 0 is a rest
/// day and is never met.
pub fn goal_met(before_s: i64, goal_s: i64) -> bool {
    goal_s > 0 && before_s >= goal_s
}

/// The weight of credited minute `m` (1-based), in thousandths of a point: 1000, 1250 from
/// minute 26, times 1.1 (exactly, in integers) when the goal was met before it; at most 1500.
/// For a session that is one unbroken run (P3, or the tracker off).
pub fn minute_weight(m: i64, goal_met: bool) -> i64 {
    weight(m >= RUN_BONUS_FROM, goal_met)
}

/// The weight of a credited minute in thousandths of a point: 1250 when its run has passed 25
/// minutes at its end (`in_long_run`, P5: `engine::Live::run_bonus`), else 1000; times 1.1 when
/// the goal was met before it; at most 1500.
pub fn weight(in_long_run: bool, goal_met: bool) -> i64 {
    let run = if in_long_run { RUN_MILLI } else { PLAIN_MILLI };
    let w = if goal_met { run * 11 / 10 } else { run };
    w.min(MAX_MILLI)
}

/// Whole points in a sum of thousandths.
pub fn points_of(milli: i64) -> i64 {
    milli.max(0) / 1000
}

/// Points to credit now, given the session's sum of thousandths and the points it was already
/// given. Never negative: credit is never taken back.
pub fn credit_delta(milli: i64, already_credited: i64) -> i64 {
    (points_of(milli) - already_credited).max(0)
}

/// What one open session has put on one local day.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct DayShare {
    /// The day's counted seconds from other sessions: the day's `focused_s` just before this
    /// session first added to it.
    pub other_s: i64,
    /// This session's minutes credited on the day so far.
    pub minutes: i64,
}

/// The result of weighing one tick.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Weighed {
    /// The session's sum of thousandths after the tick.
    pub milli: i64,
    /// The session's share of the tick's day after the tick.
    pub share: DayShare,
    /// Counted seconds the tick adds to its day: nothing before the session counts, all of its
    /// focused seconds at the tick that makes it count, then each tick's own seconds.
    pub day_add_s: i64,
}

/// Weighs one tick of a session that goes from `prev_s` to `next_s` focused seconds, on a day
/// whose goal is `goal_s`. Each newly credited minute `m` gets the goal bonus when the day's
/// counted seconds before it, `share.other_s + 60 * share.minutes` (other sessions, and this
/// session's minutes already credited on that day, the minutes of this tick before `m`
/// included), reach the goal.
pub fn weigh(prev_s: i64, next_s: i64, milli: i64, share: DayShare, goal_s: i64) -> Weighed {
    weigh_by(prev_s, next_s, milli, share, goal_s, &|m| {
        m >= RUN_BONUS_FROM
    })
}

/// `weigh`, with the run bonus of each credited minute `m` (1-based) told by `run_bonus`
/// (P5: the run the minute ends in, `engine::Live::run_bonus`).
pub fn weigh_by(
    prev_s: i64,
    next_s: i64,
    milli: i64,
    share: DayShare,
    goal_s: i64,
    run_bonus: &dyn Fn(i64) -> bool,
) -> Weighed {
    let mut milli = milli;
    let mut share = share;
    for m in credited_minutes(prev_s) + 1..=credited_minutes(next_s) {
        let before = share.other_s + share.minutes * POINT_S;
        milli += weight(run_bonus(m), goal_met(before, goal_s));
        share.minutes += 1;
    }
    let day_add_s = if counted(next_s) {
        next_s - if counted(prev_s) { prev_s } else { 0 }
    } else {
        0
    };
    Weighed {
        milli,
        share,
        day_add_s,
    }
}

/// Seconds of the gap since the clock's last mark that count as focused, and the milliseconds
/// left over, which stay behind the new mark so they count next time and nothing is lost to
/// rounding. The caller moves its marks to `now - leftover` on both clocks.
///
/// The gap is measured twice, on the wall clock and on a monotonic clock, and the smaller one
/// counts: a wall clock set forward (or a monotonic clock that kept running through a suspend)
/// then adds nothing extra. A gap that runs backwards (the wall clock was set back) counts
/// nothing; a long one (sleep) counts at most `MAX_GAP_S`. Both carry no leftover.
pub fn take_gap(wall_gap_ms: i64, mono_gap_ms: i64) -> (i64, i64) {
    if wall_gap_ms < 0 || mono_gap_ms < 0 {
        return (0, 0);
    }
    let gap = wall_gap_ms.min(mono_gap_ms);
    if gap > MAX_GAP_S * 1000 {
        return (MAX_GAP_S, 0);
    }
    (gap / 1000, gap % 1000)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Weighs a whole session ticked once a minute on one day: its points and its share.
    fn session(minutes: i64, other_s: i64, goal_s: i64) -> (i64, Weighed) {
        let mut milli = 0;
        let mut share = DayShare {
            other_s,
            minutes: 0,
        };
        let mut added = 0;
        let mut last = None;
        for m in 1..=minutes {
            let w = weigh((m - 1) * 60, m * 60, milli, share, goal_s);
            milli = w.milli;
            share = w.share;
            added += w.day_add_s;
            last = Some(w);
        }
        let mut w = last.unwrap();
        w.day_add_s = added;
        (points_of(milli), w)
    }

    #[test]
    fn nothing_before_ten_minutes() {
        assert_eq!(credited_minutes(0), 0);
        assert_eq!(credited_minutes(9 * 60), 0);
        assert_eq!(credited_minutes(10 * 60 - 1), 0);
        assert!(!counted(10 * 60 - 1));
        let w = weigh(0, 599, 0, DayShare::default(), 7200);
        assert_eq!((w.milli, w.share.minutes, w.day_add_s), (0, 0, 0));
    }

    #[test]
    fn ten_minutes_at_once_at_minute_ten() {
        assert!(counted(10 * 60));
        assert_eq!(credited_minutes(10 * 60), 10);
        let w = weigh(540, 600, 0, DayShare::default(), 7200);
        assert_eq!((w.milli, w.share.minutes, w.day_add_s), (10_000, 10, 600));
        assert_eq!(credit_delta(w.milli, 0), 10);
        // A tick that crosses the line late adds all its seconds to the day.
        let w = weigh(590, 650, 0, DayShare::default(), 7200);
        assert_eq!((w.milli, w.day_add_s), (10_000, 650));
    }

    #[test]
    fn the_ten_minute_backlog_is_weighed_one_by_one() {
        // Earlier sessions put 115 minutes on the day; the goal is 120. The backlog's minutes
        // 1..5 come before the goal, minutes 6..10 after it (115 + 5 minutes of this session).
        let share = DayShare {
            other_s: 115 * 60,
            minutes: 0,
        };
        let w = weigh(540, 600, 0, share, 120 * 60);
        assert_eq!(w.milli, 5 * 1000 + 5 * 1100);
        assert_eq!(points_of(w.milli), 10);
        assert_eq!(w.share.minutes, 10);
        // Goal already met by earlier sessions: all ten get the bonus, 11 points.
        let share = DayShare {
            other_s: 120 * 60,
            minutes: 0,
        };
        assert_eq!(weigh(540, 600, 0, share, 120 * 60).milli, 11_000);
        // A rest day (goal 0) never gives the bonus.
        let share = DayShare {
            other_s: 500 * 60,
            minutes: 0,
        };
        assert_eq!(weigh(540, 600, 0, share, 0).milli, 10_000);
        // The session's own earlier minutes count toward the goal, backlog included: with a
        // 2-minute goal on a fresh day, minutes 3..10 find it met (spec 2.5).
        let w = weigh(540, 600, 0, DayShare::default(), 2 * 60);
        assert_eq!(w.milli, 2 * 1000 + 8 * 1100);
        assert_eq!(points_of(w.milli), 10);
        let w = weigh(600, 660, w.milli, w.share, 2 * 60);
        assert_eq!((w.milli, points_of(w.milli)), (10_800 + 1100, 11));
    }

    #[test]
    fn one_a_minute_after() {
        assert_eq!(credited_minutes(11 * 60), 11);
        assert_eq!(credited_minutes(11 * 60 + 59), 11);
        let (points, w) = session(20, 0, 0);
        assert_eq!((points, w.milli, w.day_add_s), (20, 20_000, 1200));
        let w = weigh(660, 690, 11_000, w.share, 0);
        assert_eq!(
            (w.milli, w.day_add_s),
            (11_000, 30),
            "half a minute adds seconds only"
        );
    }

    #[test]
    fn the_run_bonus_starts_at_minute_26() {
        assert_eq!(minute_weight(25, false), 1000);
        assert_eq!(minute_weight(26, false), 1250);
        let (points, w) = session(25, 0, 0);
        assert_eq!((points, w.milli), (25, 25_000));
        let (points, w) = session(26, 0, 0);
        assert_eq!((points, w.milli), (26, 26_250));
        // 25 + 4 x 1.25 = 30 at minute 29; the quarter points carry, never rounded twice.
        let (points, w) = session(29, 0, 0);
        assert_eq!((points, w.milli), (30, 30_000));
        let (points, w) = session(28, 0, 0);
        assert_eq!((points, w.milli), (28, 28_750));
        let (points, _) = session(90, 0, 0);
        assert_eq!(points, 25 + (65 * 1250) / 1000);
    }

    #[test]
    fn the_goal_bonus_starts_exactly_at_the_goal() {
        assert!(!goal_met(1799, 1800));
        assert!(goal_met(1800, 1800));
        assert!(!goal_met(0, 0), "a rest day is never met");
        assert_eq!(minute_weight(3, true), 1100);
        // Goal 30 minutes, nothing else that day: minutes 1..25 plain, 26..30 run, 31..40 both.
        let (points, w) = session(40, 0, 30 * 60);
        assert_eq!(w.milli, 25 * 1000 + 5 * 1250 + 10 * 1375);
        assert_eq!(points, 45);
        // Goal 20 minutes: 1..20 plain, 21..25 goal, 26..40 both.
        let (_, w) = session(40, 0, 20 * 60);
        assert_eq!(w.milli, 20 * 1000 + 5 * 1100 + 15 * 1375);
        // Other sessions count toward the goal: 15 minutes earlier, goal 20, so from minute 6.
        let (_, w) = session(12, 15 * 60, 20 * 60);
        assert_eq!(w.milli, 5 * 1000 + 7 * 1100);
    }

    #[test]
    fn both_bonuses_make_1375_and_never_pass_the_cap() {
        assert_eq!(minute_weight(26, true), 1375);
        assert_eq!(minute_weight(1000, true), 1375);
        for m in 1..200 {
            for g in [false, true] {
                let w = minute_weight(m, g);
                assert!([1000, 1100, 1250, 1375].contains(&w));
                assert!(w <= MAX_MILLI);
            }
        }
    }

    #[test]
    fn the_run_bonus_can_come_from_the_runs() {
        assert_eq!(weight(false, false), 1000);
        assert_eq!(weight(true, false), 1250);
        assert_eq!(weight(false, true), 1100);
        assert_eq!(weight(true, true), 1375);
        // A second run that passes 25 minutes at session minute 40: only minutes 40 on gain.
        let w = weigh_by(540, 45 * 60, 0, DayShare::default(), 0, &|m| m >= 40);
        assert_eq!(w.milli, 39 * 1000 + 6 * 1250);
        // The one-run rule is `weigh`.
        let a = weigh_by(540, 45 * 60, 0, DayShare::default(), 0, &|m| {
            m >= RUN_BONUS_FROM
        });
        assert_eq!(a, weigh(540, 45 * 60, 0, DayShare::default(), 0));
    }

    #[test]
    fn credit_never_negative() {
        assert_eq!(credit_delta(5_000, 10), 0);
        assert_eq!(credit_delta(12_999, 30), 0);
        assert_eq!(credit_delta(0, 0), 0);
        assert_eq!(credit_delta(12_999, 11), 1);
        assert_eq!(points_of(-5), 0);
    }

    #[test]
    fn gaps_are_measured_and_capped() {
        assert_eq!(take_gap(60_000, 60_000), (60, 0));
        // The 900 ms left over stay behind the mark and count next time.
        assert_eq!(take_gap(61_900, 61_900), (61, 900));
        assert_eq!(take_gap(60_900, 60_900), (60, 900));
        assert_eq!(take_gap(-5_000, 60_000), (0, 0));
        assert_eq!(take_gap(3_600_000, 3_600_000), (MAX_GAP_S, 0));
        assert_eq!(take_gap(MAX_GAP_S * 1000, MAX_GAP_S * 1000), (MAX_GAP_S, 0));
        assert_eq!(
            take_gap(MAX_GAP_S * 1000 + 1, MAX_GAP_S * 1000 + 1),
            (MAX_GAP_S, 0)
        );
    }

    #[test]
    fn the_smaller_of_the_two_clocks_counts() {
        // The wall clock jumped forward 95 s: only the monotonic 5 s count.
        assert_eq!(take_gap(100_000, 5_000), (5, 0));
        // The monotonic clock ran on (a suspend it counted): only the wall clock's 5 s count.
        assert_eq!(take_gap(5_000, 100_000), (5, 0));
        assert_eq!(take_gap(5_400, 100_000), (5, 400));
        // Both long: the cap.
        assert_eq!(take_gap(3_600_000, 200_000), (MAX_GAP_S, 0));
    }
}
