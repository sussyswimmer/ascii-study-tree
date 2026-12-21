//! Growth rules (CLAUDE.md 2.5). Pure: no I/O, no clock. Everything here is unit-tested.
//!
//! P2 rules `[DEFAULT]`:
//! - 1 growth point = 1 focused minute.
//! - A session counts only from 10 focused minutes (decision 4). Nothing is credited before
//!   minute 10; at minute 10 the first 10 points are credited at once, then 1 a minute.
//!   Credit only ever grows, so points are never taken back.
//! - Manual sessions only; while one is open, elapsed time counts as focused (idle detection
//!   arrives with the tracker in P5). Each gap between two ticks is measured on the wall clock
//!   and on a monotonic clock and the smaller counts (`take_gap`). A gap longer than
//!   `MAX_GAP_S` means the machine slept or the clock jumped, and only `MAX_GAP_S` of it counts.
//!
//! P3 adds multipliers (x1.25 for an unbroken run of 25+ min, x1.1 on a streak day, capped at
//! x1.5), streaks and goals. They slot in at `points_for`: the crediting rule in `credit_delta`
//! stays as it is, since it compares what a session has earned with what it was already given.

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

/// Points a session has earned with this much focused time: nothing under 10 minutes,
/// then 1 a minute (the first 10 all at once).
pub fn points_for(focused_s: i64) -> i64 {
    if counted(focused_s) {
        minutes(focused_s)
    } else {
        0
    }
}

/// Points to credit now, given what the session has earned and what it was already given.
/// Never negative: credit is never taken back.
pub fn credit_delta(focused_s: i64, already_credited: i64) -> i64 {
    (points_for(focused_s) - already_credited).max(0)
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

    #[test]
    fn nothing_before_ten_minutes() {
        assert_eq!(points_for(0), 0);
        assert_eq!(points_for(9 * 60), 0);
        assert_eq!(points_for(10 * 60 - 1), 0);
        assert!(!counted(10 * 60 - 1));
    }

    #[test]
    fn ten_points_at_once_at_ten_minutes() {
        assert!(counted(10 * 60));
        assert_eq!(points_for(10 * 60), 10);
        assert_eq!(credit_delta(10 * 60, 0), 10);
    }

    #[test]
    fn one_a_minute_after() {
        assert_eq!(points_for(11 * 60), 11);
        assert_eq!(points_for(11 * 60 + 59), 11);
        assert_eq!(credit_delta(11 * 60, 10), 1);
        assert_eq!(points_for(90 * 60), 90);
    }

    #[test]
    fn credit_never_negative() {
        assert_eq!(credit_delta(5 * 60, 10), 0);
        assert_eq!(credit_delta(12 * 60, 30), 0);
        assert_eq!(credit_delta(0, 0), 0);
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
